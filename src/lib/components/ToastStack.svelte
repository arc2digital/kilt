<script lang="ts">
  /**
   * App-shell toast stack.
   *
   * Renders `toastStore.toasts` in a live region. Errors are announced
   * assertively because a rejected push needs immediate attention; everything
   * else is polite so it never interrupts what the user is doing.
   */
  import { toastStore, type Toast } from '../stores/toasts.svelte'

  const SEVERITY_MARK: Record<Toast['severity'], string> = {
    info: 'i',
    success: '✓',
    warning: '!',
    error: '✕',
  }

  async function runAction(toast: Toast) {
    toastStore.dismiss(toast.id)
    await toast.action?.run()
  }
</script>

{#if toastStore.toasts.length > 0}
  <div class="kilt-toast-stack" aria-label="Notifications">
    {#each toastStore.toasts as toast (toast.id)}
      <div
        class="kilt-toast kilt-toast-{toast.severity}"
        role={toast.severity === 'error' ? 'alert' : 'status'}
        aria-live={toast.severity === 'error' ? 'assertive' : 'polite'}
      >
        <span class="kilt-toast-mark kilt-toast-mark-{toast.severity}" aria-hidden="true">{SEVERITY_MARK[toast.severity]}</span>
        <div class="kilt-toast-content">
          <p class="kilt-toast-title">{toast.title}</p>
          {#if toast.body}
            <p class="kilt-toast-body">{toast.body}</p>
          {/if}
          {#if toast.shortcut}
            <p class="kilt-toast-shortcut">
              <span class="kilt-toast-shortcut-label">{toast.shortcutLabel ?? 'Force push'}</span>
              <kbd class="kilt-toast-kbd">{toast.shortcut}</kbd>
              <span class="kilt-toast-shortcut-hint">{toast.shortcutHint ?? 'on the Push button'}</span>
            </p>
          {/if}
          {#if toast.action}
            <div class="kilt-toast-actions">
              <button type="button" class="kilt-toast-action" onclick={() => void runAction(toast)}>{toast.action.label}</button>
            </div>
          {/if}
        </div>
        <button
          type="button"
          class="kilt-toast-close"
          aria-label="Dismiss notification"
          onclick={() => toastStore.dismiss(toast.id)}
        >×</button>
      </div>
    {/each}
  </div>
{/if}
