import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// Live tests call the real Gemini API. Run with `npm run test:live` (loads .env).
export default defineConfig({
  resolve: { alias: { '#shared': fileURLToPath(new URL('./shared', import.meta.url)) } },
  test: {
    environment: 'node',
    include: ['test/live/**/*.live.test.ts'],
    testTimeout: 180_000,
    fileParallelism: false,
    sequence: { concurrent: false },
    retry: 1
  }
})
