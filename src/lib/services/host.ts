/**
 * Host-provider service (Phase 7).
 *
 * Detects and normalizes remote URLs into host metadata without any
 * authentication. Provider capabilities are kept separate from local Git
 * operations: fetch/push work through the Git layer for any provider, while
 * capabilities only advertise host-specific features (currently none beyond
 * plain Git — pull requests, issues, `gh`, and MCP stay deferred).
 */
import { executeGit, gitRemoteInfo, type HostInfo } from '../tauri'
import type { HostMetadata, HostProviderId } from '../types'

function toMetadata(info: HostInfo): HostMetadata {
  return {
    provider: info.provider,
    host: info.host,
    ownerRepo: info.owner_repo,
    remoteUrl: info.url,
  }
}

/**
 * Detects the host provider for a remote URL. Returns `null` when the URL
 * cannot be parsed rather than throwing, so callers can treat unknown
 * remotes as plain Git repositories.
 */
export async function detectHost(url: string): Promise<HostMetadata | null> {
  try {
    return toMetadata(await gitRemoteInfo(url))
  } catch {
    return null
  }
}

/** Capabilities for a provider; mirrors the Rust layer's conservative table. */
export function capabilitiesFor(provider: HostProviderId) {
  return {
    id: provider,
    supportsFetch: true,
    supportsPush: true,
    supportsPullRequests: false,
    supportsIssues: false,
  } as const
}

/**
 * Reads the repository's `origin` remote URL via plain Git (no network) and
 * resolves its host metadata. Returns `null` when there is no origin or the
 * URL cannot be parsed.
 */
export async function detectHostForRepository(
  repositoryPath: string,
  commandId: string,
): Promise<HostMetadata | null> {
  try {
    const result = await executeGit(repositoryPath, ['remote', 'get-url', 'origin'], commandId)
    if (!result.success) return null
    const url = result.stdout.trim()
    return url.length > 0 ? detectHost(url) : null
  } catch {
    return null
  }
}
