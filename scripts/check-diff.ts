#!/usr/bin/env node
// `pnpm check:diff [--plan] [--base <ref>]`: the checks a change needs, run once before reporting. The change is what
// differs from where this branch left main (`git merge-base main HEAD`), committed or not, new files too. Prints what it
// chose and why, then runs each through its own script (and so scripts/check.ts: a slot, a pass remembered), every one
// of them even after one fails, and ends with a line for each: `check:diff: pass <command>` or `check:diff: FAIL
// <command> (exit N)`. `--plan` prints the choice and runs nothing.
//
// Leaf projects check their own types. Shared code checks the workspace. Follow two imports to tests, sampling
// broad fan-out (the window and daemon harnesses reach nearly everything). Smoke exercises the affected areas,
// not the whole app. Full coverage belongs to the release gate.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { AREAS, resolveAreas } from '../app/test/smoke/areas.mjs'

const root = join(import.meta.dirname, '..')
const say = (line: string) => console.log(`check:diff: ${line}`)

let argv = process.argv.slice(2)
const plan = argv.includes('--plan')
argv = argv.filter((arg) => arg !== '--plan')
let base = 'main'
if (argv[0] === '--base') [base, ...argv] = [argv[1]!, ...argv.slice(2)]
if (argv.length) {
  console.error('usage: pnpm check:diff [--plan] [--base <ref>]')
  process.exit(2)
}

// ---- What changed ----

const from = git('merge-base', base, 'HEAD').trim()
const changed = [...new Set([
  ...git('diff', '--name-only', '--no-renames', from).split('\n'),
  ...git('ls-files', '--others', '--exclude-standard').split('\n'),
].filter(Boolean))].sort()

// ---- What each kind of check needs ----

/** Changes what every test file runs on. */
const SHARED_RUNNER = [/^vitest\.config\.ts$/, /^package\.json$/, /^pnpm-lock\.yaml$/, /^pnpm-workspace\.yaml$/, /^patches\//]
/** What tsc -b reads besides the TypeScript (its config, the packages' types). */
const TYPED = [/\.(ts|tsx|mts|cts)$/, /(^|\/)tsconfig[^/]*\.json$/, /(^|\/)package\.json$/, /^pnpm-lock\.yaml$/]
const TEST_FILE = /^(packages|extensions|profiles)\/[^/]+\/test\/.+\.test\.ts$/
/** What the tests import (CSS they do too, but Vitest doesn't process it: a change to it is the tests' that name it). */
const MODULE = /\.(ts|tsx|mts|mjs|js|jsx)$/
/** How many imports away a test may be from a changed module (1: it imports it). */
const DEPTH = 2

const why = { typecheck: [] as string[], tests: new Map<string, string>(), smoke: new Map<string, string[]>() }
const untested: string[] = []
const deferred: string[] = []
let graph: ReturnType<typeof loadGraph> | undefined
const boundaryTests = ['packages/protocol/test/rpc.test.ts', 'packages/daemon/test/connection.test.ts', 'packages/app/test/app-window.test.ts']
function add(test: string, reason: string) {
  if (!why.tests.has(test) && existsSync(join(root, test))) why.tests.set(test, reason)
}

for (const path of changed) {
  if (TYPED.some((re) => re.test(path))) why.typecheck.push(path)
  if (SHARED_RUNNER.some((re) => re.test(path))) {
    for (const test of boundaryTests) add(test, `shared test inputs: ${path}`)
  } else if (/^scripts\/check(-diff)?\.ts$/.test(path)) add('packages/cli/test/check.test.ts', path)
  else if (/^app\/scripts\/release(-checks)?\.ts$/.test(path)) add('packages/app/test/release.test.ts', path)
  else if (path === 'CHANGELOG.md') add('packages/cli/test/repo-lint.test.ts', path)
  else testsFor(path)
  for (const area of smokeAreas(path)) why.smoke.set(area, [...why.smoke.get(area) ?? [], path])
}

/** The tests a change to `path` needs, with why: itself, its importers' up to DEPTH, or those that name it. */
function testsFor(path: string) {
  if (TEST_FILE.test(path)) return add(path, 'changed')
  if (!/^(packages|extensions|profiles)\//.test(path)) return
  graph ??= loadGraph()
  const matches = new Map<string, string>()
  if (graph.importers.has(path) || MODULE.test(path)) {
    // Breadth first, so each test's reason is its shortest way to the change.
    const via = new Set([path])
    let ring = [path]
    for (let depth = 1; depth <= DEPTH && ring.length; depth++) {
      const next: string[] = []
      for (const file of ring) for (const importer of graph.importers.get(file) ?? []) {
        if (via.has(importer)) continue
        via.add(importer)
        next.push(importer)
        if (TEST_FILE.test(importer)) {
          matches.set(importer, file === path ? `imports ${path}` : `imports ${file}, which imports ${path}`)
        }
      }
      ring = next
    }
  } else {
    const name = basename(path)
    for (const test of graph.tests) if (graph.source(test).includes(name)) matches.set(test, `names ${name}`)
  }
  if (!matches.size && path === 'packages/app/src/main/index.ts') return add('packages/app/test/app-window.test.ts', 'app entry point')
  if (!matches.size) untested.push(path)
  const limit = 24
  if (matches.size <= limit) {
    for (const [test, reason] of matches) add(test, reason)
    return
  }
  // Prefer the module's own tests, then direct consumers, before tests reached through a shared harness.
  const owner = path.split('/').slice(0, 2).join('/') + '/'
  const stem = basename(path).split('.')[0]!
  const direct = graph.importers.get(path)
  const rank = (test: string) => (basename(test) === `${stem}.test.ts` ? 0 : 4)
    + (test.startsWith(owner) ? 0 : 2) + (direct?.has(test) ? 0 : 1)
  deferred.push(`${path}: sampling ${limit} of ${matches.size} related tests`)
  for (const test of boundaryTests) add(test, `shared module: ${path}`)
  for (const test of [...matches.keys()].sort((a, b) => rank(a) - rank(b)).slice(0, limit)) add(test, matches.get(test)!)
}

/** The smoke areas a change to `path` needs (none: not the app's). */
function smokeAreas(path: string): string[] {
  const shared = ['threads', 'panes', 'generation']
  if (path === 'pnpm-lock.yaml') return [...shared, 'author', 'oauth']
  if (!/^(app|packages\/app|packages\/protocol)\//.test(path) || /\.md$/.test(path) || /^packages\/[^/]+\/test\//.test(path)) return []
  // The app's own scripts besides its build, and app/test's other than the smoke's (look, showcase, profile): not smoke's.
  if (path === 'packages/app/src/release.ts' || /^app\/scripts\/(?!build\.ts$)/.test(path)) return []
  const test = /^app\/test\/(.+)$/.exec(path)?.[1]
  if (test !== undefined) {
    const area = /^smoke\/([^/]+)\.mjs$/.exec(test)?.[1]
    if (area && AREAS.some(({ name }) => name === area)) return [area]
    const beside: Record<string, string> = { 'author-test.sh': 'author', 'oauth.sh': 'oauth', 'old-generation.mjs': 'generation' }
    if (beside[test]) return [beside[test]]
    return /^(smoke\.sh|smoke\.mjs|harness\.mjs|run-app\.sh|smoke\/.*)$/.test(test) ? shared : []
  }
  const owned = AREAS.filter((area) => area.paths?.some((prefix) => path.startsWith(prefix))).map((area) => area.name)
  if (owned.length) return owned
  return path.startsWith('packages/app/src/renderer/') ? ['threads'] : shared
}

// ---- The plan ----

type Step = { command: string[]; why: string }
const steps: Step[] = []
// Don't narrow shared libraries or project configuration: consumers may no longer compile.
function project(path: string) {
  if (!MODULE.test(path)) return ''
  const dir = /^(packages\/app|packages\/[^/]+(?=\/test\/)|extensions\/[^/]+|profiles|scripts|app|site|evals)\//.exec(path)?.[1]
  return dir && existsSync(join(root, dir, 'tsconfig.json')) ? dir : ''
}
// Extensions share consumers across their sources. For the app and profiles follow only the affected exports.
function consumerKey(path: string) {
  if (/^extensions\/[^/]+\/src\//.test(path)) return project(path)
  if (path.startsWith('packages/app/src/') || (path.startsWith('profiles/') && !path.includes('/test/'))) return path
}
const targets = new Set<string>()
const affected = new Set(why.typecheck)
for (const path of affected) {
  targets.add(project(path))
  if (path.startsWith('packages/app/src/')) targets.add('app')
  if (path === 'app/scripts/release-checks.ts') targets.add('packages/app')
  const key = consumerKey(path)
  if (!key) continue
  if (!existsSync(join(root, path))) targets.add('') // A deleted module no longer resolves in the graph.
  for (const consumer of graph?.consumers.get(key) ?? []) affected.add(consumer)
}
const projects = targets.has('') ? [] : [...targets].sort()
if (why.typecheck.length) steps.push({ command: ['pnpm', 'typecheck', ...projects], why: `TypeScript changed: ${list(why.typecheck)}` })
if (why.tests.size) steps.push({ command: ['pnpm', 'test', ...[...why.tests.keys()].sort()], why: [...why.tests].sort().map(([test, reason]) => `\n    ${test}: ${reason}`).join('') })
if (why.smoke.size) {
  if (resolveAreas([...why.smoke.keys()]).length === AREAS.length) {
    deferred.push('all smoke areas selected; leaving author and oauth to release')
    why.smoke.delete('author')
    why.smoke.delete('oauth')
  }
  const areas = AREAS.map((area) => area.name).filter((name) => why.smoke.has(name))
  steps.push({
    command: ['pnpm', 'smoke', ...areas],
    why: `including prerequisites: ${resolveAreas(areas).join(', ')}` + areas.map((area) => `\n    ${area}: ${list(why.smoke.get(area)!)}`).join(''),
  })
}

say(`${changed.length} file${changed.length === 1 ? '' : 's'} changed since ${base} (${from.slice(0, 8)})${changed.length ? `: ${list(changed)}` : ''}`)
if (untested.length) say(`no test imports or names ${list(untested)} (within ${DEPTH} imports)`)
if (!steps.length) {
  say('nothing to check')
  process.exit(0)
}
for (const step of steps) say(`will run ${step.command.join(' ')}: ${step.why}`)
for (const note of deferred) say(note)
say('focused checks only; remaining workspace types, tests and smoke deferred to release')
if (plan) process.exit(0)

// ---- Running it ----

async function run(step: Step) {
  const line = step.command.join(' ')
  say(`$ ${line}`)
  const started = Date.now()
  const { status, error } = await new Promise<{ status: number; error?: Error }>((resolve) => {
    const child = spawn(step.command[0]!, step.command.slice(1), { cwd: root, stdio: 'inherit' })
    child.on('error', (error) => resolve({ status: 1, error }))
    child.on('exit', (code) => resolve({ status: code ?? 128 }))
  })
  const result = status === 0 ? `pass ${line}` : `FAIL ${line} (exit ${status}${error ? `: ${error.message}` : ''})`
  say(`${result} (${Math.round((Date.now() - started) / 1000)}s)`)
  return result
}
// Only overlap leaf tsc and Vitest, each still taking a machine slot. Smoke builds and starts its own daemons.
const results: string[] = []
if (projects.length && !process.env.SUPEREGO_CHECK_SLOT && steps[1]?.command[1] === 'test') {
  results.push(...await Promise.all(steps.splice(0, 2).map(run)))
}
for (const step of steps) results.push(await run(step))
for (const result of results) say(result)
const failed = results.filter((result) => result.startsWith('FAIL')).length
say(failed ? `${failed} of ${results.length} failed` : 'all passed')
process.exit(failed ? 1 : 0)

// ---- The import graph ----

/** Who imports each module, and who consumes its types and re-exports. */
function loadGraph() {
  const paths = git('ls-files', '--cached', '--others', '--exclude-standard', '--', 'packages', 'extensions', 'profiles', 'evals', 'app')
    .split('\n').filter((file) => file && !file.includes('node_modules/') && existsSync(join(root, file)))
  const files = paths.filter((file) => MODULE.test(file))
  const sources = new Map<string, string>()
  const source = (file: string) => {
    let text = sources.get(file)
    if (text === undefined) sources.set(file, text = readFileSync(join(root, file), 'utf8'))
    return text
  }
  // The workspace's packages by name, for their exports; 'superego' as vitest.config.ts aliases it.
  const packages = new Map<string, { dir: string; exports: Record<string, string> }>()
  for (const file of git('ls-files', '--', 'packages/*/package.json', 'extensions/*/package.json', 'profiles/package.json').split('\n').filter(Boolean)) {
    const json = JSON.parse(readFileSync(join(root, file), 'utf8')) as { name?: string; exports?: string | Record<string, string> }
    if (json.name) packages.set(json.name, { dir: dirname(file), exports: typeof json.exports === 'string' ? { '.': json.exports } : json.exports ?? {} })
  }
  const aliases: Record<string, string> = {
    superego: 'packages/daemon/src/sdk-shim.ts', 'superego/ui': 'packages/sdk/src/runner/ui-with-dom.ts', 'superego/testing': 'packages/sdk/src/runner/testing-with-dom.ts',
  }
  const modules = new Set(paths)
  const asFile = (path: string) => {
    for (const candidate of [path, path.replace(/\.js$/, '.ts'), path.replace(/\.js$/, '.tsx'), `${path}.ts`, `${path}.tsx`, `${path}/index.ts`, `${path}/index.tsx`]) {
      if (modules.has(candidate)) return candidate
    }
  }
  const resolve = (specifier: string, importer: string) => {
    if (aliases[specifier]) return aliases[specifier]
    if (specifier.startsWith('.')) return asFile(relative(root, join(root, dirname(importer), specifier)))
    const bare = /^(@[^/]+\/[^/]+|[^@/][^/]*)(\/.*)?$/.exec(specifier)
    const found = bare && packages.get(bare[1]!)
    const target = found && found.exports[`.${bare[2] ?? ''}`]
    return target ? asFile(join(found.dir, target)) : undefined
  }
  // Static imports and re-exports, side-effect imports and import(). Type-only imports matter only to consumers.
  const IMPORT = /(?:^|[;\n}])\s*(import|export)\s+(type\s+)?(?:[^'";]*?\sfrom\s*)?['"]([^'"\n]+)['"]|\bimport\(\s*['"]([^'"\n]+)['"]\s*\)/g
  const consumers = new Map<string, Set<string>>()
  const importers = new Map<string, Set<string>>()
  for (const file of files) {
    for (const [, kind, typeOnly, specifier, dynamic] of source(file).matchAll(IMPORT)) {
      const target = resolve(specifier ?? dynamic!, file)
      if (!target) continue
      // Follow re-exports within a project, and all imports across projects (including type-only imports).
      const key = consumerKey(target)
      if (key && (kind === 'export' || project(target) !== project(file))) {
        if (!consumers.has(key)) consumers.set(key, new Set())
        consumers.get(key)!.add(file)
      }
      if (typeOnly) continue
      if (!importers.has(target)) importers.set(target, new Set())
      importers.get(target)!.add(file)
    }
  }
  return { importers, consumers, tests: files.filter((file) => TEST_FILE.test(file)), source }
}

function list(paths: string[]) {
  return paths.length > 6 ? `${paths.slice(0, 6).join(', ')} and ${paths.length - 6} more` : paths.join(', ')
}

function git(...args: string[]): string {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (result.status !== 0) {
    console.error(`check:diff: git ${args.join(' ')} failed: ${result.stderr.trim()}`)
    process.exit(2)
  }
  return result.stdout
}
