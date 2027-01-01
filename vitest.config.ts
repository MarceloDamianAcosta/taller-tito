import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/helpers/build.ts'],
    // Cada archivo levanta su propio server con su propia DB: pueden ir en paralelo.
    maxWorkers: 4,
    testTimeout: 15_000,
    hookTimeout: 30_000
  }
})
