<script lang="ts">
  import type { Snippet } from 'svelte'

  /**
   * Shared eyebrow + trailing actions strip for centre-panel sister views
   * (working tree changes and commit history). Keeps their header chrome
   * spacing identical.
   */
  let {
    label,
    actions,
  }: {
    label: string
    actions?: Snippet
  } = $props()
</script>

<div class="center-view-heading">
  <span class="eyebrow">{label}</span>
  {#if actions}
    <div class="center-view-heading-actions">
      {@render actions()}
    </div>
  {/if}
</div>
