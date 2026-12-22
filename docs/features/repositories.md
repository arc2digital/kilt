# Repositories

The left sidebar **Repositories** tab lists local Git worktrees registered in the workspace. Kilt does not clone; it opens folders that already exist on disk.

## Add

Use **＋** (**Add repository**) and pick a folder. Kilt checks that the folder is a Git worktree before adding it.

## Groups

**Add group** creates a named group. Drag a repository onto a group to move it. Collapse a group, or remove the group (repositories become ungrouped).

Ungrouped repositories appear under **Repositories**.

## Rename and remove

Rename a repository’s display name from the sidebar. The folder on disk is unchanged.

Remove a repository from Kilt with the row’s remove control. Confirm **Remove this repository?** with **Remove from Kilt**. **Keep repository** cancels. Removal does not delete the folder.

## Health

If Git is missing, the sidebar shows **Git not found**. Install Git or set `KILT_GIT_PATH`.

If a registered path is gone, **Missing repositories** lists it. **Locate** picks a new folder. **Remove** drops it from the workspace.

## Filter by name

The search toggle (**Search repositories by name**) filters the list. Content search is a separate tab; see [Search](./search.md).
