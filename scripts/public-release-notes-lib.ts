/**
 * Generate GitHub Release notes from geoidesic commits (mnr-style).
 *
 * Prefers a local Ollama summary; falls back to cleaned commit subjects.
 * Issue refs (`#N` / `/issues/N`) are preserved as section headings.
 */

import { spawnSync } from 'node:child_process'
import http from 'node:http'

export type ReleaseCommit = {
  sha: string
  subject: string
  body: string
  author: string
}

const OLLAMA_HOST = process.env.OLLAMA_HOST?.trim() || '127.0.0.1'
const OLLAMA_PORT = Number(process.env.OLLAMA_PORT?.trim() || '11434')
const OLLAMA_MODEL = process.env.OLLAMA_MODEL?.trim() || 'qwen2.5:7b'

let ollamaAvailability: boolean | null = null
let ollamaUnavailableWarningShown = false

export function runCapture(cwd: string, command: string, args: string[]): string {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const stderr = (result.stderr || '').trim()
    throw new Error(`${command} ${args.join(' ')} failed: ${stderr || `exit ${result.status}`}`)
  }
  return (result.stdout || '').trim()
}

/** Commits in `(fromRef, toRef]` — or up to `toRef` when `fromRef` is null. */
export function getCommitsBetween(
  repoPath: string,
  fromRef: string | null,
  toRef: string,
): ReleaseCommit[] {
  const fmt = '%H%x1f%s%x1f%an%x1f%b%x1e'
  const args = fromRef
    ? ['log', `${fromRef}..${toRef}`, `--pretty=format:${fmt}`]
    : ['log', toRef, `--pretty=format:${fmt}`, '-n', '200']
  const out = runCapture(repoPath, 'git', args)
  if (!out) return []
  return out
    .split('\u001e')
    .map((block) => {
      const [sha, subject, author, ...bodyParts] = block.split('\u001f')
      if (!sha?.trim() || !subject?.trim() || !author?.trim()) return null
      return {
        sha: sha.trim(),
        subject: subject.trim(),
        author: author.trim(),
        body: bodyParts.join('\u001f').trim(),
      }
    })
    .filter((c): c is ReleaseCommit => c !== null)
}

/** Previous `v*` tag before `tag` by version sort, or null. */
export function getPreviousVersionTag(repoPath: string, tag: string): string | null {
  const tags = runCapture(repoPath, 'git', ['tag', '--list', 'v*', '--sort=-version:refname'])
    .split('\n')
    .map((t) => t.trim())
    .filter(Boolean)
  const index = tags.indexOf(tag)
  if (index >= 0) return tags[index + 1] ?? null
  // Tag not local yet (pre-push): first listed is newest existing.
  return tags[0] ?? null
}

export function getIssueReferences(commits: ReleaseCommit[]): string[] {
  return Array.from(
    new Set(
      commits.flatMap((commit) => {
        const matches = `${commit.subject}\n${commit.body}`.match(/#(\d{2,7})|\/issues\/(\d{2,7})/g) || []
        return matches.map((reference) => reference.match(/\d+/)![0])
      }),
    ),
  )
}

export function isNoiseCommit(subject: string): boolean {
  const s = subject.trim()
  return (
    /^chore:\s*bump\b/i.test(s) ||
    /^release\s+v?\d/i.test(s) ||
    /\b(unit test|tests? only|test was failing)\b/i.test(s)
  )
}

function shortIssueTitle(title: string): string {
  const words = title.replace(/[.!?:]+$/g, '').split(/\s+/)
  return words.length > 8 ? `${words.slice(0, 8).join(' ')}…` : title
}

export function cleanCommitSubject(subject: string): string {
  return subject
    .replace(/https?:\/\/github\.com\/[^/\s]+\/[^/\s]+\/issues\/\d+/gi, '')
    .replace(/#\d{2,7}/g, '')
    .replace(/\(\s*\)/g, '')
    .replace(/^(feat|feature|fix|perf|docs|chore|refactor)(\([^)]*\))?:\s*/i, '')
    .replace(/^[\s:–—-]+/, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:])/g, '$1')
    .trim()
}

/** Deterministic bullets when Ollama is unavailable. */
export function summarizeFromCommits(commits: ReleaseCommit[]): string[] {
  const subjects = commits
    .map((c) => cleanCommitSubject(c.subject))
    .filter(Boolean)
  return Array.from(new Set(subjects))
    .slice(0, 8)
    .map((summary) => `- ${summary}`)
}

export async function checkOllama(): Promise<boolean> {
  if (ollamaAvailability !== null) return ollamaAvailability
  try {
    const ok = await new Promise<boolean>((resolve, reject) => {
      const request = http.get(
        { host: OLLAMA_HOST, port: OLLAMA_PORT, path: '/', timeout: 1500 },
        (result) => {
          result.resume()
          result.on('end', () => resolve(result.statusCode !== undefined && result.statusCode >= 200 && result.statusCode < 400))
        },
      )
      request.on('timeout', () => request.destroy(new Error('Ollama connection timed out')))
      request.on('error', reject)
    })
    ollamaAvailability = ok
  } catch {
    ollamaAvailability = false
  }
  return ollamaAvailability
}

export async function summarizeWithOllama(
  commits: ReleaseCommit[],
  context: string,
): Promise<string[] | null> {
  if (!(await checkOllama())) {
    if (!ollamaUnavailableWarningShown) {
      console.warn('  ! Ollama unavailable; using commit-derived release notes.')
      ollamaUnavailableWarningShown = true
    }
    return null
  }
  console.log(`  → Ollama summary (${commits.length} commit(s)) for ${context}`)

  const commitDetails = commits
    .map((commit) => {
      const body = commit.body
        .replace(/^Co-authored-by:.*$/gim, '')
        .replace(/^.*\b(?:unit tests?|regression tests?|test coverage)\b.*$/gim, '')
        .replace(/https?:\/\/\S+/g, '')
        .trim()
      return `- ${commit.subject}${body ? `\n  ${body}` : ''}`
    })
    .join('\n')

  const prompt = [
    'Write end-user release notes in clear, concise English.',
    'Summarize the actual user-visible outcomes in the commits below; do not repeat or list commit messages.',
    'Use no more than 5 short bullet points. Combine related commits into a single outcome instead of listing commits separately.',
    'Do not include a heading, issue number, author, file path, test detail, commit hash, API/implementation detail, or framework upgrade.',
    'Only state concrete user-visible changes explicitly supported by the commit messages and bodies.',
    `Issue grouping context (title is not evidence): ${context}`,
    'Commits:',
    commitDetails,
  ].join('\n\n')

  const payload = JSON.stringify({
    model: OLLAMA_MODEL,
    prompt,
    stream: false,
    options: { num_predict: 350, temperature: 0.2 },
  })

  try {
    const response = await new Promise<string>((resolve, reject) => {
      const request = http.request(
        {
          host: OLLAMA_HOST,
          port: OLLAMA_PORT,
          path: '/api/generate',
          method: 'POST',
          timeout: 60_000,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload),
          },
        },
        (result) => {
          let data = ''
          result.setEncoding('utf8')
          result.on('data', (chunk) => {
            data += chunk
          })
          result.on('end', () => {
            if (result.statusCode !== 200) {
              reject(new Error(`Ollama returned HTTP ${result.statusCode}`))
              return
            }
            resolve(data)
          })
        },
      )
      request.on('timeout', () => request.destroy(new Error('Ollama summarization timed out')))
      request.on('error', reject)
      request.end(payload)
    })
    const result = JSON.parse(response) as { response?: string }
    const bullets = String(result.response || '')
      .split('\n')
      .map((line) =>
        line
          .trim()
          .replace(/^[-*]\s+/, '')
          .replace(/^\d+[.)]\s+/, '')
          .replace(/^#{1,6}\s*/, '')
          .trim(),
      )
      .filter(Boolean)
      .filter((line) => !/^(release notes|summary|changes since)\b/i.test(line))
      .map((line) => `- ${line}`)
    return bullets.length ? Array.from(new Set(bullets)).slice(0, 5) : null
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.warn(`  ! Ollama summary failed (${message}); using commit-derived notes.`)
    return null
  }
}

export function lookupIssueTitle(
  issue: string,
  issuesRepo: string,
  commits: ReleaseCommit[],
): string {
  try {
    const title = runCapture(process.cwd(), 'gh', [
      'issue',
      'view',
      issue,
      '--repo',
      issuesRepo,
      '--json',
      'title',
      '--jq',
      '.title',
    ])
    if (title) return shortIssueTitle(title.replace(/\s+/g, ' ').trim())
  } catch {
    // fall through
  }
  const fallback = commits.map((c) => cleanCommitSubject(c.subject)).find(Boolean)
  return shortIssueTitle(fallback || 'Related improvements')
}

/**
 * Build markdown release notes for `tag`, summarizing geoidesic commits since
 * the previous version tag. Preserves `#N` headings.
 */
export async function generateReleaseNotes(options: {
  repoPath: string
  tag: string
  previousTag?: string | null
  issuesRepo?: string
}): Promise<string> {
  const previousTag =
    options.previousTag === undefined
      ? getPreviousVersionTag(options.repoPath, options.tag)
      : options.previousTag
  const issuesRepo = options.issuesRepo || 'geoidesic/kilt'

  const commits = getCommitsBetween(options.repoPath, previousTag, options.tag).filter(
    (c) => !isNoiseCommit(c.subject),
  )

  if (!commits.length) {
    const lines = [
      previousTag ? `Changes since ${previousTag}.` : `Release ${options.tag}.`,
      '',
      'No user-facing changes were recorded for this release.',
      '',
      '---',
      '',
      'Installers are sold on [Polar](https://buy.polar.sh/polar_cl_wDx6Au1QIcoSOw9xnW7ZySJCFd5QsjQ0ObPZX1zlNq9) — this Release has no binary assets.',
    ]
    return lines.join('\n')
  }

  const issueGroups = new Map<string, ReleaseCommit[]>()
  const unlinked: ReleaseCommit[] = []
  for (const commit of commits) {
    const issues = getIssueReferences([commit])
    if (!issues.length) {
      unlinked.push(commit)
      continue
    }
    for (const issue of issues) {
      const list = issueGroups.get(issue) || []
      list.push(commit)
      issueGroups.set(issue, list)
    }
  }

  const notes: string[] = []
  if (previousTag) notes.push(`Changes since ${previousTag}.`)
  else notes.push(`Release ${options.tag}.`)

  for (const [issue, group] of [...issueGroups.entries()].sort(
    ([a], [b]) => Number(a) - Number(b),
  )) {
    const title = lookupIssueTitle(issue, issuesRepo, group)
    const summary =
      (await summarizeWithOllama(group, `GitHub issue #${issue}: ${title}`)) ||
      summarizeFromCommits(group)
    notes.push('', `### #${issue} - ${title}`, '', ...summary)
  }

  if (unlinked.length) {
    const summary =
      (await summarizeWithOllama(unlinked, 'Unlinked changes')) || summarizeFromCommits(unlinked)
    notes.push('', '### Other changes', '', ...summary)
  }

  notes.push(
    '',
    '---',
    '',
    'Installers are sold on [Polar](https://buy.polar.sh/polar_cl_wDx6Au1QIcoSOw9xnW7ZySJCFd5QsjQ0ObPZX1zlNq9) — this Release has no binary assets.',
  )

  return notes.join('\n').replace(/^\s*#{1,3}\s+release notes\s*\n+/i, '').trim() + '\n'
}

/** Reset module-level Ollama cache (tests). */
export function resetOllamaCacheForTests(): void {
  ollamaAvailability = null
  ollamaUnavailableWarningShown = false
}
