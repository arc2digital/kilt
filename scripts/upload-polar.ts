/**
 * Uploads release installers to Polar as downloadable files and attaches them
 * to the binary-bundle File Downloads benefit.
 *
 * After upload, prior benefit files (including placeholders) stay on the
 * benefit but are archived so customers only see the new installer set.
 *
 * Env (required unless dry-run):
 *   POLAR_ACCESS_TOKEN   Organization access token with files:write + benefits:write
 *   POLAR_BENEFIT_ID     Downloadables benefit id for the Kilt binary product
 *   POLAR_API_BASE       default https://api.polar.sh
 *   RELEASE_VERSION      e.g. 0.2.0 (used as Polar file version label)
 *   RELEASE_ASSETS_DIR   directory of installer files (default ./release-assets)
 *   POLAR_DRY_RUN=1      list files only
 *   POLAR_ARCHIVE_PLACEHOLDERS_ONLY=1
 *     No upload — archive benefit files whose names look like placeholders.
 *
 * Usage:
 *   RELEASE_VERSION=0.2.0 POLAR_ACCESS_TOKEN=... POLAR_BENEFIT_ID=... \
 *     bun scripts/upload-polar.ts
 */

import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import {
  isPlaceholderBenefitFileName,
  planBenefitFilesAfterUpload,
} from './polar-benefit-lib.ts'

const apiBase = (process.env.POLAR_API_BASE?.trim() || 'https://api.polar.sh').replace(/\/$/, '')
const token = process.env.POLAR_ACCESS_TOKEN?.trim()
const benefitId = process.env.POLAR_BENEFIT_ID?.trim()
const version = process.env.RELEASE_VERSION?.trim()
const assetsDir = process.env.RELEASE_ASSETS_DIR?.trim() || 'release-assets'
const dryRun = process.env.POLAR_DRY_RUN === '1'
const archivePlaceholdersOnly = process.env.POLAR_ARCHIVE_PLACEHOLDERS_ONLY === '1'

function fail(message: string): never {
  console.error(`\n  ✗ ${message}\n`)
  process.exit(1)
}

/** Only ship real installers — not unpacked .app / AppDir / deb internals. */
const INSTALLER_SUFFIXES = ['.dmg', '.exe', '.msi', '.deb', '.rpm', '.appimage'] as const

export function isInstallerAsset(filePath: string): boolean {
  const lower = filePath.replace(/\\/g, '/').toLowerCase()
  const base = lower.split('/').pop() ?? lower
  return INSTALLER_SUFFIXES.some((suffix) => base.endsWith(suffix))
}

function listFiles(dir: string): string[] {
  const out: string[] = []
  const walk = (current: string) => {
    for (const name of readdirSync(current)) {
      const path = join(current, name)
      const st = statSync(path)
      if (st.isDirectory()) walk(path)
      else if (st.isFile() && isInstallerAsset(path)) out.push(path)
    }
  }
  walk(dir)
  return out.sort()
}

function mimeFor(name: string): string {
  const lower = name.toLowerCase()
  if (lower.endsWith('.dmg')) return 'application/x-apple-diskimage'
  if (lower.endsWith('.exe')) return 'application/vnd.microsoft.portable-executable'
  if (lower.endsWith('.msi')) return 'application/x-msi'
  if (lower.endsWith('.deb')) return 'application/vnd.debian.binary-package'
  if (lower.endsWith('.rpm')) return 'application/x-rpm'
  if (lower.endsWith('.appimage')) return 'application/x-executable'
  if (lower.endsWith('.zip')) return 'application/zip'
  return 'application/octet-stream'
}

async function polarJson<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${apiBase}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Polar-Version': '2026-10',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  if (!response.ok) {
    fail(`Polar ${method} ${path} → ${response.status}: ${text}`)
  }
  return (text ? JSON.parse(text) : {}) as T
}

type CreateFileResponse = {
  id: string
  path: string
  upload: {
    id: string
    path: string
    parts: Array<{
      number: number
      url: string
      chunk_start: number
      chunk_end: number
      headers?: Record<string, string>
    }>
  }
}

type BenefitRead = {
  id: string
  type: string
  properties?: {
    files?: string[]
    archived?: Record<string, boolean>
  }
}

type BenefitFileItem = {
  id: string
  name: string
}

type BenefitFilesPage = {
  items: BenefitFileItem[]
  pagination: { total_count: number; max_page: number }
}

async function listBenefitFiles(id: string): Promise<BenefitFileItem[]> {
  const out: BenefitFileItem[] = []
  let page = 1
  let maxPage = 1
  while (page <= maxPage) {
    const result = await polarJson<BenefitFilesPage>(
      'GET',
      `/v1/benefits/${id}/files?page=${page}&limit=100`,
    )
    out.push(...result.items)
    maxPage = result.pagination.max_page
    page += 1
  }
  return out
}

async function uploadFile(filePath: string, releaseVersion: string): Promise<string> {
  const data = readFileSync(filePath)
  const size = data.byteLength
  const name = filePath.split(/[/\\]/).pop()!
  const mime_type = mimeFor(name)
  const checksum_sha256_base64 = createHash('sha256').update(data).digest('base64')

  const created = await polarJson<CreateFileResponse>('POST', '/v1/files/', {
    name,
    mime_type,
    size,
    service: 'downloadable',
    version: releaseVersion,
    checksum_sha256_base64,
    upload: {
      parts: [
        {
          number: 1,
          chunk_start: 0,
          chunk_end: size - 1,
          checksum_sha256_base64,
        },
      ],
    },
  })

  const part = created.upload.parts[0]
  if (!part) fail(`No upload part returned for ${name}`)

  const put = await fetch(part.url, {
    method: 'PUT',
    headers: {
      'Content-Type': mime_type,
      ...(part.headers ?? {}),
    },
    body: data,
  })
  if (!put.ok) {
    fail(`S3 PUT failed for ${name}: ${put.status} ${await put.text()}`)
  }
  const etag = put.headers.get('etag')?.replaceAll('"', '')
  if (!etag) fail(`Missing ETag after uploading ${name}`)

  await polarJson('POST', `/v1/files/${created.id}/uploaded`, {
    id: created.upload.id,
    path: created.upload.path,
    parts: [
      {
        number: 1,
        checksum_etag: etag,
        checksum_sha256_base64,
      },
    ],
  })

  console.log(`  ✓ uploaded ${name} → ${created.id}`)
  return created.id
}

async function archivePlaceholderFiles(): Promise<void> {
  const benefit = await polarJson<BenefitRead>('GET', `/v1/benefits/${benefitId}`)
  if (benefit.type !== 'downloadables') {
    fail(`Benefit ${benefitId} has type "${benefit.type}"; expected downloadables.`)
  }

  const files = benefit.properties?.files ?? []
  if (files.length === 0) {
    console.log('  ! Benefit has no files.')
    return
  }

  const metas = await listBenefitFiles(benefitId!)
  const byId = new Map(metas.map((m) => [m.id, m]))
  const archived: Record<string, boolean> = { ...(benefit.properties?.archived ?? {}) }
  const nextFiles: string[] = []
  let archivedCount = 0
  let droppedCount = 0

  for (const id of files) {
    const meta = byId.get(id)
    if (!meta) {
      // Deleted from Polar storage but still listed on the benefit — drop the id.
      delete archived[id]
      droppedCount += 1
      console.log(`  ✓ drop missing file ${id}`)
      continue
    }
    nextFiles.push(id)
    if (isPlaceholderBenefitFileName(meta.name) && archived[id] !== true) {
      archived[id] = true
      archivedCount += 1
      console.log(`  ✓ archive ${meta.name}`)
    } else {
      console.log(`  · leave ${meta.name}`)
    }
  }

  // Drop archived keys for ids no longer on the benefit.
  for (const key of Object.keys(archived)) {
    if (!nextFiles.includes(key)) delete archived[key]
  }

  if (archivedCount === 0 && droppedCount === 0) {
    console.log('\n  ✓ No placeholders left to archive.\n')
    return
  }

  if (dryRun) {
    console.log(
      `\n  ! Dry run: would archive ${archivedCount} and drop ${droppedCount} file id(s).\n`,
    )
    return
  }

  if (nextFiles.length === 0) {
    fail('Refusing to clear all benefit files; keep at least one installer attached.')
  }

  await polarJson('PATCH', `/v1/benefits/${benefitId}`, {
    type: 'downloadables',
    properties: { files: nextFiles, archived },
  })
  console.log(
    `\n  ✓ Benefit ${benefitId}: archived ${archivedCount}, dropped ${droppedCount} missing id(s)\n`,
  )
}

async function main(): Promise<void> {
  if (!dryRun && !token) fail('POLAR_ACCESS_TOKEN is required.')
  if (!dryRun && !benefitId) fail('POLAR_BENEFIT_ID is required (downloadables benefit).')

  if (archivePlaceholdersOnly) {
    console.log('\n  Polar — archive placeholder benefit files only\n')
    if (dryRun) {
      console.log('  ! Dry run: would inspect benefit files and archive placeholders.\n')
      return
    }
    await archivePlaceholderFiles()
    return
  }

  if (!version) fail('RELEASE_VERSION is required.')

  let files: string[]
  try {
    files = listFiles(assetsDir)
  } catch {
    fail(`Cannot read RELEASE_ASSETS_DIR "${assetsDir}".`)
  }
  if (files.length === 0) fail(`No installer packages under ${assetsDir}.`)

  console.log(`\n  Polar upload — ${files.length} file(s) for ${version}`)
  for (const f of files) console.log(`    • ${f}`)

  if (dryRun) {
    console.log('\n  ! Dry run: no Polar API calls.\n')
    return
  }

  const newIds: string[] = []
  for (const file of files) {
    newIds.push(await uploadFile(file, version))
  }

  const benefit = await polarJson<BenefitRead>('GET', `/v1/benefits/${benefitId}`)
  if (benefit.type !== 'downloadables') {
    fail(`Benefit ${benefitId} has type "${benefit.type}"; expected downloadables.`)
  }

  const listed = await listBenefitFiles(benefitId!)
  const listedIds = new Set(listed.map((f) => f.id))
  // Skip deleted file ids still hanging on the benefit (Polar 422 on PATCH).
  const previous = (benefit.properties?.files ?? []).filter((id) => listedIds.has(id))
  const planned = planBenefitFilesAfterUpload(
    previous,
    newIds,
    benefit.properties?.archived ?? {},
  )

  await polarJson('PATCH', `/v1/benefits/${benefitId}`, {
    type: 'downloadables',
    properties: {
      files: planned.files,
      archived: planned.archived,
    },
  })

  const archivedCount = Object.values(planned.archived).filter(Boolean).length
  console.log(
    `\n  ✓ Attached ${newIds.length} file(s); ${archivedCount} prior file(s) archived on benefit ${benefitId}\n`,
  )
}

const isMain =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]
if (isMain) {
  main().catch((error: unknown) => {
    fail(error instanceof Error ? error.message : String(error))
  })
}
