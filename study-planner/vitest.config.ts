import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// Plain node environment: shared/ is pure TypeScript, no Nuxt runtime needed.
export default defineConfig({
  resolve: {
    alias: { '#shared': fileURLToPath(new URL('./shared', import.meta.url)) }
  },
  test: {
    environment: 'node',
    include: ['test/unit/**/*.test.ts', 'packages/*/test/**/*.test.ts']
  }
})
