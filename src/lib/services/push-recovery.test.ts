/**
 * Tests for push-failure diagnosis.
 *
 * The safety verdict decides whether the app tells a user it is fine to replace
 * a remote branch, so these tests pin both directions: it must never call a
 * genuinely destructive force push safe, and it must not cry "unsafe" for the
 * ordinary amended-branch case.
 */
import { describe, expect, it } from 'vitest'
import {
  assessForcePushSafety,
  classifyPushFailure,
  diagnosePull,
  diagnosePush,
  factsFor,
  remedyFor,
  remedyForPull,
  titleFor,
  titleForPull,
  type PushProbeResults,
} from './push-recovery'

const NONE: PushProbeResults = {
  remoteOnlyCount: 0,
  localOnlyCount: 0,
  remoteOnlyPaths: 0,
  changedPaths: 0,
}

const AMENDED = {
  remoteOnlyCount: 1,
  localOnlyCount: 9,
  remoteOnlyPaths: 0,
  changedPaths: 21,
}

const REMOTE_HAS_WORK = {
  remoteOnlyCount: 3,
  localOnlyCount: 9,
  remoteOnlyPaths: 4,
  changedPaths: 2,
}

const NON_FAST_FORWARD_STDERR = `To github.com:geoidesic/kilt.git
 ! [rejected]        v0.0.1-plan-completed -> v0.0.1-plan-completed (non-fast-forward)
error: failed to push some refs to 'github.com:geoidesic/kilt.git'
hint: Updates were rejected because the tip of your current branch is behind
hint: its remote counterpart. If you want to integrate the remote changes,
hint: use 'git pull' before pushing again.`

describe('classifyPushFailure', () => {
  it('reads a non-fast-forward rejection as divergence', () => {
    expect(classifyPushFailure(NON_FAST_FORWARD_STDERR)).toBe('diverged')
  })

  it('reads the ff-only divergence refusal as divergence', () => {
    expect(
      classifyPushFailure(
        "hint: Not possible to fast-forward, aborting.\nfatal: Not possible to fast-forward, aborting.",
      ),
    ).toBe('diverged')
  })

  it('distinguishes auth and network problems from divergence', () => {
    expect(classifyPushFailure("fatal: could not read from remote repository.\nPermission denied")).toBe(
      'unreachable',
    )
    expect(classifyPushFailure('fatal: unable to access, could not resolve host: example.invalid')).toBe(
      'unreachable',
    )
  })

  it('treats an unexplained rejection as rejected, not as divergence', () => {
    expect(
      classifyPushFailure("error: failed to push some refs to 'github.com:geoidesic/kilt.git'"),
    ).toBe('rejected')
  })

  it('returns unknown for empty output', () => {
    expect(classifyPushFailure('')).toBe('unknown')
    expect(classifyPushFailure('   ')).toBe('unknown')
  })
})

describe('assessForcePushSafety', () => {
  it('is safe when the remote has nothing this branch lacks', () => {
    expect(assessForcePushSafety(NONE)).toBe('safe')
  })

  it('is unsafe when files exist on the remote but not locally', () => {
    expect(assessForcePushSafety(REMOTE_HAS_WORK)).toBe('unsafe')
  })

  it('only asks for review when remote-only commits change no local paths', () => {
    expect(assessForcePushSafety(AMENDED)).toBe('review')
  })

  it('never reports a safe verdict while remote-only commits exist', () => {
    // Regression guard: the amended-branch case must never be waved through.
    expect(assessForcePushSafety({ ...AMENDED, remoteOnlyPaths: 0 })).not.toBe('safe')
  })
})

describe('factsFor', () => {
  it('describes an amended branch in both directions', () => {
    expect(factsFor(AMENDED)).toBe('1 commit only on the remote · 9 commits only locally · 21 files changed on both sides')
  })

  it('leads with lost files when the remote has paths missing locally', () => {
    expect(factsFor(REMOTE_HAS_WORK)).toBe(
      '3 commits only on the remote · 9 commits only locally · 4 files missing locally',
    )
  })

  it('pluralizes single items', () => {
    expect(factsFor({ remoteOnlyCount: 1, localOnlyCount: 0, remoteOnlyPaths: 1, changedPaths: 0 })).toBe(
      '1 commit only on the remote · 1 file missing locally',
    )
  })

  it('falls back to a matching state when nothing differs', () => {
    expect(factsFor(NONE)).toBe('Branches match')
  })
})

describe('remedyFor', () => {
  it('directs connectivity failures at the remote, not at force pushing', () => {
    expect(remedyFor('unreachable', 'review', 'Hold ⌘ to force push.')).toMatch(/remote URL and your credentials/)
  })

  it('does not advertise force pushing when it is unsafe', () => {
    const remedy = remedyFor('diverged', 'unsafe', 'Hold ⌘ to force push.')
    expect(remedy).toMatch(/files this branch does not/)
    expect(remedy).not.toMatch(/Hold ⌘ to force push/)
  })

  it('never advises a pull from a toast shown after a push failed', () => {
    // Regression guard: this toast is raised *after* a rejected push, and a
    // diverged branch also fails Kilt's fast-forward-only pull. Telling the
    // user to pull is advice that points at a command already known to fail.
    for (const safety of ['safe', 'review', 'unsafe'] as const) {
      expect(remedyFor('diverged', safety, 'Hold ⌘ to force push.')).not.toMatch(/pull or merge|Pull or merge first/i)
    }
  })

  it('advertises the shortcut when it is safe', () => {
    expect(remedyFor('diverged', 'safe', 'Hold ⌘ to force push.')).toContain('Hold ⌘ to force push.')
  })
})

describe('diagnosePush', () => {
  it('diagnoses the rewritten-branch rejection as review, with the shortcut', () => {
    const diagnosis = diagnosePush(NON_FAST_FORWARD_STDERR, AMENDED, 'Hold ⌘ and click Push to force push.')

    expect(diagnosis.kind).toBe('diverged')
    expect(diagnosis.safety).toBe('review')
    expect(diagnosis.title).toBe('Push rejected: local history was rewritten')
    expect(diagnosis.facts).toContain('1 commit only on the remote')
    expect(diagnosis.remedy).toContain('Hold ⌘ and click Push')
  })

  it('warns loudly when the remote holds work this branch lacks', () => {
    const diagnosis = diagnosePush(NON_FAST_FORWARD_STDERR, REMOTE_HAS_WORK, 'Hold ⌘ and click Push.')

    expect(diagnosis.safety).toBe('unsafe')
    expect(diagnosis.title).toBe('Push rejected: diverged — remote has files you do not have')
    expect(diagnosis.facts).toContain('4 files missing locally')
  })

  it('reports a safe verdict when the remote is fully contained locally', () => {
    const diagnosis = diagnosePush(NON_FAST_FORWARD_STDERR, NONE, 'Hold ⌘ and click Push.')

    expect(diagnosis.safety).toBe('safe')
    expect(diagnosis.title).toBe('Push rejected: force push is safe')
    expect(diagnosis.facts).toBe('Branches match')
    expect(diagnosis.remedy).toContain('Nothing on the remote would be lost')
  })

  it('treats a rewritten branch that adds only local files as reviewable, not destructive', () => {
    // The real amended-branch shape from this repository: the remote tip has
    // nothing this branch lacks (no `D` statuses), only local additions (`A`)
    // and edits on both sides. Nothing is provably lost.
    const probes = { remoteOnlyCount: 1, localOnlyCount: 10, remoteOnlyPaths: 0, changedPaths: 33 }
    const diagnosis = diagnosePush(NON_FAST_FORWARD_STDERR, probes, 'Hold ⌘ and click Push.')

    expect(diagnosis.safety).toBe('review')
    expect(diagnosis.facts).toContain('33 files changed on both sides')
    expect(diagnosis.facts).not.toContain('missing locally')
    expect(diagnosis.remedy).toContain('Hold ⌘ and click Push')
  })

  it('keeps connectivity failures out of the force-push path entirely', () => {
    const diagnosis = diagnosePush('fatal: Permission denied (publickey).', NONE, 'Hold ⌘ and click Push.')

    expect(diagnosis.kind).toBe('unreachable')
    expect(diagnosis.remedy).not.toContain('Hold ⌘ and click Push')
  })
})

describe('titleFor', () => {
  it('distinguishes rejection causes', () => {
    expect(titleFor('unreachable', 'review')).toMatch(/could not reach/)
    expect(titleFor('rejected', 'review')).toMatch(/rejected by the remote/)
    expect(titleFor('behind', 'review')).toMatch(/remote is ahead/)
  })
})

const FF_ONLY_STDERR = 'fatal: Not possible to fast-forward, aborting.'

describe('remedyForPull', () => {
  it('never advertises force push', () => {
    for (const kind of ['diverged', 'behind', 'rejected', 'unreachable', 'unknown'] as const) {
      expect(remedyForPull(kind, 'Hold ⌘ and click Pull to rebase.')).not.toMatch(/force push|Force push/i)
    }
  })

  it('directs divergence at the rebase-pull shortcut', () => {
    expect(remedyForPull('diverged', 'Hold ⌘ and click Pull to rebase onto the upstream.')).toContain(
      'Hold ⌘ and click Pull to rebase onto the upstream.',
    )
  })
})

describe('titleForPull', () => {
  it('names divergence without claiming a rewrite', () => {
    expect(titleForPull('diverged')).toBe('Pull failed: branches diverged')
    expect(titleForPull('diverged')).not.toMatch(/rewritten/)
  })
})

describe('diagnosePull', () => {
  it('explains ff-only divergence with rebase, not force push', () => {
    const diagnosis = diagnosePull(
      FF_ONLY_STDERR,
      REMOTE_HAS_WORK,
      'Hold ⌘ and click Pull to rebase onto the upstream.',
    )

    expect(diagnosis.kind).toBe('diverged')
    expect(diagnosis.title).toBe('Pull failed: branches diverged')
    expect(diagnosis.remedy).toContain('Hold ⌘ and click Pull to rebase')
    expect(diagnosis.remedy).not.toMatch(/force push/i)
    expect(diagnosis.facts).toContain('3 commits only on the remote')
  })

  it('keeps connectivity failures out of the rebase path', () => {
    const diagnosis = diagnosePull('fatal: Permission denied (publickey).', NONE, 'Hold ⌘ and click Pull.')

    expect(diagnosis.kind).toBe('unreachable')
    expect(diagnosis.title).toMatch(/could not reach/)
    expect(diagnosis.remedy).toMatch(/credentials/)
    expect(diagnosis.remedy).not.toContain('Hold ⌘')
  })
})
