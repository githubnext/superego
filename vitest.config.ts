import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { defineConfig } from 'vitest/config'

// The daemon's modules this needs, loaded by URL rather than imported: what the config imports from the repository is
// its dependencies to Vitest, and a change to any of them runs every test file (`vitest related`, `pnpm check:diff`).
// These four (and what they import) are tested by their own tests like any other module.
const daemon = (name: string) => import(new URL(`./packages/daemon/src/${name}.ts`, import.meta.url).href)
const { profileImport } = await daemon('module-graph') as typeof import('./packages/daemon/src/module-graph.ts')
const { builtins, keyShape } = await daemon('providers') as typeof import('./packages/daemon/src/providers.ts')

// Run through `pnpm test` or `pnpm test:related` (scripts/check.ts), which wait for a check slot this machine shares
// across worktrees, rather than `pnpm vitest` straight.
if (!process.env.SUPEREGO_CHECK_SLOT && !process.env.CI) {
  throw new Error('Run the tests with `pnpm test [paths…]` or `pnpm test:related <files…>`, not vitest directly: they wait for a check slot (scripts/check.ts).')
}

// No test signs in to a provider from this machine's environment (OPENROUTER_API_KEY, AWS_PROFILE): each starts signed
// out of all of them, whatever the machine has (empty reads as unset).
const providerEnv: Record<string, string> = {}
for (const provider of builtins()) for (const name of (await keyShape(provider.auth.apiKey)).env) providerEnv[name] = ''

// Where ssh's master sockets go when a test's data dir is too long for one (see @superegotools/client's ssh.ts): a
// directory of this run's own, not the shared /tmp.
const runtime = mkdtempSync(join(tmpdir(), 'superego-test-run-'))
process.on('exit', () => rmSync(runtime, { recursive: true, force: true }))

// git as the tests' own, not this machine's (~/.gitconfig): an identity, and nothing that makes each repository or
// commit cost more than it says (a commit signed by the machine's gpg-agent, a repository given the template's hook
// samples, maintenance started after a commit). On a busy machine each of those took seconds.
const gitConfig = join(runtime, 'gitconfig')
writeFileSync(gitConfig, [
  '[user]', '\tname = Test', '\temail = test@example.test',
  '[init]', '\tdefaultBranch = main', '\ttemplateDir =',
  '[commit]', '\tgpgSign = false', '[tag]', '\tgpgSign = false',
  '[maintenance]', '\tauto = false', '[gc]', '\tauto = 0', '',
].join('\n'))

// Nor colours the shell that started the run forces on (a terminal or process Superego runs has CLICOLOR_FORCE): with
// it, `ls` colours what a test's shell reads back, a path among it.
delete process.env.CLICOLOR_FORCE

// A run's share of the machine: as many checks as there are slots run at once (scripts/check.ts), so each takes its share
// of the cores, not all of them. Two runs of a core each (Vitest's default) oversubscribe it twice over, and on macOS a
// process then takes seconds to start (endpoint security checking each exec), which no test's wait is sized for.
const slots = Number(process.env.SUPEREGO_CHECK_SLOTS ?? 2)
const maxWorkers = slots > 0 ? Math.max(1, Math.floor(availableParallelism() / slots)) : undefined

const SDK_SHIM = fileURLToPath(new URL('./packages/daemon/src/sdk-shim.ts', import.meta.url))
const sdk = (path: string) => fileURLToPath(new URL(`./packages/sdk/src/${path}`, import.meta.url))

export default defineConfig({
  // Profiles import from 'superego'; under vitest that is the daemon's SDK through a shim (packages/daemon/src/profiles.ts).
  // A profile's UI half ('superego/ui') and its tests ('superego/testing', as Superego's own profiles' are) get the SDK's,
  // with a DOM there as they load, as `superego extension test` gives them (runner/dom-now.ts).
  resolve: {
    alias: [
      { find: /^superego\/ui$/, replacement: sdk('runner/ui-with-dom.ts') },
      { find: /^superego\/testing$/, replacement: sdk('runner/testing-with-dom.ts') },
      { find: /^superego$/, replacement: SDK_SHIM },
    ],
  },
  plugins: [{
    // What the daemon's Node hook does for a profile's modules (profiles.ts): their own imports at their versions now,
    // and nothing else but 'superego' (here the shim) and Node's built-ins.
    name: 'superego-profile-versions',
    enforce: 'pre',
    async resolveId(source, importer) {
      // 'superego' comes aliased already.
      if (!importer?.includes('superego-v=') || source === SDK_SHIM) return null
      const resolved = await this.resolve(source, importer.replace(/[?#].*$/, ''), { skipSelf: true })
      const url = profileImport(source, `file://${importer}`, () => resolved && !resolved.external && resolved.id.startsWith('/') ? pathToFileURL(resolved.id).href : `unresolved:${source}`)
      return url.includes('superego-v=') ? `${fileURLToPath(url.replace(/\?.*$/, ''))}?${url.split('?')[1]}` : resolved
    },
  }],
  test: {
    include: ['packages/*/test/**/*.test.ts', 'extensions/*/test/**/*.test.ts', 'profiles/*/test/**/*.test.ts'], testTimeout: 20_000, ...(maxWorkers ? { maxWorkers } : {}),
    // The author types tests share (packages/cli/test/author-types.ts): a data dir to install them in, once a run.
    // Nor from the login shell's, which a daemon the tests start as the app's would read (login-env.ts).
    env: {
      ...providerEnv, SUPEREGO_LOGIN_ENV: 'off', XDG_RUNTIME_DIR: runtime, SUPEREGO_TEST_AUTHOR_TYPES: join(runtime, 'author'),
      GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1',
    },
  },
})
