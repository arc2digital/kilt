# Working tree

**WORKING TREE CHANGES** lists unstaged and staged files. Open it from the change-count control on the branch bar, or with `⌘/Ctrl` + `` ` ``.

## Stage and unstage

Tick a file to stage or unstage it. Header checkboxes stage all unstaged files or unstage all staged files. Conflicted files have no stage checkbox; open the [diff](./diffs.md) and resolve there.

Drag across rows to multi-select. The staged/unstaged divider is resizable.

## Diff

Click a path to open the working-tree or staged patch in the right sidebar. Staging or unstaging that file reloads the open diff, or closes it if the change is gone.

## File actions

Right-click a file:

- **Open file**
- **Show in Finder** (macOS)
- **Revert** — restores selected files to HEAD after confirmation. Staged and unstaged changes on those paths are discarded.

## Commit

**Commit** appears when something is staged. Enter a message and **Save commit**. `↑` in the message field fills from the latest commit message.

## Stash

**Stash** stashes **staged changes only**. Restore and delete stashes on the [Stashes](./stashes.md) tab.

## Refresh

**Refresh** reloads status. `⌘/Ctrl` + `R` refreshes the current centre view.
