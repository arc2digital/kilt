# Features

Kilt is a single-window Git client. The left sidebar holds repositories and search. The centre panel is commit history or working-tree changes. The right sidebar holds details, branches, stashes, the graph, and file diffs. A command console sits at the bottom.

Each page below documents one feature as it exists in the current source.

| Feature | What it covers |
| --- | --- |
| [Workspace](./workspace.md) | Layout, divider resize, collapse, persistence, UI scale via browser zoom shortcuts |
| [Repositories](./repositories.md) | Add, group, rename, remove, missing paths, Git availability |
| [Search](./search.md) | Repository-name filter and tracked-file content search |
| [Commit history](./commit-history.md) | Centre-panel history, filter, commit details |
| [Working tree](./working-tree.md) | Stage, unstage, commit, revert, stash staged files |
| [Diffs](./diffs.md) | Visual and Git CLI diffs, hunks, images, conflicts |
| [Branches](./branches.md) | Switch, create, merge, delete, remote checkout |
| [Remotes](./remotes.md) | Fetch, pull, rebase pull, push, force-push with lease |
| [Graph](./graph.md) | Lane graph, checkout, revert, amend message, mixed reset |
| [Stashes](./stashes.md) | List, restore, delete |
| [File history](./file-history.md) | Per-file commit list and file-at-commit actions |
| [Console](./console.md) | Git command log, expand, copy, auto-hide |
| [Settings](./settings.md) | Diff style, context lines, display reset, auto-hide console |
| [Keyboard](./keyboard.md) | Shortcuts and list navigation |

## Out of scope

Kilt works on local repositories. It does not clone, authenticate to GitHub, open pull requests or issues, integrate `gh`, run MCP servers, or target mobile/web.
