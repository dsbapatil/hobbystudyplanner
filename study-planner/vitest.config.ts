import { defineConfig } from 'vitest/config'

// Plain node environment: shared/ is pure TypeScript, no Nuxt runtime needed.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/unit/**/*.test.ts']
  }
})
