<script lang="ts">
  let {
    repositoryName,
    repositoryBranch,
    onsettings,
    onaction,
  }: {
    repositoryName: string
    repositoryBranch: string
    onsettings: () => void
    onaction: (action: 'fetch' | 'pull' | 'push') => void
  } = $props()

  let menuOpen = $state(false)

  function onWindowKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') menuOpen = false
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

<header class="topbar">
  <div class="brand">
    <button
      class="brand-mark"
      type="button"
      aria-describedby="brand-version-tooltip"
    ><img src="/kilt-logo.webp" alt="kilt app logo"/>
      <span class="brand-version-tooltip" id="brand-version-tooltip" role="tooltip">Version {__APP_VERSION__}</span>
    </button>
    <span>Kilt</span>
  </div>
  <div class="topbar-title">{repositoryName} <span class="muted">/ {repositoryBranch}</span></div>
  <div class="topbar-actions">
    <button aria-label="Settings" title="Settings" onclick={onsettings}>⚙</button>
    <!-- <div class="topbar-menu-wrap">
      <button
        aria-label="More actions"
        title="More actions"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onclick={() => (menuOpen = !menuOpen)}
      >•••</button>
      {#if menuOpen}
        <div class="topbar-menu" role="menu" aria-label="Repository actions">
          <button role="menuitem" onclick={() => chooseAction('fetch')}>Fetch</button>
          <button role="menuitem" onclick={() => chooseAction('pull')}>Pull</button>
          <button role="menuitem" onclick={() => chooseAction('push')}>Push</button>
        </div>
      {/if}
    </div> -->
  </div>
</header>
