// `pnpm test:perf`: the performance tests (*.perf.ts beside the tests), which `pnpm test` leaves out. Each sees work at
// the scale it's for done in a moment: on a busy machine, minutes of it, not a share of every run of the suite.
import { defineConfig } from 'vitest/config'
import base from './vitest.config.ts'

export default defineConfig({
  ...base,
  test: { ...base.test, include: ['packages/*/test/**/*.perf.ts', 'extensions/*/test/**/*.perf.ts', 'profiles/*/test/**/*.perf.ts'] },
})
