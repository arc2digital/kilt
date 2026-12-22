# Branches

## Current branch

The centre branch bar shows the current branch (or `detached`) and **Switch**, which opens the branch list.

**＋ Branch** creates a branch from the current HEAD, then offers to switch to it.

## Branches tab

The right sidebar **Branches** tab lists:

- **In this workspace** — local branches. Click to switch. Right-click for merge, rebase, delete.
- **On the remote** — remote-tracking refs. Right-click for checkout, delete on the remote, stop tracking.

**Refresh** fetches with prune, then reloads the list.

### Local menu

- **Merge \<branch\> into \<current\>** — confirmation shows fast-forward vs merge commit. Conflicts stay in the working tree.
- **Rebase \<current\> onto \<branch\>** — shown, currently disabled (**Rebase is not available yet**).
- **Delete \<branch\>** — not offered for the checked-out branch.

### Remote menu

- **Check out \<name\> as a local branch** — creates a local branch that tracks the remote ref.
- **Delete \<name\> on \<remote\>** — deletes the branch on the server after confirmation.
- **Stop tracking \<name\>** — drops the local remote-tracking ref; the server branch stays.

## In-progress operations

If a merge, rebase, cherry-pick, or revert is paused, the Branches tab shows a banner. Resolve conflicts in [Diffs](./diffs.md). When none remain, **Commit merge** finishes with the existing message. **Abandon** aborts the operation.
