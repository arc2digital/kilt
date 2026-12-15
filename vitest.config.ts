import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vitest/config'

/** Mirrors the `__APP_VERSION__` define in `vite.config.ts` so components
 *  that read the app version render correctly under test. */
const packageJson = JSON.parse(
  readFileSync(fileURLToPath(new URL('./package.json', import.meta.url)), 'utf8'),
) as { version?: string }

// Frontend test configuration. Component tests render real Svelte 5 runes
// components in jsdom; store/service tests run in node-like jsdom too since
// the stores import runes ($state) that require the Svelte compiler.
export default defineConfig({
  plugins: [svelte()],
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version ?? '0.0.0'),
  },
  resolve: {
    // Svelte 5 ships separate client/server bundles; tests must get the
    // client (browser) build so `mount` and runes work in jsdom.
    conditions: ['browser'],
  },
  test: {
    environment: 'jsdom',
    globals: false,
    setupFiles: ['./src/testing/setup.ts'],
    include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
    // Tauri IPC is unavailable in tests; every test that touches it mocks
    // `src/lib/tauri.ts` explicitly.
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      include: ['src/lib/**'],
      exclude: ['src/testing/**', 'src/**/*.test.ts', 'src/**/*.d.ts'],
    },
  },
})
