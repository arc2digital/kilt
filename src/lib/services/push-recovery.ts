/**
 * Push/pull failure diagnosis and force-push safety analysis.
 *
 * A rejected push or `--ff-only` pull is almost always one of a small number of
 * shapes, and the right recovery differs per shape. This module turns the raw
 * Git failure plus a few read-only probes into an actionable verdict, so the UI
 * can say *what* happened — and, for push only, *whether* replacing the remote
 * branch would destroy work — instead of leaving the user to decode
 * `! [rejected] … (non-fast-forward)` or `Not possible to fast-forward`.
 *
 * Pull diagnosis never advertises force push: clicking Pull means integrate
 * the remote via rebase (modifier+Pull). Force push is taught on the
 * push-failure path.
 *
 * The safety verdict is deliberately conservative and evidence-based. It never
 * claims a force push is safe on thin evidence, because a wrong "safe" costs
 * the user commits. Pure logic only (no Tauri imports) so it is directly
 * testable; the Git probes that feed it are injected by the caller.
 */

/** Why a push was refused. */
export type PushFailureKind =
  /** Remote tip is not an ancestor of local HEAD (or vice versa): histories diverge. */
  | 'diverged'
  /** Local HEAD is behind the remote but has no unique commits. */
  | 'behind'
  /** The branch exists remotely and a lease/permission rule blocked the update. */
  | 'rejected'
  /** Authentication, network, or remote-not-found. */
  | 'unreachable'
  /** Anything we could not classify. */
  | 'unknown'

/**
 * What replacing the remote branch would cost.
 *
 * - `safe` — the remote has nothing this branch does not already have.
 * - `unsafe` — the remote tip contains paths that do not exist locally at all,
 *   so a force push would drop them.
 * - `review` — the remote has commits missing from local history, but nothing
 *   at the remote tip is absent locally. Usually a rewritten (amended/rebased)
 *   branch; verify before replacing.
 */
export type ForcePushSafety = 'safe' | 'unsafe' | 'review'

export type PushProbeResults = {
  /** Commits on the remote that local HEAD does not contain. */
  remoteOnlyCount: number
  /** Commits local HEAD has that the remote lacks. */
  localOnlyCount: number
  /** Paths present at the remote tip but missing from local HEAD. */
  remoteOnlyPaths: number
  /** Paths that exist on both sides with differing content. */
  changedPaths: number
}

export type PushDiagnosis = {
  kind: PushFailureKind
  safety: ForcePushSafety
  /** Short title for the notification. */
  title: string
  /** The facts behind the verdict, for display. */
  facts: string
  /** Concise next step. */
  remedy: string
}

const NON_FAST_FORWARD = /non-fast-forward|fetch first|stale info/i
const BEHIND_ONLY = /behind its remote counterpart|behind.*by \d+ commit/i
const AUTH_OR_NETWORK =
  /could not read from remote repository|permission denied|authentication failed|couldn't find remote ref|unable to access|remote end hung up|could not resolve host/i
const REJECTED = /failed to push some refs|\[rejected\]|pre-receive hook declined/i
const FF_ONLY_REFUSAL = /not possible to fast-forward|cannot fast-forward|diverging branches/i

/** Classifies raw Git stderr from a failed `git push` or `git pull`. */
export function classifyPushFailure(stderr: string): PushFailureKind {
  const text = stderr.trim()
  if (!text) return 'unknown'
  if (NON_FAST_FORWARD.test(text) || FF_ONLY_REFUSAL.test(text)) return 'diverged'
  if (BEHIND_ONLY.test(text)) return 'behind'
  if (AUTH_OR_NETWORK.test(text)) return 'unreachable'
  if (REJECTED.test(text)) return 'rejected'
  return 'unknown'
}

/**
 * Derives force-push safety from probe results.
 *
 * Safety is about *work*, not commit counts: a rewritten (amended) commit has a
 * different SHA but often the same content. `git cherry` compares patches, so
 * remote-only commits that were already re-created locally count as contained.
 */
/**
 * Derives force-push safety from probe results.
 *
 * Safety is about content, not commit hashes: a rewritten (amended) commit has
 * a different hash yet frequently the same content, so ahead/behind counts
 * alone cannot answer the question. A path that exists at the remote tip but
 * not locally is provable loss and is the only case reported as `unsafe`;
 * everything short of proof stays at `review`.
 */
export function assessForcePushSafety(probes: PushProbeResults): ForcePushSafety {
  if (probes.remoteOnlyCount === 0) return 'safe'
  if (probes.remoteOnlyPaths > 0) return 'unsafe'
  return 'review'
}

/** Human-readable plural, e.g. `1 commit` / `3 commits`. */
function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

/** Builds the evidence line shown under the verdict. */
export function factsFor(probes: PushProbeResults): string {
  const parts: string[] = []
  if (probes.remoteOnlyCount > 0) parts.push(`${plural(probes.remoteOnlyCount, 'commit')} only on the remote`)
  if (probes.localOnlyCount > 0) parts.push(`${plural(probes.localOnlyCount, 'commit')} only locally`)
  if (probes.remoteOnlyPaths > 0) parts.push(`${plural(probes.remoteOnlyPaths, 'file')} missing locally`)
  else if (probes.changedPaths > 0) parts.push(`${plural(probes.changedPaths, 'file')} changed on both sides`)
  return parts.join(' · ') || 'Branches match'
}

/** Concise next step for a diagnosed failure. */
export function remedyFor(kind: PushFailureKind, safety: ForcePushSafety, forcePushHint: string): string {
  if (kind === 'unreachable') return 'Check the remote URL and your credentials, then push again.'
  if (kind === 'rejected') return 'The remote refused the update. Read the server message in the console before retrying.'
  if (safety === 'safe') return `Nothing on the remote would be lost. ${forcePushHint}`
  if (safety === 'unsafe') {
    // Never suggest pulling here: this toast appears *after* a push failed, and
    // a diverged branch also fails a fast-forward-only pull. Telling the user
    // to "pull or merge" points at a command already known to have just failed.
    return 'The remote has files this branch does not. Merging by hand, or a force-with-lease push that Git refuses to lease, is the way through.'
  }
  return `Local history looks rewritten. Check the remote has nothing you need, then force push: ${forcePushHint}`
}

/** Title for the notification. */
export function titleFor(kind: PushFailureKind, safety: ForcePushSafety): string {
  if (kind === 'unreachable') return 'Push could not reach the remote'
  if (kind === 'rejected') return 'Push rejected by the remote'
  if (kind === 'behind') return 'Push rejected: remote is ahead'
  if (safety === 'unsafe') return 'Push rejected: diverged — remote has files you do not have'
  if (safety === 'review') return 'Push rejected: local history was rewritten'
  return 'Push rejected: force push is safe'
}

/** Full diagnosis from raw stderr plus probe results. */
export function diagnosePush(
  stderr: string,
  probes: PushProbeResults,
  forcePushHint: string,
): PushDiagnosis {
  const kind = classifyPushFailure(stderr)
  const safety = assessForcePushSafety(probes)
  return {
    kind,
    safety,
    title: titleFor(kind, safety),
    facts: factsFor(probes),
    remedy: remedyFor(kind, safety, forcePushHint),
  }
}

/**
 * Title for a failed pull. Pull integrates the remote into local history, so
 * divergence is "branches diverged", not "rewrite the remote".
 */
export function titleForPull(kind: PushFailureKind): string {
  if (kind === 'unreachable') return 'Pull could not reach the remote'
  if (kind === 'rejected') return 'Pull rejected by the remote'
  if (kind === 'behind') return 'Pull failed: remote is ahead'
  return 'Pull failed: branches diverged'
}

/**
 * Next step after a failed pull. Never advertises force push — that belongs on
 * the push-failure path. Default Pull is `--ff-only`, so divergence means
 * rebase onto the upstream via modifier+Pull.
 */
export function remedyForPull(kind: PushFailureKind, rebaseHint: string): string {
  if (kind === 'unreachable') return 'Check the remote URL and your credentials, then pull again.'
  if (kind === 'rejected') return 'The remote refused the update. Read the server message in the console before retrying.'
  return `Kilt pulls fast-forward-only, which cannot reconcile diverged branches. ${rebaseHint}`
}

/**
 * Diagnosis for a failed `--ff-only` pull. Same probes as push, different
 * remedy: integrate remote work rather than replace the remote branch.
 */
export function diagnosePull(
  stderr: string,
  probes: PushProbeResults,
  rebaseHint: string,
): PushDiagnosis {
  const kind = classifyPushFailure(stderr)
  const safety = assessForcePushSafety(probes)
  return {
    kind,
    safety,
    title: titleForPull(kind),
    facts: factsFor(probes),
    remedy: remedyForPull(kind, rebaseHint),
  }
}
