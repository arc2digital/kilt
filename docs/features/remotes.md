# Remotes

Centre toolbar: **Fetch**, **Pull**, **Push**. Ahead/behind counts appear on Push and Pull.

## Fetch

Fetches all remotes with prune.

## Pull

Default pull is `--ff-only`. If the branch diverged, Pull fails and a toast explains the next step.

`⌘/Ctrl` + click **Pull** asks to **Rebase onto the upstream?**, then runs `pull --rebase`. Conflicts pause the rebase; resolve them in [Diffs](./diffs.md).

## Push

Push uses the current branch’s upstream. A local-only branch is published with `-u`.

A rejected push shows a toast with the diagnosis. `⌘/Ctrl` + click **Push** asks **Force push this branch?**, then runs `--force-with-lease` (not `--force`).

## Details

The **Details** tab shows remotes and a detected host/provider. Host login is not part of Kilt; Git uses the credentials already configured on the machine.
