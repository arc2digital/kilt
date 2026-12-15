<script lang="ts">
  import { tick, untrack } from 'svelte'
  import { consoleStore, type ConsoleEntry } from '../stores/console.svelte'
  import { displayArgs } from '../services/git'
  import Chevron from './Chevron.svelte'

  let {
    open,
    onclear,
    ontoggle,
  }: {
    open: boolean
    onclear: () => void
    ontoggle: () => void
  } = $props()

  let expandedIds = $state<Set<string>>(new Set())
  let outputEl: HTMLDivElement | undefined = $state()

  const entries = $derived(consoleStore.entries)
  const countLabel = $derived(
    `${consoleStore.count} command${consoleStore.count === 1 ? '' : 's'}`,
  )

  $effect(() => {
    const latestEntry = entries.at(-1)
    if (!open) return
    if (latestEntry?.state === 'failed') {
      untrack(() => {
        if (!expandedIds.has(latestEntry.record.id)) {
          expandedIds = new Set([...expandedIds, latestEntry.record.id])
        }
      })
    }
    void tick().then(() => {
      if (outputEl) outputEl.scrollTop = outputEl.scrollHeight
    })
  })

  function toggleExpanded(id: string) {
    const next = new Set(expandedIds)
    if (next.has(id)) {
      next.delete(id)
    } else {
      next.add(id)
    }
    expandedIds = next
  }

  function fullCommand(entry: ConsoleEntry): string {
    return `${entry.record.executable} ${displayArgs(entry.record.args)}`
  }

  function stateLabel(entry: ConsoleEntry): string {
    switch (entry.state) {
      case 'succeeded':
        return '✓'
      case 'failed':
        return '✗'
      case 'cancelled':
        return '⊘'
    }
  }

  function formatTime(iso: string): string {
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return ''
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  }

  function formatDuration(ms: number | null): string {
    if (ms == null) return '…'
    return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`
  }

  async function copyEntry(entry: ConsoleEntry) {
    const parts = [
      `$ ${fullCommand(entry)}`,
      `repository: ${entry.record.repositoryPath}`,
      `started: ${formatTime(entry.record.startedAt)}  duration: ${formatDuration(entry.record.durationMs)}`,
      `exit code: ${entry.exitCode ?? '—'}  state: ${entry.state}`,
      entry.stdout ? `\nstdout:\n${entry.stdout}` : '',
      entry.stderr ? `\nstderr:\n${entry.stderr}` : '',
      entry.error
        ? `\nerror: ${entry.error.message}${entry.error.detail ? `\n${entry.error.detail}` : ''}`
        : '',
    ].filter(Boolean)
    try {
      await navigator.clipboard.writeText(parts.join('\n'))
    } catch {
      // Clipboard may be unavailable; non-fatal.
    }
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault()
      ontoggle()
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

<section class:closed={!open} class="console-panel" aria-label="Command console">
  <div class="console-header">
    <button class="console-toggle" onclick={ontoggle} aria-label={open ? 'Collapse console' : 'Expand console'} aria-expanded={open} aria-keyshortcuts="Alt+Backquote" title="Toggle console (Option/Alt + `)">
      <Chevron class="console-chevron" collapsed={!open} size={18} />
    </button>
    <div class="console-title">
      <span class="console-led" aria-hidden="true"></span>
      <span class="eyebrow">CONSOLE</span>
    </div>
    <span class="console-count">{countLabel}</span>
    <button class="clear-button" onclick={onclear}>Clear</button>
  </div>
  {#if open}
    <div class="console-output" bind:this={outputEl}>
      {#if entries.length === 0}
        <div class="console-empty">No commands yet — run a Git operation to see it here.</div>
      {:else}
        {#each entries as entry (entry.record.id)}
          <div class="console-record {entry.state}">
            <div class="console-command">
              <span class="record-state" title={entry.state}>{stateLabel(entry)}</span>
              <button
                class="record-expand"
                onclick={() => toggleExpanded(entry.record.id)}
                aria-expanded={expandedIds.has(entry.record.id)}
                title={expandedIds.has(entry.record.id) ? 'Collapse details' : 'Expand details'}
              >
                <code>{fullCommand(entry)}</code>
              </button>
              <span class="record-duration">{formatDuration(entry.record.durationMs)}</span>
              <button class="record-copy" onclick={() => void copyEntry(entry)} title="Copy command and output">⧉</button>
            </div>
            {#if expandedIds.has(entry.record.id)}
              <dl class="record-details">
                <div><dt>Executable</dt><dd><code>{entry.record.executable}</code></dd></div>
                <div><dt>Repository</dt><dd><code>{entry.record.repositoryPath}</code></dd></div>
                <div><dt>Started</dt><dd>{formatTime(entry.record.startedAt)}</dd></div>
                <div><dt>Duration</dt><dd>{formatDuration(entry.record.durationMs)}</dd></div>
                <div><dt>Exit code</dt><dd>{entry.exitCode ?? '—'}</dd></div>
                <div><dt>State</dt><dd>{entry.state}</dd></div>
              </dl>
              {#if entry.stdout}
                <pre class="record-stream stdout">{entry.stdout}</pre>
              {/if}
              {#if entry.stderr}
                <pre class="record-stream stderr">{entry.stderr}</pre>
              {/if}
              {#if entry.error}
                <pre class="record-stream error">{entry.error.message}{entry.error.detail ? `\n${entry.error.detail}` : ''}</pre>
              {/if}
            {/if}
          </div>
        {/each}
      {/if}
    </div>
  {/if}
</section>
