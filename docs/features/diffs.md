# Diffs

Opening a file from history, the working tree, or file history loads a **Diff** tab on the right sidebar.

## Styles

[Settings](./settings.md) chooses **Visual diff** (default) or **Git CLI**. Visual diffs use 5 or 10 context lines.

## Hunks

On a tracked working-tree visual diff (not untracked, not conflicted), each hunk has **Stage hunk** or **Unstage hunk**.

## Images

Raster images show **Old** and **New** panes. SVG is not previewed. Sides over the preview size limit are omitted.

## Conflicts

A conflicted file shows both sides. Actions:

- **Compare three ways** — Base, HEAD side, incoming side
- **Accept HEAD** / **Accept incoming** / **Accept both**
- During a rebase, one-side accept is hidden. Use **Mark resolved** after editing outside Kilt.

Resolve conflicts before staging the file. When no conflicted files remain, finish or **Abandon** from the [Branches](./branches.md) tab.
