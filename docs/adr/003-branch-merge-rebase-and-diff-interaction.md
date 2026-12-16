# Add branch merge and rebase, with hunk staging and conflict resolution in the Diff tab

- **Status:** Accepted
- **Date:** 2026-09-28

## Context

Kilt can create branches, switch branches, and stash, but it cannot merge or
rebase. `git_merge` and `git_rebase` do not exist as Tauri commands, there is no
merge or rebase entry in the `GitOperation` union in `src/lib/types.ts`, and the
Git service exposes only `switchBranch`, `checkout`, `createBranch`, `fetch`,
`pull`, and `push` as branch-affecting mutations.

Two separate needs were discussed and are decided together here because they
share most of their enabling work:

1. **Branch integration.** A user needs to bring one branch into another.
2. **A usable working tree afterwards.** A merge or rebase that stops on a
   conflict must be understandable and resolvable in the UI. Today the Diff tab
   cannot support this at all.

### Why a single decision

The enabling work is shared and non-trivial:

- The native Git layer cannot currently supply input to a Git child process, so
  it cannot run `git apply`. Both hunk staging and file-level conflict
  resolution depend on `git apply`.
- The Diff tab's parser discards conflict markers entirely, so a conflicted file
  currently renders incorrectly rather than merely missing features.

Deciding either feature alone would leave the other blocked on the same
plumbing, so they are recorded as one decision with an ordered delivery plan.

### Constraints established in the project

- Git work must not block the webview/UI thread; see
  [`ai-harness/policies/git-process-execution.md`](../../ai-harness/policies/git-process-execution.md).
- Native Git work stays behind the existing Git service, receives arguments as
  separate values, and never goes through a shell string.
- Modals and confirmations must follow
  [`ai-harness/policies/modal-design.md`](../../ai-harness/policies/modal-design.md),
  including the requirement that one Escape dismisses only the topmost layer.
- Inputs from the renderer are untrusted; branch names and paths are validated
  in Rust before Git sees them.
- Staged-change mutation already follows a deliberately narrow style: `pull`
  uses `--ff-only` so mutations stay predictable, and the codebase generally
  lets conflicts surface as command failures rather than resolving them.

## Decision

Add branch integration behind a **per-branch context menu in the Branches tab**
of the right sidebar, and extend the Diff tab so a conflicted working tree is
recoverable. Deliver in the ordered slices below. Rebase is **deferred** to a
later slice; the menu grammar accommodates it immediately.

### Entry point: branch context menu

Right-clicking a branch row in the Branches tab (`DetailsSidebar.svelte`) opens
a menu whose labels name both sides of the operation, so the direction is
unambiguous and never inferred from context:

- **Merge *row* into *current*** — the operation is always source = the branch
  under the pointer, destination = the checked-out branch.
- **Rebase *current* onto *row*** — deferred; the item may ship disabled or
  absent until implemented.

An action button in the branch bar next to **Switch** was considered and
rejected; see options below.

The menu is also the intended home for future branch actions (delete, rename,
set upstream, copy name), so it is built as a general branch-actions surface
rather than a merge-only affordance.

### Confirmation

A merge and a rebase are confirmed in a two-layer modal matching the existing
**Switch** flow: a list or menu, then a stacked confirmation that names what
merges into what.

Before confirming, the dialog shows source and destination branch names and
what will change. **The commit counts shown must not reuse `Branch.ahead` and
`Branch.behind`.** Those fields come from `%(upstream:track,nobracket)` and
describe distance from the *remote tracking branch*, not from the merge target.
A separate ahead/behind-versus-target query is required, reusing the existing
`%(ahead-behind:...)` approach and `parse_ahead_behind` helper already used for
base-branch resolution.

### Native capability: stdin, not a temporary patch file

Extend the native Git layer so a command can pipe a patch to Git on **stdin**,
exposed as a typed command used by `git apply`.

`build_command` in `src-tauri/src/git.rs` currently pipes only stdout and
stderr, and leaves stdin inherited. A child inheriting a GUI app's stdin would
block waiting for input or read immediate EOF, so `git apply` would fail
non-deterministically. The change is confined to:

1. Add `.stdin(Stdio::piped())` to `build_command`.
2. Take the `ChildStdin` handle after `spawn` and write the patch bytes.
3. **Close the handle** so the child receives end-of-file. `git apply` waits for
   EOF before it begins, so a retained handle deadlocks the command.

The write must run on its own thread, mirroring the existing stdout and stderr
reader threads, so a patch larger than the pipe buffer cannot deadlock against
Git's own output. Cancellation already polls at a fixed interval and kills the
child; a write to a killed child's pipe fails with a broken-pipe error, which
must be ignored rather than reported as a command failure.

**Console rendering is a deliberate part of this decision.** The console command
string is built as `format!("git {}", args.join(" "))`, so a patch supplied on
stdin is invisible there. The command is displayed as `git apply` with an
explicit marker that input was piped, so a user does not read the entry as a
failed or empty command.

### Slices

Slices are ordered by dependency. S0 and S1 add no UI.

**S0 — Conflict status parsing (Rust).**
`FileChangeKind` gains a `conflicted` member, and `FileChangeDto` gains a
`conflict` field carrying the parsed conflict type. Unmerged (`u`) porcelain
entries are reported once, in a new `GitStatusDto.conflicts` list, instead of
appearing in both the staged and unstaged lists. Today the same path is pushed
into both lists, so a conflicted file is listed twice and labelled `modified`.
Fully unit-testable against the existing `git_parse.rs` tests.

The conflict type (`UU`, `AA`, `DU`, …) is read from **`<XY>`**, not `<sub>`.
In an unmerged porcelain v2 entry `<sub>` is the *submodule* state — `N...` for
an ordinary file — and carries no conflict information at all, so reading it
makes every conflict degrade to an unrecognised type without any error.

**S1 — Native commands and plumbing.**
Typed commands for merge, rebase, merge-abort, and the ahead/behind-versus-target
query; `merge`, `rebase`, and `merge-abort` added to the `GitOperation` union;
matching service functions in `src/lib/services/git.ts` and bindings in
`src/lib/tauri.ts`. Verified by the existing `src-tauri/tests/` integration style.

**S2 — Context menu, merge, and confirmation.**
The branch context menu, the merge action, and the confirmation modal.

**S3 — In-progress detection and abort.** *Deliberately not deferred.*
`GitStatus.operationInProgress` is declared and surfaced in the UI but is
**always `None`**: it is initialised to `None` and never assigned. The current
status arguments emit no in-progress-operation header, so this requires
checking for `MERGE_HEAD` and `REBASE_HEAD` rather than a parser change.
Shipping merge without this would let a conflicted merge strand the user in a
state the app cannot describe or escape. Context-menu entries are disabled while
an operation is in progress.

**S4 — `git apply` with stdin (native).** The shared primitive from S5 and S6.

**S5 — Hunk stage and unstage.**
Refactor the Diff parser to retain hunk headers, group lines by hunk, and
understand conflict markers. Add per-hunk stage/unstage of contiguous line
ranges, via a synthesized patch applied with `git apply`.

**S6 — Conflict resolution.**
Resolution actions at file granularity first: accept incoming, accept outgoing,
accept both, and mark as resolved. Accepting one side of a conflict uses
`git checkout --ours` or `--theirs` followed by `git add`; accepting both
concatenates both sides and applies the result as a patch.

### Conflict presentation

A conflicted file is marked with a warning indicator in the changes view.
Because of S0, that indicator is backed by real conflict data rather than by
inferring conflicts from generic modifications.

Conflicted files currently render in a two-column Unstaged/Staged split driven
by a single persisted ratio. A third Conflicted group requires either a second
ratio or a different layout. **This is an open layout decision, not settled
here.**

### Rebase is deferred, with a recorded reason

The menu grammar supports shipping both labels at once, but rebase is
implemented later because **ours and theirs are inverted during a rebase**:
"theirs" is the commit being replayed, not the branch being merged. A single
resolution UI shared by both operations would resolve conflicts backwards
unless it distinguishes them. Merge lands first; rebase follows once that
distinction is handled.

## Options considered

### Entry point

**Action button in the branch bar next to Switch (rejected).** The branch bar
already renders the current branch, so the destination is always on screen, and
the flow resembles the existing Switch modal. Rejected because merge has two
sides while switch has one: a context menu on a branch row is ambiguous about
direction unless each item spells out both names, and once a general branch
context menu exists the button becomes redundant. The branch bar also reads as
"where am I" rather than an action surface.

**Both button and context menu (rejected for now).** Rejected as redundant
given the menu is the eventual home, and because it doubles the verification
surface for the same operation.

**Context menu (selected).** Direction is explicit in each label, it is the
better long-term home, and one grammar serves merge now and rebase later.

### Native input mechanism

**stdin (selected).** Keeps patch content out of the filesystem. Requires
adding a third pipe, a writer thread, and correct EOF signalling. Confinement to
`build_command`, `wait_for_child`, and one new typed command means it stays
inside the existing `spawn_blocking` path and preserves cancellation registration
and lifecycle events.

**Temporary patch file (rejected).** Avoids the concurrency and EOF subtleties.
Rejected because it writes source-code content to disk in a temp location,
requires cleanup on crash and cancellation, needs its own path validation, and
leaves residue a user cannot see or control. The concurrency it avoids is
manageable and has an obvious shape.

**Per-file working-tree writes (rejected as a general path).** Whole-file
resolution can be expressed as `git checkout --ours`/`--theirs` plus `git add`,
which needs no new I/O capability. This remains available and is used in S6, but
it cannot express "accept both" or hunk-level staging, so it is not a substitute
for stdin.

**Requiring the user to resolve conflicts by editing files outside the app
(rejected).** Would make a conflicted merge a dead end in the UI, which is the
specific risk S3 is meant to remove.

### Conflict presentation

**Both styles, switchable as an app setting, inline implemented first (selected).**
Inline conflict regions in the existing visual diff, reusing the current gutter,
with a new preference (e.g. `ConflictStyle = 'inline' | 'three-way'`) following
the established `DiffStyle` path through preferences, `SettingsModal`, and the
workspace store. A three-way view is a separate pane reading the `:1`, `:2`, and
`:3` stages, which is cheap to read and needs no write capability. Inline ships
first because it reuses the existing renderer.

**Three-way only (rejected).** More capable on paper, but requires a new pane and
a new read path before anything is usable, delaying the point at which a
conflicted merge becomes survivable.

**Neither, file-level actions only (rejected as the terminal state).** Sufficient
for recoverability, but hunk staging was explicitly requested and is decided.

**Drop the setting, ship one style only (rejected).** The user explicitly asked
for both, switchable. The accepted cost is that adding a preference field means
a Rust `UiState` field and a workspace-store schema change, which per ADR 002
means a version bump and migration, not only a TypeScript change.

### Merge strategy

**Allow both fast-forward and true merge commits (accepted).** The existing
`--ff-only` discipline on `pull` could have been mirrored, but it cannot express
merging two diverged branches, which is a primary reason to want this feature.

**Fast-forward only (rejected).** Smaller, and consistent with `pull`, but cannot
serve the main use case.

## Consequences

### Positive

- Branch integration is reachable from the branch list itself, with the direction
  of every operation explicit in its label.
- A conflicted merge or rebase becomes describable and escapable in the UI
  rather than stranding the user.
- Conflicted files stop being double-listed and mislabelled as `modified`.
- One stdin primitive, built once, serves both hunk staging and conflict
  resolution.
- Patch content is never written to the filesystem.
- The branch context menu is reusable for future branch actions.

### Negative or accepted trade-offs

- Hunk staging and conflict resolution are gated on S4, the stdin primitive;
  S0 through S3 ship without them.
- The stdin path adds a third pipe, a writer thread, EOF handling, and
  broken-pipe tolerance during cancellation.
- `Branch.ahead`/`behind` remain remote-tracking values and must not be reused
  for merge comparisons; a separate query is needed.
- Adding the conflict style preference requires a workspace-store schema version
  bump and migration. **Done:** schema 2, additive via `#[serde(default)]`, so
  no existing document needs rewriting.
- The Diff parser is refactored (hunk headers, hunk grouping, conflict markers)
  before either interaction is added, which changes shared code early.
- A third changes-panel group still needs a layout decision.
- A `git apply` console entry cannot show its input, so its display is marked.
- Rebase ships later than merge, so the feature set is temporarily asymmetric.

## Follow-up

- Settle the third changes-panel layout for conflicted files (a third column
  versus a group above the existing split) before implementing S6.
  **Settled and partially done:** no third column. Conflicted files appear in
  the Unstaged column with a warning marker, sorted first, and open the Diff
  tab where the S6 resolution actions live. This closes the reachability gap
  below; a third column remains possible later as a separate pass.
- Confirm whether the whole-file conflict actions ship with S3 or with S6; they
  are viable at S3 and would make a conflicted merge survivable earlier.
- ~~Implement S0: `conflicted` kind, single-entry conflict reporting, parsed
  conflict type.~~ **Done.** `ConflictType` enum, `FileChangeDto.conflict`, and a
  new `GitStatusDto.conflicts` list; unmerged entries are reported once.
- ~~Implement S1: merge, rebase, merge-abort commands, ahead/behind-versus-target
  query, `GitOperation` additions.~~ **Done.** Four typed Tauri commands,
  `AheadBehindDto` + `parse_ahead_behind_target`, `GitOperation` additions, service
  functions, and bindings. Rebase has its native command but no UI entry until
  the ours/theirs inversion is handled.
- Implement S2: branch context menu, merge action, confirmation modal; run
  `bun run check:modals`. **Done.** Right-click menu on each branch row
  (`DetailsSidebar.svelte`), every label naming both sides; two-layer
  confirmation matching the Switch flow, with counts from the
  ahead/behind-versus-target query. Rebase ships as a disabled item.
- Implement S3: in-progress detection via `MERGE_HEAD`/`REBASE_HEAD`, populate
  `operationInProgress`, abort action, disable context-menu entries while busy.
  **Done.** Detection reads Git's state files via
  `git rev-parse --absolute-git-dir` — porcelain v2 emits no in-progress
  header, and the git directory is not `<repo>/.git` for a linked worktree.
  Each operation maps to its own `--abort`; an unrecognised label offers no
  abort rather than dispatching a doomed command.
- Implement S4: stdin piping in the native Git layer, with writer thread, EOF
  handling, broken-pipe tolerance, and console display marker. **Done.**
  `stdin` is piped for *every* command, not only `git apply` — inheritance is
  non-deterministic on macOS, whereas a closed pipe delivers an immediate EOF
  that commands ignoring stdin never notice. The write runs on its own thread
  (a 152 KiB patch test covers the deadlock an inline write would cause) and
  swallows write errors, since cancellation kills the child and turns the write
  into EPIPE. Console entries render as
  `git apply … [input: N bytes piped on stdin]`; patch content is never echoed.
- Add unit and integration tests for conflict parsing, merge and rebase command
  construction, cancellation during a stdin write, and the ahead/behind query.
  **Largely done.** Conflict parsing, merge/rebase/abort construction, stdin
  piping (including a large patch, a rejected patch, and the console marker),
  and the ahead/behind query are all covered. Cancellation *during a stdin
  write* is not yet covered directly.
- ~~Implement S5: Diff parser hunk refactor, then per-hunk stage/unstage.~~
  **Done.** `parseDiff` returns lines *grouped by hunk*, keeps hunk headers,
  and understands conflict markers. The old parser could not read a conflicted
  file at all: `git diff -- <conflicted-path>` emits a **combined** diff
  (`diff --cc`, `@@@ -a,b -c,d +e,f @@@`, two-column body prefixes), whose
  header matches no `@@` pattern — so every line was silently dropped and the
  file rendered as an empty diff. Conflict regions are read from the working
  tree's `<<<<<<<`/`=======`/`>>>>>>>` markers, which are stable across both
  diff shapes, and each side is tagged `ours`/`theirs`. `buildHunkPatch`
  re-emits one hunk as a standalone patch that `git apply` accepts. The Diff
  tab renders a stage/unstage control per hunk, shown only where the action is
  meaningful: not for a commit diff (immutable), an untracked file (no committed
  base), or a conflicted file (unresolved). Viewing a staged diff reverses the
  same patch instead.
- ~~Implement S6: file-level conflict resolution actions, then the `ConflictStyle`
  preference and the three-way view.~~ **Done.** Accept ours / theirs / both /
  keep, with the `git add` that records the resolution — without it the path
  stays unmerged (`git ls-files -u` still reports three entries) and the merge
  cannot be completed. Accepting both sides is a working-tree write, done
  natively so path validation stays in Rust. The three-way view reads
  `git cat-file blob :1|:2|:3:<path>` — blobs already in the object database,
  no write capability — and a stage that does not exist (an add/add conflict has
  no ancestor) reads as absent rather than failing. "Accept ours/theirs" is
  **withheld during a rebase**: `:2:`/`:3:` are swapped there, so the same
  buttons would resolve conflicts backwards; only "Mark resolved" is offered.
  The three-way panes are labelled from the operation in progress for the same
  reason. `ConflictStyle` (`inline` / `three-way`) is workspace schema **2**;
  the field is `#[serde(default)]`, so a version 1 document needs no rewrite.
  **Correction — S6 was unreachable when first marked done.** A conflicted path
  appears only on an `u` porcelain line, which S0 routes into
  `GitStatusDto.conflicts`; `RepositoryView` built both change columns from
  `staged`/`unstaged`/`untracked` only and never read `conflicts`. So a merge
  that stopped on conflicts listed no files anywhere, and since the S6 actions
  live inside the Diff tab — reachable only by opening a file — Abandon was the
  only way out. The feature was present and unusable, which is what the
  "settle the layout before S6" follow-up anticipated. Fixed by listing
  conflicts in the Unstaged column; the resolution actions are unchanged.
  Resolution remains **file-level**; per-region left/right/both is not built.
- Implement rebase action and handle the ours/theirs inversion during rebase.
- Update the MVP checklist to reflect the remaining work.
