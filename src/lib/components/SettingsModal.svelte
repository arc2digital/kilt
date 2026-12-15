<script lang="ts">
  import type { DiffContextLines, DiffStyle } from '../services/preferences'

  let {
    value,
    contextLines,
    autoHideConsole,
    onsave,
    onresetdisplay,
    onclose,
  }: {
    value: DiffStyle
    contextLines: DiffContextLines
    autoHideConsole: boolean
    onsave: (value: DiffStyle, contextLines: DiffContextLines, autoHideConsole: boolean) => void
    onresetdisplay: () => void
    onclose: () => void
  } = $props()

  let selected = $state<DiffStyle>('visual')
  let selectedContextLines = $state<DiffContextLines>(5)
  let selectedAutoHideConsole = $state(false)
  let activeTab = $state<'display' | 'diff'>('diff')

  $effect(() => {
    selected = value
    selectedContextLines = contextLines
    selectedAutoHideConsole = autoHideConsole
  })

  function onKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') onclose()
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div class="modal-backdrop" role="presentation" onclick={(event) => {
  if (event.target === event.currentTarget) onclose()
}}>
  <div class="settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title" tabindex="-1">
    <header class="settings-modal-header">
      <div>
        <span class="eyebrow">PREFERENCES</span>
        <h2 id="settings-title">Settings</h2>
      </div>
      <button class="settings-close" aria-label="Close settings" onclick={onclose}>×</button>
    </header>

    <div class="settings-body">
      <div class="settings-tabs" role="tablist" aria-label="Settings categories">
        <button
          id="settings-tab-display"
          role="tab"
          aria-selected={activeTab === 'display'}
          aria-controls="settings-panel-display"
          tabindex={activeTab === 'display' ? 0 : -1}
          class:active={activeTab === 'display'}
          onclick={() => (activeTab = 'display')}
        >Display</button>
        <button
          id="settings-tab-diff"
          role="tab"
          aria-selected={activeTab === 'diff'}
          aria-controls="settings-panel-diff"
          tabindex={activeTab === 'diff' ? 0 : -1}
          class:active={activeTab === 'diff'}
          onclick={() => (activeTab = 'diff')}
        >Diff settings</button>
      </div>

      {#if activeTab === 'diff'}
        <div id="settings-panel-diff" role="tabpanel" aria-labelledby="settings-tab-diff">
          <label class="settings-field" for="diff-style">
            <span>
              <strong>Diff style</strong>
              <small>Choose how commit file changes are displayed.</small>
            </span>
            <select id="diff-style" bind:value={selected}>
              <option value="git-cli">Git CLI</option>
              <option value="visual">Visual diff</option>
            </select>
          </label>
          {#if selected === 'visual'}
            <label class="settings-field" for="diff-context-lines">
              <span>
                <strong>Show number of lines above and below</strong>
                <small>Context lines around each change in visual diffs.</small>
              </span>
              <select id="diff-context-lines" bind:value={selectedContextLines}>
                <option value={5}>5</option>
                <option value={10}>10</option>
              </select>
            </label>
          {/if}
        </div>
      {:else if activeTab === 'display'}
        <div id="settings-panel-display" role="tabpanel" aria-labelledby="settings-tab-display">
          <label class="settings-field" for="auto-hide-console">
            <span>
              <strong>Auto-hide console panel</strong>
              <small>Use Option/Alt + ` to hide or show the console. Showing it opens the panel.</small>
            </span>
            <input id="auto-hide-console" type="checkbox" bind:checked={selectedAutoHideConsole} />
          </label>
          <div class="settings-field">
            <span>
              <strong>Display layout</strong>
              <small>Restore the default scale, panels, sidebar widths, and console height.</small>
            </span>
            <button class="settings-reset" onclick={onresetdisplay}>Reset display</button>
          </div>
        </div>
      {/if}
    </div>

    <footer class="settings-modal-footer">
      <button class="settings-cancel" onclick={onclose}>Cancel</button>
      <button class="settings-save" onclick={() => onsave(selected, selectedContextLines, selectedAutoHideConsole)}>Save</button>
    </footer>
  </div>
</div>
