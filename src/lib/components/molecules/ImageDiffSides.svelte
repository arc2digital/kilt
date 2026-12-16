<script lang="ts">
  import type { FileImageSide, FileImageSides } from '../../types'

  let {
    images,
  }: {
    images: FileImageSides
  } = $props()

  const anyTruncated = $derived(images.oldTruncated || images.newTruncated)

  /** Raster-only: never emit SVG data URLs even if a side slips through (#13). */
  function isPreviewable(side: FileImageSide): boolean {
    return !side.mime.toLowerCase().includes('svg')
  }

  function dataUrl(side: FileImageSide): string {
    return `data:${side.mime};base64,${side.base64}`
  }
</script>

<div class="image-diff-sides" aria-label="Image diff">
  {#if anyTruncated}
    <p class="image-diff-truncated" role="status">
      One or both sides exceed the preview size limit and were omitted.
    </p>
  {/if}
  <div class="image-diff-grid">
    <section class="image-diff-pane">
      <h4>Old</h4>
      {#if images.old && isPreviewable(images.old)}
        <img src={dataUrl(images.old)} alt="Previous version" />
      {:else if images.oldTruncated}
        <p class="image-diff-empty">Too large to preview</p>
      {:else if images.old}
        <p class="image-diff-empty">Preview unavailable</p>
      {:else}
        <p class="image-diff-empty">Added</p>
      {/if}
    </section>
    <section class="image-diff-pane">
      <h4>New</h4>
      {#if images.new && isPreviewable(images.new)}
        <img src={dataUrl(images.new)} alt="Current version" />
      {:else if images.newTruncated}
        <p class="image-diff-empty">Too large to preview</p>
      {:else if images.new}
        <p class="image-diff-empty">Preview unavailable</p>
      {:else}
        <p class="image-diff-empty">Deleted</p>
      {/if}
    </section>
  </div>
</div>
