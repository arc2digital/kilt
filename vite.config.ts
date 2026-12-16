import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vite'

/**
 * The app version is owned by `package.json` so the renderer and release
 * tooling have one source of truth. `scripts/release.ts` mirrors it into
 * Tauri's bundle metadata and Cargo manifest.
 */
const packageJson = JSON.parse(
  readFileSync(fileURLToPath(new URL('./package.json', import.meta.url)), 'utf8'),
) as { version?: string }

// https://vite.dev/config/
export default defineConfig({
  plugins: [svelte()],
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version ?? '0.0.0'),
  },
  server: {
    port: 5193,
    strictPort: true,
  },
})
