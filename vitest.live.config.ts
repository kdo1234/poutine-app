import { defineConfig } from 'vitest/config'

// Live gates against real services in throwaway local containers (opt-in; never `npm test`):
// `*.live.test.ts` files, run by their scripts — `npm run tracker:gitlab:live`
// (scripts/gitlab-live-test.mjs) starts GitLab and hands the URL and tokens over in the env.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.live.test.ts'],
    globals: true,
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
})
