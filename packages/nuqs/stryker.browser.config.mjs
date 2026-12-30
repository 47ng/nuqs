import shared from './stryker.shared.config.mjs'
import { createMutationProjects } from './scripts/mutation-projects.mjs'

export const browserProjects = [
  {
    mutate: 'src/lib/queues/useSyncExternalStores.ts',
    testFiles: ['src/lib/queues/useSyncExternalStores.browser.test.ts']
  },
  {
    mutate: 'src/useQueryState.ts',
    testFiles: ['src/useQueryState.browser.test.tsx']
  },
  {
    mutate: 'src/useQueryStates.ts',
    testFiles: [
      'src/useQueryStates.browser.test.tsx',
      'src/useQueryStates.mutation.browser.test.tsx',
      'src/useQueryStates.discarded-reconcile.browser.test.tsx',
      'src/useQueryStates.lagging-adapter.browser.test.tsx',
      'src/useQueryStates.uncommitted-route.browser.test.tsx'
    ]
  },
  {
    mutate: 'src/lib/url-encoding.ts',
    testFiles: ['src/lib/url-encoding.browser.test.ts']
  }
]

export const { browserMutate, browserTestFiles, nodeMutate } =
  createMutationProjects(import.meta.dirname, browserProjects)

const config = {
  ...shared,
  mutate: browserMutate,
  testFiles: browserTestFiles,
  // Browser test files run in parallel, so Stryker measures no overhead,
  // and the margin must also cover a worker's cold start (Chromium + Vite).
  timeoutMS: 10_000,
  vitest: {
    configFile: 'vitest.browser.mutation.config.ts',
    related: false
  },
  tempDirName: '../../node_modules/.cache/stryker-tmp/nuqs-browser',
  incrementalFile: 'reports/mutation/cache/browser.json'
}

export default config
