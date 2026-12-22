# Workspace

One window. VS Code-style layout: left sidebar, centre panel, right sidebar, bottom console.

## Regions

- **Top bar** — app name, selected repository, settings.
- **Left sidebar** — [Repositories](./repositories.md) and [Search](./search.md).
- **Centre** — [commit history](./commit-history.md) or [working tree](./working-tree.md), or [file history](./file-history.md) when a file is open.
- **Right sidebar** — Details, Branches, Stashes, Graph. Opening a file diff replaces Details with a Diff tab.
- **Console** — [Git command log](./console.md).

## Layout

Drag the dividers to resize the sidebars, the console, the staged/unstaged split, and the graph/list split.

Collapse either sidebar to a narrow rail. Expand it from the rail.

On a narrow window, sidebars shrink so the centre panel stays usable.

## UI scale

Resize the whole UI with the same shortcuts a browser uses for zoom:

| Shortcut | Action |
| --- | --- |
| `⌘/Ctrl` + `+` (or `=`) | Increase scale by 10% |
| `⌘/Ctrl` + `-` | Decrease scale by 10% |
| `⌘/Ctrl` + `0` | Reset to 100% |

Scale runs from 50% to 140%. The value is saved with the rest of the layout. **Reset display** in [Settings](./settings.md) also returns scale to 100%.

E.g.

<img alt="kilt-graph" src="../images/kilt-graph.jpg" />
<img alt="kilt-graph" src="../images/kilt-graph-scaled.jpg" />


## Persistence

Layout, selected repository, groups, tabs, collapsed groups, and settings restore on the next launch. State is written to the native workspace store, not browser storage.

Closing the window saves layout first.


## Responsive
Kilt adabpts well to narrow formats too. E.g.:

<img alt="kilt-graph" src="../images/kilt-narrow.jpg" />
