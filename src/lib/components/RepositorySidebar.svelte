<script lang="ts">
  import { tick } from 'svelte'
  import type { Repository, RepositoryGroup } from '../types'
  import { createItemKeydownHandler } from '../keyboard'
  import { searchRepository } from '../services/git'
  import { repositoryStore } from '../stores/repositories.svelte'
  import Chevron from './Chevron.svelte'
  import TrashIcon from './TrashIcon.svelte'

  let {
    repositories,
    groups,
    collapsedGroupIds = [],
    oncollapsedgroupschange = () => {},
    selectedRepository,
    collapsed = false,
    activeTab = 'Repositories',
    onselect,
    oncollapse = () => {},
    ontabchange = () => {},
    onopenfile = async () => {},
    onfilehistory = () => {},
    onremove = async () => {},
  }: {
    repositories: Repository[]
    groups: RepositoryGroup[]
    collapsedGroupIds?: string[]
    oncollapsedgroupschange?: (ids: string[]) => void
    selectedRepository: Repository | null
    collapsed?: boolean
    activeTab?: 'Repositories' | 'Search'
    onselect: (repository: Repository) => void
    oncollapse?: () => void
    ontabchange?: (tab: 'Repositories' | 'Search') => void
    onopenfile?: (repository: Repository, path: string) => Promise<void>
    onfilehistory?: (repository: Repository, path: string) => void
    onremove?: (repository: Repository) => Promise<void>
  } = $props()

  const tabs = [
    { label: 'Repositories', icon: '▦' },
    { label: 'Search', icon: null },
  ] as const

  let tablistEl: HTMLElement | undefined = $state()
  let repoListEl: HTMLElement | undefined = $state()
  let footerEl: HTMLElement | undefined = $state()
  const tabItems = () => (tablistEl ? [...tablistEl.querySelectorAll<HTMLButtonElement>(':scope > button[role="tab"]')] : [])
  const repoItems = () => (repoListEl ? [...repoListEl.querySelectorAll<HTMLButtonElement>('.repo-item')] : [])
  const footerItems = () => (footerEl ? [...footerEl.querySelectorAll<HTMLButtonElement>(':scope > button')] : [])
  const onTabKeydown = createItemKeydownHandler(tabItems)
  const onRepoKeydown = createItemKeydownHandler(repoItems)
  const onFooterKeydown = createItemKeydownHandler(footerItems)

  let renamingId = $state<string | null>(null)
  let renameValue = $state('')
  let addingGroup = $state(false)
  let newGroupName = $state('')
  let addingRepo = $state(false)
  let addError = $state<string | null>(null)
  let searchQuery = $state('')
  let searchResults = $state<{ repository: Repository; path: string; line: number; content: string }[]>([])
  let searchErrors = $state<{ repository: Repository; message: string }[]>([])
  let searching = $state(false)
  let expandedResult = $state<string | null>(null)
  let fileActionError = $state<string | null>(null)
  const collapsedGroupSet = $derived(new Set(collapsedGroupIds))

  function toggleGroup(groupId: string): void {
    const next = new Set(collapsedGroupIds)
    if (next.has(groupId)) next.delete(groupId)
    else next.add(groupId)
    oncollapsedgroupschange([...next])
  }

  let draggedRepositoryId = $state<string | null>(null)
  let lastDragProbeTarget = $state<string | null>(null)
  let pointerDragCandidate = $state<{ repository: Repository; x: number; y: number } | null>(null)
  let pointerDragging = $state(false)
  let pointerDragPosition = $state({ x: 0, y: 0 })
  let suppressNextRepositoryClick = $state(false)
  let repositoryToRemove = $state<Repository | null>(null)
  let removingRepository = $state(false)
  let addErrorTimer: ReturnType<typeof setTimeout> | undefined
  // Pointer-driven, not CSS :hover: exiting a row to the right crosses the
  // trash button, and WKWebView can leave :hover stuck so the control stays lit.
  let hoveredRepoId = $state<string | null>(null)
  let litRemoveId = $state<string | null>(null)
  let repositoryNameSearchOpen = $state(false)
  let repositoryNameQuery = $state('')
  let repositoryNameSearchInput = $state<HTMLInputElement | undefined>()
  const repositoryNameFilter = $derived(
    repositoryNameSearchOpen ? repositoryNameQuery.trim().toLowerCase() : '',
  )
  const filteringRepositoryNames = $derived(repositoryNameFilter.length > 0)

  function matchesRepositoryName(repository: Repository): boolean {
    return !filteringRepositoryNames || repository.name.toLowerCase().includes(repositoryNameFilter)
  }

  const visibleRepositories = $derived(repositories.filter(matchesRepositoryName))
  const ungroupedRepositories = $derived(
    visibleRepositories.filter((repo) => repo.group === null),
  )
  const visibleGroups = $derived(
    filteringRepositoryNames
      ? groups.filter((group) => visibleRepositories.some((repo) => repo.group === group.id))
      : groups,
  )
  const noRepositoryNameMatches = $derived(
    filteringRepositoryNames && visibleRepositories.length === 0,
  )

  async function toggleRepositoryNameSearch(): Promise<void> {
    repositoryNameSearchOpen = !repositoryNameSearchOpen
    if (!repositoryNameSearchOpen) {
      repositoryNameQuery = ''
      return
    }
    await tick()
    repositoryNameSearchInput?.focus()
  }

  function closeRepositoryNameSearch(): void {
    repositoryNameSearchOpen = false
    repositoryNameQuery = ''
  }

  function groupIsExpanded(groupId: string): boolean {
    return filteringRepositoryNames || !collapsedGroupSet.has(groupId)
  }

  function onRepoRowPointerEnter(repositoryId: string): void {
    hoveredRepoId = repositoryId
  }

  function onRepoRowPointerLeave(repositoryId: string): void {
    if (hoveredRepoId === repositoryId) hoveredRepoId = null
    if (litRemoveId === repositoryId) litRemoveId = null
  }

  function onRepoRemovePointerEnter(repositoryId: string): void {
    litRemoveId = repositoryId
  }

  function onRepoRemovePointerLeave(repositoryId: string): void {
    if (litRemoveId === repositoryId) litRemoveId = null
  }

  $effect(() => {
    const query = searchQuery.trim()
    const repositorySnapshot = [...repositories]
    let current = true
    if (query.length < 2) {
      searchResults = []
      searchErrors = []
      searching = false
      return () => { current = false }
    }

    searching = true
    const timer = setTimeout(() => {
      void Promise.all(repositorySnapshot.map(async (repository) => {
        try {
          const matches = await searchRepository(repository.id, repository.path, query)
          return { repository, matches, error: null }
        } catch (caught) {
          return {
            repository,
            matches: [],
            error: caught instanceof Error ? caught.message : 'Search failed',
          }
        }
      })).then((outcomes) => {
        if (!current) return
        searchResults = outcomes.flatMap(({ repository, matches }) =>
          matches.map((match) => ({ repository, ...match })),
        )
        searchErrors = outcomes
          .filter((outcome): outcome is typeof outcome & { error: string } => outcome.error !== null)
          .map(({ repository, error }) => ({ repository, message: error }))
        searching = false
      })
    }, 250)

    return () => {
      current = false
      clearTimeout(timer)
    }
  })

  function showAddError(message: string) {
    addError = message
    clearTimeout(addErrorTimer)
    addErrorTimer = setTimeout(() => {
      addError = null
      addErrorTimer = undefined
    }, 4000)
  }

  async function startAddRepository() {
    addingRepo = true
    addError = null
    clearTimeout(addErrorTimer)
    addErrorTimer = undefined
    try {
      const result = await repositoryStore.addFromPicker()
      if (result.state === 'invalid') {
        showAddError(`Not a Git repository: ${result.path}`)
      } else if (result.state === 'error') {
        showAddError(result.message)
      }
    } finally {
      addingRepo = false
    }
  }

  let locatingRepoId = $state<string | null>(null)

  function repositoryForMissingPath(path: string): Repository | undefined {
    return repositories.find((repo) => repo.path === path)
  }

  async function locateMissingRepository(path: string) {
    const repository = repositoryForMissingPath(path)
    if (!repository || locatingRepoId) return
    locatingRepoId = repository.id
    addError = null
    clearTimeout(addErrorTimer)
    addErrorTimer = undefined
    try {
      const result = await repositoryStore.relocateFromPicker(repository.id)
      if (result.state === 'invalid') {
        showAddError(`Not a Git repository: ${result.path}`)
      } else if (result.state === 'error') {
        showAddError(result.message)
      }
    } finally {
      locatingRepoId = null
    }
  }

  function startRename(repository: Repository) {
    renamingId = repository.id
    renameValue = repository.name
  }

  async function commitRename() {
    if (renamingId && renameValue.trim()) {
      await repositoryStore.rename(renamingId, renameValue)
    }
    renamingId = null
  }

  async function commitNewGroup() {
    if (newGroupName.trim()) {
      await repositoryStore.createGroup(newGroupName)
    }
    newGroupName = ''
    addingGroup = false
  }

  function moveDraggedRepository(groupId: string | null) {
    const repositoryId = draggedRepositoryId
    console.log('[kilt-dnd] drop', { repositoryId, targetGroupId: groupId })
    draggedRepositoryId = null
    clearDropTargetHighlights()
    if (!repositoryId) return
    void repositoryStore.moveBetweenGroups(repositoryId, groupId)
  }

  function clearDropTargetHighlights() {
    const highlighted = [...(repoListEl?.querySelectorAll('.repo-group.drop-target') ?? [])]
    if (highlighted.length > 0) {
      console.log('[kilt-dnd] clear highlights', highlighted.map((group) => group.getAttribute('aria-label')))
    }
    highlighted.forEach((group) => {
      group.classList.remove('drop-target')
    })
  }

  function updateDropTarget(event: DragEvent, groupId: string | 'ungrouped') {
    event.preventDefault()
    clearDropTargetHighlights()
    if (draggedRepositoryId === null) return
    const group = event.currentTarget
    const groupLabel = group instanceof HTMLElement ? group.getAttribute('aria-label') : null
    if (groupLabel !== lastDragProbeTarget) {
      lastDragProbeTarget = groupLabel
      console.log('[kilt-dnd] dragover target changed', {
        draggedRepositoryId,
        groupId,
        eventTarget: event.target instanceof Element ? `${event.target.tagName}.${event.target.className}` : event.target,
        currentTarget: group instanceof Element ? `${group.tagName}.${group.className}` : group,
        group: groupLabel,
        clientX: event.clientX,
        clientY: event.clientY,
      })
    }
    if (group instanceof HTMLElement) {
      group.classList.add('drop-target')
    }
  }

  function updateDropTargetFromDrag(event: DragEvent) {
    if (draggedRepositoryId === null || !repoListEl) return
    const hoveredElement = document.elementFromPoint(event.clientX, event.clientY)
    const group = hoveredElement instanceof Element ? hoveredElement.closest('.repo-group') : null
    const groupLabel = group?.getAttribute('aria-label') ?? null
    if (groupLabel !== lastDragProbeTarget) {
      lastDragProbeTarget = groupLabel
      console.log('[kilt-dnd] source drag target changed', {
        draggedRepositoryId,
        hoveredElement: hoveredElement instanceof Element ? `${hoveredElement.tagName}.${hoveredElement.className}` : hoveredElement,
        group: groupLabel,
        clientX: event.clientX,
        clientY: event.clientY,
      })
    }
    clearDropTargetHighlights()
    if (group instanceof HTMLElement && repoListEl.contains(group)) {
      group.classList.add('drop-target')
    }
  }

  function updateDropTargetFromPointer(clientX: number, clientY: number) {
    if (!pointerDragging || !repoListEl) return
    const hoveredElement = document.elementFromPoint(clientX, clientY)
    const group = hoveredElement instanceof Element ? hoveredElement.closest('.repo-group') : null
    const targetGroup = group instanceof HTMLElement && repoListEl.contains(group) ? group : null
    const groupLabel = targetGroup?.getAttribute('aria-label') ?? null
    if (groupLabel === lastDragProbeTarget) return

    lastDragProbeTarget = groupLabel
    console.log('[kilt-dnd] pointer target changed', { repositoryId: draggedRepositoryId, group: groupLabel, clientX, clientY })
    clearDropTargetHighlights()
    targetGroup?.classList.add('drop-target')
  }

  function beginPointerDrag(event: PointerEvent, repository: Repository) {
    if (event.button !== 0) return
    event.preventDefault()
    if (event.currentTarget instanceof HTMLElement) {
      event.currentTarget.setPointerCapture?.(event.pointerId)
    }
    pointerDragPosition = { x: event.clientX, y: event.clientY }
    pointerDragCandidate = { repository, x: event.clientX, y: event.clientY }
  }

  function selectRepository(event: MouseEvent, repository: Repository) {
    if (suppressNextRepositoryClick) {
      event.preventDefault()
      suppressNextRepositoryClick = false
      return
    }
    onselect(repository)
  }

  function handlePointerMove(event: PointerEvent) {
    pointerDragPosition = { x: event.clientX, y: event.clientY }
    if (!pointerDragging && pointerDragCandidate) {
      const moved = Math.hypot(event.clientX - pointerDragCandidate.x, event.clientY - pointerDragCandidate.y)
      if (moved < 6) return
      draggedRepositoryId = pointerDragCandidate.repository.id
      pointerDragging = true
      suppressNextRepositoryClick = true
      lastDragProbeTarget = null
      console.log('[kilt-dnd] pointer drag start', { repositoryId: draggedRepositoryId, name: pointerDragCandidate.repository.name })
      repoListEl?.querySelector<HTMLElement>(`[data-repository-id="${CSS.escape(draggedRepositoryId)}"]`)?.classList.add('pointer-dragging')
    }
    updateDropTargetFromPointer(event.clientX, event.clientY)
  }

  function finishPointerDrag(event: PointerEvent) {
    if (!pointerDragCandidate && !pointerDragging) return
    if (pointerDragging) {
      const hoveredElement = document.elementFromPoint(event.clientX, event.clientY)
      const group = hoveredElement instanceof Element ? hoveredElement.closest<HTMLElement>('.repo-group') : null
      const targetGroupId = group?.dataset.groupId === 'ungrouped' ? null : group?.dataset.groupId
      if (group && repoListEl?.contains(group)) moveDraggedRepository(targetGroupId ?? null)
    }
    pointerDragCandidate = null
    pointerDragging = false
    if (suppressNextRepositoryClick) {
      window.setTimeout(() => (suppressNextRepositoryClick = false), 0)
    }
    endRepositoryDrag()
  }

  function endRepositoryDrag() {
    console.log('[kilt-dnd] drag end', { draggedRepositoryId, lastDragProbeTarget })
    repoListEl?.querySelectorAll('.repo-item.pointer-dragging').forEach((item) => item.classList.remove('pointer-dragging'))
    draggedRepositoryId = null
    lastDragProbeTarget = null
    clearDropTargetHighlights()
  }

  async function confirmRemoveRepository() {
    if (!repositoryToRemove || removingRepository) return
    removingRepository = true
    try {
      await onremove(repositoryToRemove)
      repositoryToRemove = null
    } finally {
      removingRepository = false
    }
  }

  function onRepoKeydownWithEdit(event: KeyboardEvent, repository: Repository) {
    if (event.key === 'F2') {
      event.preventDefault()
      startRename(repository)
      return
    }
    if (event.key === 'Delete' && !renamingId) {
      event.preventDefault()
      repositoryToRemove = repository
      return
    }
    onRepoKeydown(event)
  }

  /**
   * Tauri rejects with the raw value of the Rust command's `Err`, and
   * `open_file_with_default_app` returns `Err(String)`. A rejected string is
   * not an `Error`, so `caught instanceof Error` is false for these failures
   * and the fallback text replaces the reason the OS actually gave (for
   * example "Unable to resolve file path: No such file or directory"). Read
   * the value directly so the user is told what went wrong.
   */
  function toErrorMessage(caught: unknown, fallback: string): string {
    if (typeof caught === 'string' && caught.trim()) return caught
    if (caught instanceof Error && caught.message) return caught.message
    return fallback
  }

  async function openSearchResultFile(repository: Repository, path: string) {
    fileActionError = null
    try {
      await onopenfile(repository, path)
    } catch (caught) {
      fileActionError = toErrorMessage(caught, 'Unable to open file')
    }
  }

  /**
   * Splits a matched line into plain and matching segments so the reason a
   * result matched is visible at a glance. Without this the result rows show a
   * line of text with no indication of which part answered the query.
   */
  function highlightSegments(content: string, query: string): { text: string; match: boolean }[] {
    const needle = query.trim()
    if (!needle) return [{ text: content, match: false }]
    const segments: { text: string; match: boolean }[] = []
    const haystack = content.toLowerCase()
    const target = needle.toLowerCase()
    let cursor = 0
    // Matches are located case-insensitively, matching `git grep --ignore-case`.
    while (cursor < content.length) {
      const index = haystack.indexOf(target, cursor)
      if (index === -1) break
      if (index > cursor) segments.push({ text: content.slice(cursor, index), match: false })
      segments.push({ text: content.slice(index, index + needle.length), match: true })
      cursor = index + needle.length
    }
    if (cursor < content.length) segments.push({ text: content.slice(cursor), match: false })
    return segments.length > 0 ? segments : [{ text: content, match: false }]
  }
</script>


{#if pointerDragging && pointerDragCandidate}
  <div
    class="repository-drag-ghost"
    style={`left: ${pointerDragPosition.x + 14}px; top: ${pointerDragPosition.y + 14}px`}
    aria-hidden="true"
  >
    <span class="repo-icon">◈</span>
    <strong>{pointerDragCandidate.repository.name}</strong>
  </div>
{/if}

<aside
  class="sidebar left-sidebar"
  class:collapsed
  onpointermove={handlePointerMove}
  onpointerup={finishPointerDrag}
  onpointercancel={finishPointerDrag}
>
  {#if collapsed}
    <button class="sidebar-expand" aria-label="Expand repository sidebar" onclick={oncollapse}>›</button>
  {:else}
  <nav class="sidebar-tabs" aria-label="Left sidebar tabs" bind:this={tablistEl}>
    {#each tabs as tab (tab.label)}
      <button
        role="tab"
        id="left-tab-{tab.label.toLowerCase()}"
        aria-selected={activeTab === tab.label}
        aria-controls="left-panel-{tab.label.toLowerCase()}"
        class:active={activeTab === tab.label}
        tabindex={activeTab === tab.label ? 0 : -1}
        onkeydown={onTabKeydown}
        onclick={() => ontabchange(tab.label)}
      >
        <span class="sidebar-tab-icon" aria-hidden="true">
          {#if tab.icon}
            {tab.icon}
          {:else}
            <svg viewBox="0 0 24 24" focusable="false">
              <circle cx="10.8" cy="10.8" r="6.3" />
              <path d="m15.4 15.4 4.1 4.1" />
            </svg>
          {/if}
        </span><span>{tab.label}</span>
      </button>
    {/each}
    <button class="sidebar-collapse" aria-label="Collapse repository sidebar" onclick={oncollapse}>‹</button>
  </nav>
  {#if activeTab === 'Repositories'}
    <div
      class="sidebar-content"
      role="tabpanel"
      id="left-panel-repositories"
      aria-labelledby="left-tab-repositories"
      bind:this={repoListEl}
    >
      <div class="section-heading repository-list-heading" class:search-open={repositoryNameSearchOpen}>
        <div class="repository-list-heading-row">
          <span class="eyebrow">REPOSITORIES</span>
          <div class="section-heading-actions">
            <button
              type="button"
              class="repository-name-search-toggle"
              class:active={repositoryNameSearchOpen}
              aria-label="Search repositories by name"
              title="Search repositories by name"
              aria-expanded={repositoryNameSearchOpen}
              aria-controls="repository-name-search"
              onclick={() => void toggleRepositoryNameSearch()}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <circle cx="10.8" cy="10.8" r="6.3" />
                <path d="m15.4 15.4 4.1 4.1" />
              </svg>
            </button>
            <button aria-label="Add group" disabled={addingGroup} onclick={() => (addingGroup = true)}>
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <circle cx="9" cy="8" r="3" />
                <path d="M3.5 19c.6-3 2.8-4.5 5.5-4.5s4.9 1.5 5.5 4.5" />
                <circle cx="17" cy="9.5" r="2.2" />
                <path d="M16 14.6c2.3.2 3.9 1.5 4.4 3.9" />
              </svg>
            </button>
            <button aria-label="Add repository" disabled={addingRepo} onclick={() => void startAddRepository()}>＋</button>
          </div>
        </div>
        {#if repositoryNameSearchOpen}
          <input
            id="repository-name-search"
            class="sidebar-search-input repository-name-search-input"
            type="search"
            placeholder="Find repositories by name"
            aria-label="Find repositories by name"
            bind:this={repositoryNameSearchInput}
            bind:value={repositoryNameQuery}
            onkeydown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                // The console toggles on every window-level Escape. Keep this
                // keypress inside the search field so closing it leaves the
                // console as it was.
                event.stopPropagation()
                closeRepositoryNameSearch()
              }
            }}
          />
        {/if}
      </div>
      {#if !repositoryStore.gitAvailable}
        <div class="repo-group" role="alert">
          <h2>⚠ Git not found</h2>
          <p class="sidebar-note">
            A system Git executable is required. Set <code>KILT_GIT_PATH</code> or install Git.
          </p>
        </div>
      {/if}
      {#if repositoryStore.missingPaths.length > 0}
        <div class="repo-group" role="alert">
          <h2>⚠ Missing repositories</h2>
          {#each repositoryStore.missingPaths as missingPath (missingPath)}
            {@const missingRepo = repositoryForMissingPath(missingPath)}
            <div class="missing-row">
              <div class="missing-copy">
                {#if missingRepo}<strong>{missingRepo.name}</strong>{/if}
                <small>{missingPath}</small>
              </div>
              <div class="missing-actions">
                <button
                  type="button"
                  aria-label="Locate {missingRepo?.name ?? missingPath}"
                  disabled={locatingRepoId !== null}
                  onclick={() => void locateMissingRepository(missingPath)}
                >{locatingRepoId === missingRepo?.id ? 'Locating…' : 'Locate'}</button>
                <button
                  type="button"
                  aria-label="Remove {missingRepo?.name ?? missingPath} from workspace"
                  disabled={locatingRepoId !== null || !missingRepo}
                  onclick={() => { if (missingRepo) repositoryToRemove = missingRepo }}
                >Remove</button>
              </div>
            </div>
          {/each}
        </div>
      {/if}
      {#if noRepositoryNameMatches}
        <p class="sidebar-note repository-name-search-empty" role="status">No repositories match "{repositoryNameQuery.trim()}".</p>
      {/if}
      {#each visibleGroups as group (group.id)}
        {@const groupRepositories = visibleRepositories.filter((repo) => repo.group === group.id)}
        <section
          class="repo-group"
          data-group-id={group.id}
          aria-label="{group.name} repositories"
          ondragover={(event) => updateDropTarget(event, group.id)}
          ondrop={(event) => { event.preventDefault(); console.log('[kilt-dnd] group drop event', { groupId: group.id, groupName: group.name, target: event.target }); moveDraggedRepository(group.id) }}
        >
          <h2>
            <button class="group-toggle" aria-expanded={groupIsExpanded(group.id)} onclick={() => toggleGroup(group.id)}>
              <Chevron class="group-chevron" collapsed={!groupIsExpanded(group.id)} />
              <span>{group.name}</span>
              <small>{groupRepositories.length}</small>
            </button>
            <button
              class="group-remove"
              aria-label="Remove group {group.name}"
              onclick={() => void repositoryStore.removeGroup(group.id)}
            >×</button>
          </h2>
          {#if groupIsExpanded(group.id)}
          {#each groupRepositories as repository (repository.id)}
            {#if renamingId === repository.id}
              <!-- svelte-ignore a11y_autofocus -->
              <input
                class="rename-input"
                bind:value={renameValue}
                autofocus
                aria-label="Repository name"
                onkeydown={(event) => {
                  if (event.key === 'Enter') void commitRename()
                  if (event.key === 'Escape') renamingId = null
                }}
                onblur={() => void commitRename()}
              />
            {:else}
              <div
                class="repo-row"
                class:is-hovered={hoveredRepoId === repository.id}
                role="group"
                onpointerenter={() => onRepoRowPointerEnter(repository.id)}
                onpointerleave={() => onRepoRowPointerLeave(repository.id)}
              >
                <button
                  class:selected={selectedRepository?.id === repository.id}
                  class:missing={repositoryStore.isMissing(repository.path)}
                  class="repo-item"
                  class:dragging={pointerDragging && draggedRepositoryId === repository.id}
                  data-repository-id={repository.id}
                  draggable="false"
                  aria-current={selectedRepository?.id === repository.id ? 'true' : undefined}
                  ondragstart={(event) => {
                    draggedRepositoryId = repository.id
                    lastDragProbeTarget = null
                    clearDropTargetHighlights()
                    event.dataTransfer?.setData('text/plain', repository.id)
                    console.log('[kilt-dnd] drag start', { repositoryId: repository.id, name: repository.name, path: repository.path, dataTransferTypes: event.dataTransfer?.types })
                  }}
                  ondrag={(event) => updateDropTargetFromDrag(event)}
                  ondragend={endRepositoryDrag}
                  onkeydown={(event) => onRepoKeydownWithEdit(event, repository)}
                  onclick={(event) => selectRepository(event, repository)}
                  ondblclick={() => startRename(repository)}
                  title={repository.path}
                  onpointerdown={(event) => beginPointerDrag(event, repository)}
                >
                  <span class="repo-icon">◈</span>
                  <span class="repo-copy"><strong>{repository.name}</strong><small>{repository.path}</small></span>
                  {#if repositoryStore.isMissing(repository.path)}<span class="repo-status missing-badge" title="Repository not found">!</span>{/if}
                </button>
                <button
                  class="repo-remove"
                  class:is-lit={litRemoveId === repository.id}
                  aria-label="Remove {repository.name} from Kilt"
                  title="Remove from Kilt"
                  onpointerenter={() => onRepoRemovePointerEnter(repository.id)}
                  onpointerleave={() => onRepoRemovePointerLeave(repository.id)}
                  onclick={() => (repositoryToRemove = repository)}
                >
                  <TrashIcon />
                </button>
              </div>
            {/if}
          {/each}
          {/if}
        </section>
      {/each}
      {#if !filteringRepositoryNames || ungroupedRepositories.length > 0}
      <section
          class="repo-group"
          data-group-id="ungrouped"
          aria-label="Ungrouped repositories"
          ondragover={(event) => updateDropTarget(event, 'ungrouped')}
          ondrop={(event) => { event.preventDefault(); console.log('[kilt-dnd] ungrouped drop event', { target: event.target }); moveDraggedRepository(null) }}
        >
          <h2><button class="group-toggle" aria-expanded={groupIsExpanded('ungrouped')} onclick={() => toggleGroup('ungrouped')}><Chevron class="group-chevron" collapsed={!groupIsExpanded('ungrouped')} /><span>Repositories</span><small>{ungroupedRepositories.length}</small></button></h2>
          {#if groupIsExpanded('ungrouped')}
          {#each ungroupedRepositories as repository (repository.id)}
            {#if renamingId === repository.id}
              <!-- svelte-ignore a11y_autofocus -->
              <input
                class="rename-input"
                bind:value={renameValue}
                autofocus
                aria-label="Repository name"
                onkeydown={(event) => {
                  if (event.key === 'Enter') void commitRename()
                  if (event.key === 'Escape') renamingId = null
                }}
                onblur={() => void commitRename()}
              />
            {:else}
              <div
                class="repo-row"
                class:is-hovered={hoveredRepoId === repository.id}
                role="group"
                onpointerenter={() => onRepoRowPointerEnter(repository.id)}
                onpointerleave={() => onRepoRowPointerLeave(repository.id)}
              >
                <button
                  class:selected={selectedRepository?.id === repository.id}
                  class:missing={repositoryStore.isMissing(repository.path)}
                  class="repo-item"
                  class:dragging={pointerDragging && draggedRepositoryId === repository.id}
                  data-repository-id={repository.id}
                  draggable="false"
                  aria-current={selectedRepository?.id === repository.id ? 'true' : undefined}
                  ondragstart={(event) => {
                    draggedRepositoryId = repository.id
                    lastDragProbeTarget = null
                    clearDropTargetHighlights()
                    event.dataTransfer?.setData('text/plain', repository.id)
                    console.log('[kilt-dnd] drag start', { repositoryId: repository.id, name: repository.name, path: repository.path, dataTransferTypes: event.dataTransfer?.types })
                  }}
                  ondrag={(event) => updateDropTargetFromDrag(event)}
                  ondragend={endRepositoryDrag}
                  onkeydown={(event) => onRepoKeydownWithEdit(event, repository)}
                  onclick={(event) => selectRepository(event, repository)}
                  ondblclick={() => startRename(repository)}
                  title={repository.path}
                  onpointerdown={(event) => beginPointerDrag(event, repository)}
                >
                  <span class="repo-icon">◈</span>
                  <span class="repo-copy"><strong>{repository.name}</strong><small>{repository.path}</small></span>
                  {#if repositoryStore.isMissing(repository.path)}<span class="repo-status missing-badge" title="Repository not found">!</span>{/if}
                </button>
                <button
                  class="repo-remove"
                  class:is-lit={litRemoveId === repository.id}
                  aria-label="Remove {repository.name} from Kilt"
                  title="Remove from Kilt"
                  onpointerenter={() => onRepoRemovePointerEnter(repository.id)}
                  onpointerleave={() => onRepoRemovePointerLeave(repository.id)}
                  onclick={() => (repositoryToRemove = repository)}
                >
                  <TrashIcon />
                </button>
              </div>
            {/if}
          {/each}
          {/if}
      </section>
      {/if}
      {#if addingGroup}
        <!-- svelte-ignore a11y_autofocus -->
        <form class="group-create-form" onsubmit={(event) => { event.preventDefault(); void commitNewGroup() }}>
          <span class="group-create-icon" aria-hidden="true">▦</span>
          <input bind:value={newGroupName} autofocus aria-label="New group name" placeholder="Name this group" onkeydown={(event) => { if (event.key === 'Escape') addingGroup = false }} />
          <button type="submit" aria-label="Create group" disabled={!newGroupName.trim()}>Add</button>
          <button type="button" class="group-create-cancel" aria-label="Cancel new group" onclick={() => { addingGroup = false; newGroupName = '' }}>×</button>
        </form>
      {/if}
      {#if addError}
        <div class="toast toast-error" role="alert" aria-live="assertive">
          <span>{addError}</span>
          <button aria-label="Dismiss error" onclick={() => (addError = null)}>×</button>
        </div>
      {/if}
    </div>
  {:else}
    <div
      class="sidebar-search"
      role="tabpanel"
      id="left-panel-search"
      aria-labelledby="left-tab-search"
    >
      <label class="eyebrow" for="repository-content-search">SEARCH FILE CONTENTS</label>
      <input
        id="repository-content-search"
        class="sidebar-search-input"
        type="search"
        placeholder="Search all repositories"
        aria-label="Search repository contents"
        bind:value={searchQuery}
      />
      {#if searching}
        <p class="sidebar-note" role="status">Searching repositories…</p>
      {:else if searchQuery.trim().length < 2}
        <p class="sidebar-note">Enter at least 2 characters to search tracked files.</p>
      {:else if searchResults.length === 0 && searchErrors.length === 0}
        <p class="sidebar-note">No matches found.</p>
      {/if}
      <div class="sidebar-search-results" aria-live="polite">
        {#if fileActionError}
          <p class="sidebar-note search-error" role="alert">{fileActionError}</p>
        {/if}
        {#each searchResults as result (`${result.repository.id}:${result.path}:${result.line}`)}
          {@const resultKey = `${result.repository.id}:${result.path}:${result.line}`}
          <div class="search-result-group">
            <button
              class="search-result"
              aria-expanded={expandedResult === resultKey}
              onclick={() => (expandedResult = expandedResult === resultKey ? null : resultKey)}
              title={`${result.repository.path}/${result.path}`}
            >
              <strong>{result.repository.name}</strong>
              <code>{result.path}:{result.line}</code>
              <span class="search-result-match">
                {#each highlightSegments(result.content, searchQuery) as segment, index (`${index}-${segment.text}`)}
                  {#if segment.match}<mark>{segment.text}</mark>{:else}{segment.text}{/if}
                {/each}
              </span>
            </button>
            {#if expandedResult === resultKey}
              <div class="search-result-actions">
                <button onclick={() => void openSearchResultFile(result.repository, result.path)}>Open in editor</button>
                <button onclick={() => onfilehistory(result.repository, result.path)}>View file history</button>
              </div>
            {/if}
          </div>
        {/each}
        {#each searchErrors as failure (`${failure.repository.id}:search-error`)}
          <p class="sidebar-note search-error" role="alert">{failure.repository.name}: {failure.message}</p>
        {/each}
      </div>
    </div>
  {/if}
  {/if}
  {#if repositoryToRemove}
    <div class="modal-backdrop repository-remove-backdrop" role="presentation" onclick={(event) => { if (event.target === event.currentTarget && !removingRepository) repositoryToRemove = null }}>
      <div class="repository-remove-dialog" role="alertdialog" aria-modal="true" aria-labelledby="remove-repository-title" aria-describedby="remove-repository-description">
        <div class="repository-remove-mark" aria-hidden="true"><TrashIcon size={20} /></div>
        <span class="eyebrow">WORKSPACE</span>
        <h2 id="remove-repository-title">Remove this repository?</h2>
        <p id="remove-repository-description"><strong>{repositoryToRemove.name}</strong> will be removed from Kilt. Your files on disk will not be changed.</p>
        <div class="repository-remove-path" title={repositoryToRemove.path}>{repositoryToRemove.path}</div>
        <footer>
          <button class="remove-cancel" disabled={removingRepository} onclick={() => (repositoryToRemove = null)}>Keep repository</button>
          <button class="remove-confirm" disabled={removingRepository} onclick={() => void confirmRemoveRepository()}>{removingRepository ? 'Removing…' : 'Remove from Kilt'}</button>
        </footer>
      </div>
    </div>
  {/if}
</aside>
