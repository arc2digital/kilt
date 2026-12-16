<script lang="ts">
  /**
   * Commit history for one file, reached from a search result.
   *
   * Rows expand to show the files each commit touched, matching the central
   * panel's commit list so both surfaces behave identically. The header names
   * the file once, in full path form, under a single eyebrow: showing the file
   * name and the repository path as two stacked headings made the panel read
   * like it was describing two different subjects.
   */
  import type { Commit, Repository } from '../types'
  import { formatDateTime } from '../format-date'
  import { commitMessageStore } from '../stores/commit-message.svelte'
  import { loadCommitFiles, loadFileHistory } from '../services/git'

  let {
    repository,
    filePath,
    onopenfile = () => {},
    onclose = () => {},
    onrevertfile = () => {},
    onopeneditor = () => {},
    oncommitselect = () => {},
  }: {
    repository: Repository
    filePath: string
    onopenfile?: (commitHash: string, path: string) => void
    onclose?: () => void
    onrevertfile?: (commitHash: string, path: string) => void
    onopeneditor?: (commitHash: string, path: string) => void
    oncommitselect?: (commit: Commit) => void
  } = $props()

  let commits = $state<Commit[]>([])
  let loading = $state(true)
  let error = $state<string | null>(null)
  let requestId = 0

  let expandedCommits = $state<Record<string, boolean>>({})
  let commitFiles = $state<Record<string, string[]>>({})
  let loadingCommitFiles = $state<Record<string, boolean>>({})
  let commitFileErrors = $state<Record<string, string>>({})
  let contextMenu = $state<{ commit: Commit; path: string; x: number; y: number } | null>(null)

  $effect(() => {
    const request = ++requestId
    loading = true
    error = null
    void loadFileHistory(repository.id, repository.path, filePath)
      .then((history) => {
        if (request === requestId) commits = history
      })
      .catch((caught: unknown) => {
        if (request === requestId) error = caught instanceof Error ? caught.message : 'Unable to load file history'
      })
      .finally(() => {
        if (request === requestId) loading = false
      })
  })

  function fullCommitMessage(commit: Commit): string {
    return [commit.subject, commit.body].filter((part): part is string => Boolean(part?.trim())).join('\n')
  }

  /**
   * Expands a commit and lazily loads the files it changed, mirroring
   * `toggleCommit` in the central panel. Loading on first expand keeps a long
   * file history from firing one Git process per rendered row.
   */
  async function toggleCommit(commit: Commit) {
    const expanded = !expandedCommits[commit.hash]
    expandedCommits[commit.hash] = expanded
    if (expanded) {
      commitMessageStore.set(repository.id, commit.hash, fullCommitMessage(commit))
    } else {
      commitMessageStore.clear(repository.id, commit.hash)
    }
    if (!expanded || commit.hash in commitFiles || loadingCommitFiles[commit.hash]) return

    loadingCommitFiles[commit.hash] = true
    delete commitFileErrors[commit.hash]
    try {
      commitFiles[commit.hash] = await loadCommitFiles(repository.id, repository.path, commit.hash)
    } catch (caught) {
      commitFileErrors[commit.hash] = caught instanceof Error ? caught.message : 'Unable to load committed files'
    } finally {
      loadingCommitFiles[commit.hash] = false
    }
  }
</script>

<main class="main-panel file-history-panel">
  <header class="file-history-header">
    <div class="file-history-bar">
      <div class="file-history-heading">
        <span class="eyebrow">FILE HISTORY · {repository.name}</span>
        <h1>{filePath}</h1>
        <p class="file-history-location">{repository.path}/{filePath}</p>
      </div>
      <button class="file-history-close" aria-label="Close file history" onclick={onclose}>×</button>
    </div>
  </header>

  {#if loading}
    <div class="loading" role="status">Loading file history…</div>
  {:else if error}
    <div class="error-banner" role="alert">Unable to load file history: {error}</div>
  {:else if commits.length === 0}
    <div class="empty-sidebar">No history found for this file.</div>
  {:else}
    <section class="history file-history-list" aria-label="Commit history for {filePath}">
      {#each commits as commit (commit.hash)}
        {@const message = fullCommitMessage(commit)}
        {@const firstLine = message.split(/\r?\n/, 1)[0]}
        <div class="commit-entry file-history-entry">
          <div class="commit-row file-history-commit" role="button" tabindex="0" class:current-commit={false} onclick={() => {
            oncommitselect(commit)
            onopenfile(commit.hash, filePath)
          }} oncontextmenu={(event) => {
            event.preventDefault()
            contextMenu = { commit, path: filePath, x: event.clientX, y: event.clientY }
          }} onkeydown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              oncommitselect(commit)
              onopenfile(commit.hash, filePath)
            }
          }}>
            <button
              class="commit-toggle"
              aria-expanded={expandedCommits[commit.hash] ?? false}
              aria-controls={`history-files-${commit.hash}`}
              aria-label={`${expandedCommits[commit.hash] ? 'Collapse' : 'Expand'} files for commit ${commit.shortHash}`}
              onclick={(event) => { event.stopPropagation(); void toggleCommit(commit) }}
            >
              <span class="commit-dot" aria-hidden="true" class:expanded={expandedCommits[commit.hash]}></span>
            </button>
            <div class="commit-message">
              <button class="commit-subject" type="button" aria-label={message} onclick={(event) => event.stopPropagation()}>
                <span class="commit-subject-line">{firstLine}</span>
                {#if message !== firstLine}
                  <span class="commit-message-tooltip" role="tooltip">{message}</span>
                {/if}
              </button>
              <small>{commit.authorName} · {formatDateTime(commit.committedAt)}</small>
            </div>
            <code title={commit.hash}>{commit.shortHash}</code>
          </div>
          {#if expandedCommits[commit.hash]}
            <div class="commit-files" id={`history-files-${commit.hash}`}>
              {#if loadingCommitFiles[commit.hash]}
                <small>Loading committed files…</small>
              {:else if commitFileErrors[commit.hash]}
                <small class="commit-files-error">Unable to load files: {commitFileErrors[commit.hash]}</small>
              {:else if (commitFiles[commit.hash] ?? []).length === 0}
                <small>No files in this commit.</small>
              {:else}
                <ul>
                  {#each commitFiles[commit.hash] ?? [] as path (path)}
                    <li>
                      <a
                        class="commit-file-link"
                        href={`#history-${commit.hash}-${encodeURIComponent(path)}`}
                        onclick={(event) => {
                          event.preventDefault()
                          onopenfile(commit.hash, path)
                        }}
                        oncontextmenu={(event) => {
                          event.preventDefault()
                          contextMenu = { commit, path, x: event.clientX, y: event.clientY }
                        }}
                      ><code>{path}</code></a>
                    </li>
                  {/each}
                </ul>
              {/if}
            </div>
          {/if}
        </div>
      {/each}
    </section>
  {/if}
  {#if contextMenu}
    <div class="file-context-menu history-context-menu" role="menu" tabindex="-1" style={`left: ${Math.max(8, contextMenu.x)}px; top: ${Math.max(8, contextMenu.y)}px`} onclick={(event) => event.stopPropagation()} onkeydown={(event) => event.stopPropagation()}>
      <button type="button" role="menuitem" onclick={() => { onrevertfile(contextMenu!.commit.hash, contextMenu!.path); contextMenu = null }}>↺ <span>Revert file to this commit</span></button>
      <button type="button" role="menuitem" onclick={() => { onopeneditor(contextMenu!.commit.hash, contextMenu!.path); contextMenu = null }}>↗ <span>Open this version in editor</span></button>
    </div>
  {/if}
</main>