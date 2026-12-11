// The `superego` package on npm: what an author outside this repo installs (`npm install superego`) for 'superego',
// 'superego/ui', 'superego/unstable' and 'superego/testing', types and runtime. One package, made from the SDK at a
// release's version (docs/releasing.md, "npm"):
//
//   <out>/superego/package.json   name `superego`, the release's version, `exports` per entry (types and JS), the
//                                 outside packages the JS and the types import as `dependencies`, each at the exact
//                                 version built and tested against; React as a peer
//   <out>/superego/*.d.ts          the author types (types.ts): one file per entry, the rest of ours inlined
//   <out>/superego/dist/*.js       the runtime: each entry bundled with all of ours (@superegotools/*, never published)
//                                  and the outside packages this workspace patches (an install from npm would have
//                                  them unpatched); every other outside package left to `dependencies`
//
//   node packages/sdk/npm.ts build <version> [--out <dir>]          make it, in <dir> (default: packages/sdk/.npm)
//   node packages/sdk/npm.ts test <version> [--out <dir>]           make it, pack it, install the tarball into an empty
//                                                                   project outside the repo, type-check and run a tiny
//                                                                   extension's test there against it
//   node packages/sdk/npm.ts publish <version> [--dry-run] [--out <dir>]   make it, test it, `npm publish` it (with
//                                                                   provenance: on GitHub Actions, by trusted publishing)
import { spawnSync, type SpawnSyncOptions } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { builtinModules, createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { EXTENSION_API } from '@superegotools/protocol'
import { buildTypes } from './types.ts'

const sdk = dirname(fileURLToPath(import.meta.url))
const repo = join(sdk, '..', '..')
const NAME = 'superego'
/** Each entry: its export, its source in src/. */
const ENTRIES = { index: '.', ui: './ui', unstable: './unstable', testing: './testing' } as const
const REPOSITORY = 'githubnext/superego'
/**
 * React is the author's own (one copy, or hooks break): a peer, as the SDK has it. Its types, and Node's, which the
 * declarations reach, are dependencies by range: pinned, they'd be a second copy beside the author's.
 */
const PEERS = new Set(['react', 'react-dom'])

/** The outside packages this workspace patches (pnpm-workspace.yaml's patchedDependencies): bundled, as patched. */
function patched(): Set<string> {
  const yaml = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf8')
  const block = /^patchedDependencies:\n((?:[ \t]+.*\n?)*)/m.exec(yaml)?.[1] ?? ''
  return new Set([...block.matchAll(/^\s+'?((?:@[^/@\s]+\/)?[^@\s':]+)@/gm)].map(([, name]) => name!))
}

/** A bare import's package name ('@scope/name' or 'name'), or nothing for a path or a built-in. */
function packageName(id: string): string | undefined {
  if (id.startsWith('.') || id.startsWith('/') || id.startsWith('#') || id.startsWith('\0') || id.startsWith('node:') || /^[a-z]+:/i.test(id)) return undefined
  const parts = id.split('/')
  const name = id.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!
  return builtinModules.includes(name) ? undefined : name
}

/** The version of package `name` as Node finds it for `importer`: in the nearest node_modules above it that has it. */
function installedVersion(name: string, importer: string): string {
  for (let dir = dirname(importer); dir !== dirname(dir); dir = dirname(dir)) {
    const manifest = join(dir, 'node_modules', name, 'package.json')
    if (existsSync(manifest)) return (JSON.parse(readFileSync(manifest, 'utf8')) as { version: string }).version
  }
  throw new Error(`Can't find ${name}, imported by ${importer}`)
}

/** Record `name` at `version`, failing on a second version of it: one install can only give one. */
function need(into: Map<string, string>, name: string, version: string, why: string) {
  const had = into.get(name)
  if (had && had !== version) throw new Error(`Two versions of ${name} in the package (${had} and ${version}, ${why}): make them one, or bundle it`)
  into.set(name, version)
}

/**
 * @superegotools/ui's named-icon.tsx globs every Phosphor icon, which Vite would make 1,500 chunks of: imports of the
 * package instead (a dependency, its `./dist/csr/*` export), loaded as one is drawn, as in the window.
 */
const PHOSPHOR_GLOB = "import.meta.glob<Record<string, unknown>>('../node_modules/@phosphor-icons/react/dist/csr/*.es.js')"
const phosphorIcons = {
  name: 'superego-npm-phosphor-icons',
  enforce: 'pre' as const,
  transform(code: string, id: string) {
    if (!id.endsWith('/named-icon.tsx')) return undefined
    if (!code.includes(PHOSPHOR_GLOB)) throw new Error(`${id} no longer has the glob npm.ts rewrites (PHOSPHOR_GLOB): update it`)
    const dir = join(dirname(id), '../node_modules/@phosphor-icons/react/dist/csr')
    const loaders = readdirSync(dir).filter((file) => file.endsWith('.es.js'))
      .map((file) => `${JSON.stringify(file)}: () => import(${JSON.stringify(`@phosphor-icons/react/dist/csr/${file.slice(0, -'.es.js'.length)}`)})`)
    return code.replace(PHOSPHOR_GLOB, `({ ${loaders.join(', ')} })`)
  },
}

/** The runtime: each entry bundled into `dir`/dist. Returns the outside packages it imports, by name, at their versions. */
async function buildRuntime(dir: string): Promise<Map<string, string>> {
  const { build } = await import('vite')
  const bundle = patched()
  const outside = new Map<string, string>()
  // pi-durable's image worker, which the daemon runs beside the module that starts it (as the app's build has it).
  const piDurable = createRequire(createRequire(join(repo, 'packages/daemon/package.json')).resolve('@earendil-works/pi-durable'))
  const worker = join(dirname(piDurable.resolve('@earendil-works/pi-durable/images/node')), 'node-worker.js')
  await build({
    configFile: false, root: sdk, logLevel: 'warn', mode: 'production', plugins: [phosphorIcons],
    ssr: { noExternal: true, target: 'node' },
    build: {
      ssr: true, outDir: join(dir, 'dist'), emptyOutDir: true, minify: false, target: 'node22', copyPublicDir: false,
      rolldownOptions: {
        input: { ...Object.fromEntries(Object.keys(ENTRIES).map((entry) => [entry, join(sdk, 'src', `${entry}.ts`)])), 'node-worker': worker },
        external: (id, importer) => {
          if (id.startsWith('node:') || builtinModules.includes(id)) return true
          const name = packageName(id)
          if (!name || name.startsWith('@superegotools/') || bundle.has(name) || !importer) return false
          need(outside, name, installedVersion(name, importer), `imported by ${importer}`)
          return true
        },
        // Base UI's 'use client', meaningless here.
        onLog: (level, log, handle) => { if (log.code !== 'MODULE_LEVEL_DIRECTIVE') handle(level, log) },
        output: { format: 'es', entryFileNames: '[name].js', chunkFileNames: '[name]-[hash].js' },
      },
    },
  })
  return outside
}

/** The outside packages the types in `typesDir` import (beyond Node's), at the versions they were made from. */
function typesNeed(typesDir: string): Map<string, string> {
  const modules = join(typesDir, 'node_modules')
  const need = new Map<string, string>()
  for (const file of readdirSync(join(modules, NAME)).filter((file) => file.endsWith('.d.ts'))) {
    for (const [, id] of readFileSync(join(modules, NAME, file), 'utf8').matchAll(/\bfrom '([^']+)'/g)) {
      const name = packageName(id!)
      if (!name || name === NAME || PEERS.has(name)) continue
      need.set(name, (JSON.parse(readFileSync(join(modules, name, 'package.json'), 'utf8')) as { version: string }).version)
    }
  }
  return need
}

/** Make the package for `version` in `<out>/superego`; returns its folder. */
export async function buildPackage(version: string, out: string): Promise<string> {
  if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) throw new Error(`Not a version: ${version}`)
  const dir = join(out, NAME)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const typesDir = mkdtempSync(join(tmpdir(), 'superego-npm-types-'))
  try {
    await buildTypes(typesDir)
    for (const file of readdirSync(join(typesDir, 'node_modules', NAME))) {
      if (file.endsWith('.d.ts')) copyFileSync(join(typesDir, 'node_modules', NAME, file), join(dir, file))
    }
    const runtime = await buildRuntime(dir)
    const types = typesNeed(typesDir)
    const sdkJson = JSON.parse(readFileSync(join(sdk, 'package.json'), 'utf8')) as { peerDependencies: Record<string, string>; devDependencies: Record<string, string> }
    const root = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as { devDependencies: Record<string, string> }
    const dependencies = new Map<string, string>()
    for (const [name, at] of [...runtime, ...types]) {
      if (PEERS.has(name)) continue
      need(dependencies, name, at, 'between the runtime and the types')
    }
    const json = {
      name: NAME,
      version,
      description: "Superego's SDK, for profiles and extensions: 'superego', 'superego/ui', 'superego/unstable' and 'superego/testing'",
      keywords: ['superego', 'agents', 'extensions'],
      homepage: `https://github.com/${REPOSITORY}#readme`,
      bugs: `https://github.com/${REPOSITORY}/issues`,
      repository: { type: 'git', url: `git+https://github.com/${REPOSITORY}.git`, directory: 'packages/sdk' },
      license: 'MIT',
      type: 'module',
      // Tried on 24 and 26 (the repo's); the daemon it runs needs node:sqlite and module.registerHooks.
      engines: { node: '>=24' },
      exports: {
        ...Object.fromEntries(Object.entries(ENTRIES).map(([entry, at]) => [at, { types: `./${entry}.d.ts`, default: `./dist/${entry}.js` }])),
        './package.json': './package.json',
      },
      files: ['*.d.ts', 'dist', 'README.md', 'LICENSE'],
      sideEffects: true,
      dependencies: {
        ...Object.fromEntries([...dependencies].sort(([a], [b]) => a.localeCompare(b))),
        '@types/node': root.devDependencies['@types/node']!,
        '@types/react': sdkJson.devDependencies['@types/react']!,
        '@types/react-dom': sdkJson.devDependencies['@types/react-dom']!,
      },
      peerDependencies: { react: sdkJson.peerDependencies.react!, 'react-dom': sdkJson.peerDependencies.react! },
      peerDependenciesMeta: { 'react-dom': { optional: true } },
    }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(json, null, 2) + '\n')
    copyFileSync(join(repo, 'LICENSE'), join(dir, 'LICENSE'))
    writeFileSync(join(dir, 'README.md'), readme(version))
    return dir
  } finally {
    rmSync(typesDir, { recursive: true, force: true })
  }
}

const readme = (version: string) => `# superego

The SDK for [Superego](https://github.com/${REPOSITORY})'s profiles and extensions, as of Superego ${version}: its types
and runtime, for an editor, a type check or tests outside the app.

\`\`\`sh
npm install --save-dev superego react @types/react
\`\`\`

- \`superego\`: a profile (\`defineProfile\`) and an extension's daemon half (\`defineDaemonExtension\`)
- \`superego/ui\`: an extension's UI half (\`defineUiExtension\`), its hooks and components
- \`superego/testing\`: a real daemon with a scripted model (\`testDaemon\`), and a test window (\`mountUi\`)
- \`superego/unstable\`: the window's own workings, which change without notice

Inside Superego, a profile's and an extension's \`import … from 'superego'\` is the app's own, whatever is installed:
install the version of the Superego you run (each release publishes its own). \`superego extension test\` type-checks
and runs an extension's tests with the app's copy. The guide is the \`superego\` skill (\`superego skill\`).
`

/**
 * Run `command`, failing loudly. Without the NODE_ENV Vite's build left in this process ('production'), with which npm
 * installs no devDependencies.
 */
function run(command: string, args: string[], options: SpawnSyncOptions = {}) {
  console.log(`$ ${command} ${args.join(' ')}`)
  const { NODE_ENV: _, ...env } = process.env
  const result = spawnSync(command, args, { stdio: 'inherit', env, ...options })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (exit ${result.status})`)
}

/** `pnpm pack` the package in `dir`, into `into`; the tarball's path. */
function pack(dir: string, into: string): string {
  const before = new Set(existsSync(into) ? readdirSync(into) : [])
  run('pnpm', ['pack', '--pack-destination', into], { cwd: dir })
  const made = readdirSync(into).filter((file) => file.endsWith('.tgz') && !before.has(file))
  if (made.length !== 1) throw new Error(`pnpm pack made ${made.length} tarballs in ${into}`)
  return join(into, made[0]!)
}

/** The extension API an author's extension asks for: this one's minor, as `superego extension new` writes it. */
const api = () => `^${EXTENSION_API.split('.').slice(0, 2).join('.')}`

/**
 * A profile with an extension of both halves and their tests, as an author outside the repo writes them (in the shape
 * `superego extension new` makes), against `superego` from npm: the daemon half's test loads the profile in a real
 * daemon, the UI half's draws its pane in a test window.
 */
const authorFiles = (): Record<string, string> => ({
  'tsconfig.json': JSON.stringify({
    compilerOptions: {
      target: 'es2023', module: 'preserve', moduleResolution: 'bundler', jsx: 'react-jsx', lib: ['es2023', 'dom', 'dom.iterable'],
      types: ['node'], strict: true, noUncheckedIndexedAccess: true, allowImportingTsExtensions: true, noEmit: true,
    },
    exclude: ['node_modules'],
  }, null, 2),
  'profile.ts': `import { defineProfile } from 'superego'

export default defineProfile({
  description: 'npm',
  extensions: ['./count/daemon.ts'],
  ui: ['./count/ui.tsx'],
})
`,
  'count/daemon.ts': `import { defineDaemonExtension, defineExtension, defineTool, obj, str } from 'superego'

export default defineDaemonExtension({
  name: 'count', version: '0.1.0', api: '${api()}', title: 'Count',
  setup(superego) {
    superego.agent(defineExtension({
      name: 'count',
      tools: [defineTool({
        name: 'count_words', description: 'Count the words in a text.', parameters: obj({ text: str() }),
        async execute({ text }) {
          const words = text.split(/\\s+/).filter(Boolean).length
          return { output: [{ type: 'text', text: \`\${words} words\` }], details: { words } }
        },
      })],
    }))
  },
})
`,
  'count/ui.tsx': `import { defineUiExtension, ListIcon, PaneHeader, PaneNote, type PaneProps } from 'superego/ui'

function Pane({ thread }: PaneProps) {
  return (
    <div className="count">
      <PaneHeader><PaneNote>{thread.status.state}</PaneNote></PaneHeader>
      <h2>{thread.title}</h2>
    </div>
  )
}

export default defineUiExtension({
  name: 'count', version: '0.1.0', api: '${api()}', title: 'Count',
  setup(superego) {
    superego.pane('count', { title: 'Count', icon: ListIcon, menu: true, component: Pane })
  },
})
`,
  'count/count.test.ts': `import { afterEach, expect, it } from 'vitest'
import { callTool, say, testDaemon, type TestDaemon } from 'superego/testing'

// The profile this extension is in: copied for each test.
const profile = new URL('..', import.meta.url).pathname
let daemon: TestDaemon | undefined
afterEach(async () => { await daemon?.close() })

it('counts the words it is given', async () => {
  daemon = await testDaemon({ profile, model: [callTool('count_words', { text: 'one two three' }), say('Three words.')] })
  const thread = await daemon.thread('How many words?')
  expect(await daemon.toolCalls(thread)).toMatchObject([
    { name: 'count_words', args: { text: 'one two three' }, result: { isError: false, text: '3 words' } },
  ])
}, 60_000)
`,
  'count/pane.test.tsx': `import { afterEach, expect, it } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from 'superego/testing'
import ui from './ui.tsx'

let shown: TestWindow | undefined
afterEach(async () => { await shown?.unmount() })

// Outside \`superego extension test\`, no profile is under test: the thread names the window's.
const profile = { scope: 'user' as const, name: 'npm', dir: '/profiles/npm' }

it('draws the thread it is beside', async () => {
  const thread = testThread({ title: 'Fix the tests', profile })
  shown = await mountUi({ machines: [fakeMachine({ threads: [thread] })], profile: { ref: profile, extensions: [ui] } })
  const pane = await shown.render({ pane: { kind: 'count' }, thread: thread.id })
  expect(pane.text()).toContain('Fix the tests')
}, 60_000)
`,
})

/**
 * The package in `dir`, packed and installed into an empty project outside the repo with only what an author would
 * add (React, its and Node's types, TypeScript, vitest), which type-checks a profile with an extension against it and
 * runs the extension's test with it, on `superego/testing`'s real daemon.
 */
export function testPackage(dir: string) {
  const project = mkdtempSync(join(tmpdir(), 'superego-npm-test-'))
  try {
    const tarball = pack(dir, project)
    const sdkJson = JSON.parse(readFileSync(join(sdk, 'package.json'), 'utf8')) as { dependencies: Record<string, string>; devDependencies: Record<string, string> }
    const root = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as { devDependencies: Record<string, string> }
    writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'superego-npm-test', private: true, type: 'module' }, null, 2) + '\n')
    for (const [file, text] of Object.entries(authorFiles())) {
      mkdirSync(dirname(join(project, file)), { recursive: true })
      writeFileSync(join(project, file), text)
    }
    // npm, not pnpm: the plain install an author makes, nothing of this workspace's settings in it.
    run('npm', [
      'install', '--no-audit', '--no-fund', '--save-dev', tarball, `react@${sdkJson.devDependencies.react}`, `react-dom@${sdkJson.devDependencies['react-dom']}`,
      `typescript@${root.devDependencies.typescript}`, `vitest@${root.devDependencies.vitest}`,
    ], { cwd: project })
    run(join(project, 'node_modules/.bin/tsc'), ['-p', 'tsconfig.json'], { cwd: project })
    // Each entry loads in plain Node.
    run('node', ['--input-type=module', '-e', `for (const entry of ['superego', 'superego/ui', 'superego/unstable', 'superego/testing']) { const m = await import(entry); if (!Object.keys(m).length) throw new Error(entry + ' exports nothing'); console.log(entry, Object.keys(m).length, 'exports') }`], { cwd: project })
    run(join(project, 'node_modules/.bin/vitest'), ['run', '--root', project], { cwd: project })
    console.log(`The package installs, type-checks and runs outside the repo (${project})`)
  } catch (error) {
    console.error(`The test project is kept to look at: ${project}`)
    throw error
  }
  rmSync(project, { recursive: true, force: true })
}

/**
 * `npm publish` the package in `dir`. On GitHub Actions, by trusted publishing (npm trusts release-npm.yml, by its OIDC
 * token) and with provenance; elsewhere (the first publish, by hand) as whoever `npm login` signed in. A version
 * that's on npm already is left alone, said so: a run again after one that published.
 */
export function publishPackage(dir: string, dryRun: boolean) {
  const { name, version } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name: string; version: string }
  const there = spawnSync('npm', ['view', `${name}@${version}`, 'version'], { encoding: 'utf8' })
  if (there.status === 0 && there.stdout.trim() === version) {
    console.log(`${name}@${version} is on npm already: nothing to publish`)
    return
  }
  // A prerelease isn't `latest`: npm refuses one without a tag of its own.
  const tag = version.includes('-') ? ['--tag', 'next'] : []
  const provenance = process.env.GITHUB_ACTIONS === 'true' ? ['--provenance'] : []
  run('npm', ['publish', '--access', 'public', ...tag, ...provenance, ...(dryRun ? ['--dry-run'] : [])], { cwd: dir })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values, positionals } = parseArgs({ options: { out: { type: 'string' }, 'dry-run': { type: 'boolean' } }, allowPositionals: true })
  const [command, given] = positionals
  const version = given?.replace(/^v/, '')
  if (!command || !['build', 'test', 'publish'].includes(command) || !version) {
    console.error('Usage: node packages/sdk/npm.ts build|test|publish <version> [--dry-run] [--out <dir>]')
    process.exit(2)
  }
  const out = resolve(values.out ?? join(sdk, '.npm'))
  const dir = await buildPackage(version, out)
  console.log(`Made ${NAME}@${version} in ${dir}`)
  if (command !== 'build') testPackage(dir)
  if (command === 'publish') publishPackage(dir, values['dry-run'] ?? false)
}
