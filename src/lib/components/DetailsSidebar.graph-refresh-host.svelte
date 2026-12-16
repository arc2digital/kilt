<script lang="ts">
  /**
   * Test host: bumps `refreshKey` without remounting DetailsSidebar, so the
   * Graph tab's reaction to an external HEAD/ref move can be asserted.
   */
  import DetailsSidebar from './DetailsSidebar.svelte'
  import type { Repository } from '../types'

  let { repository }: { repository: Repository } = $props()
  let refreshKey = $state(0)
</script>

<button type="button" onclick={() => refreshKey++}>Bump refresh key</button>
<DetailsSidebar {repository} activeTab="Graph" {refreshKey} />
