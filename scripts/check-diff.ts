#!/usr/bin/env node
// `pnpm check:diff [--plan] [--base <ref>]`: the checks a change needs, run once before reporting. The change is what
// differs from where this branch left main (`git merge-base main HEAD`), committed or not, new files too. Prints what it
// chose and why, then runs each through its own script (and so scripts/check.ts: a slot, a pass remembered), every one
// of them even after one fails, and ends with a line for each: `check:diff: pass <command>` or `check:diff: FAIL
// <command> (exit N)`. `--plan` prints the choice and runs nothing.
//
// - typecheck (`pnpm typecheck`), when TypeScript or what it's configured by changed;
// - tests (`pnpm test <files>`): the test files changed, and those that import a changed module or a module that does
//   (two imports away, type-only imports not counted). Not every test that reaches it through more: the window's and the
//   daemon's tests reach nearly every module of theirs through their harnesses, so that's most of the suite, and the
//   full run before a push (the lead's) is where those are caught. A file no module imports (a fixture, the changelog):
//   the tests that name it. What every test runs on (the lockfile, vitest.config.ts): all of them;
// - smoke (`pnpm smoke <area…>`), for the app (app/, packages/app, packages/protocol) and only the areas a change is in:
//   app/test/smoke/areas.mjs says which sources are an area's alone; the renderer's others, the first thread's (the
//   window drawn and used, end to end); anything else in the app, all of them.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { AREAS } from '../app/test/smoke/areas.mjs'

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
const ALL_TESTS = [/^vitest\.config\.ts$/, /^package\.json$/, /^pnpm-lock\.yaml$/, /^pnpm-workspace\.yaml$/, /^patches\//]
/** What tsc -b reads besides the TypeScript (its config, the packages' types). */
const TYPED = [/\.(ts|tsx|mts|cts)$/, /(^|\/)tsconfig[^/]*\.json$/, /(^|\/)package\.json$/, /^pnpm-lock\.yaml$/]
const TEST_FILE = /^(packages|extensions|profiles)\/[^/]+\/test\/.+\.test\.ts$/
/** What the tests import (CSS they do too, but Vitest doesn't process it: a change to it is the tests' that name it). */
const MODULE = /\.(ts|tsx|mts|mjs|js|jsx)$/
/** How many imports away a test may be from a changed module (1: it imports it). */
const DEPTH = 2

const why = { typecheck: [] as string[], tests: new Map<string, string>(), allTests: '', smoke: new Map<string, string[]>() }
const untested: string[] = []
const graph = loadGraph()

for (const path of changed) {
  if (TYPED.some((re) => re.test(path))) why.typecheck.push(path)
  if (ALL_TESTS.some((re) => re.test(path))) why.allTests ||= `${path} changed, which every test runs on`
  else testsFor(path)
  for (const area of smokeAreas(path)) why.smoke.set(area, [...why.smoke.get(area) ?? [], path])
}

/** The tests a change to `path` needs, with why: itself, its importers' up to DEPTH, or those that name it. */
function testsFor(path: string) {
  const add = (test: string, reason: string) => { if (!why.tests.has(test)) why.tests.set(test, reason) }
  if (TEST_FILE.test(path)) return existsSync(join(root, path)) ? add(path, 'changed') : undefined
  if (!/^(packages|extensions|profiles)\//.test(path)) return
  let found = false
  if (graph.importers.has(path) || MODULE.test(path)) {
    // Breadth first, so each test's reason is its shortest way to the change.
    const via = new Map<string, string>([[path, '']])
    let ring = [path]
    for (let depth = 1; depth <= DEPTH && ring.length; depth++) {
      const next: string[] = []
      for (const file of ring) for (const importer of graph.importers.get(file) ?? []) {
        if (via.has(importer)) continue
        via.set(importer, file)
        next.push(importer)
        if (TEST_FILE.test(importer)) {
          found = true
          add(importer, file === path ? `imports ${path}` : `imports ${file}, which imports ${path}`)
        }
      }
      ring = next
    }
  } else {
    const name = basename(path)
    for (const test of graph.tests) if (graph.source(test).includes(name)) { found = true; add(test, `names ${name}`) }
  }
  if (!found) untested.push(path)
}

/** The smoke areas a change to `path` needs (none: not the app's). */
function smokeAreas(path: string): string[] {
  const all = AREAS.map((area) => area.name)
  if (/^pnpm-lock\.yaml$/.test(path)) return all
  if (!/^(app|packages\/app|packages\/protocol)\//.test(path) || /\.md$/.test(path) || /^packages\/[^/]+\/test\//.test(path)) return []
  // The app's own scripts besides its build, and app/test's other than the smoke's (look, showcase, profile): not smoke's.
  if (/^app\/scripts\/(?!build\.ts$)/.test(path)) return []
  const test = /^app\/test\/(.+)$/.exec(path)?.[1]
  if (test !== undefined) {
    const area = /^smoke\/([^/]+)\.mjs$/.exec(test)?.[1]
    if (area && all.includes(area)) return [area]
    const beside: Record<string, string> = { 'author-test.sh': 'author', 'oauth.sh': 'oauth', 'old-generation.mjs': 'generation' }
    if (beside[test]) return [beside[test]]
    return /^(smoke\.sh|smoke\.mjs|harness\.mjs|run-app\.sh|smoke\/.*)$/.test(test) ? all : []
  }
  const owned = AREAS.filter((area) => area.paths?.some((prefix) => path.startsWith(prefix))).map((area) => area.name)
  if (owned.length) return owned
  return path.startsWith('packages/app/src/renderer/') ? ['threads'] : all
}

// ---- The plan ----

type Step = { command: string[]; why: string }
const steps: Step[] = []
if (why.typecheck.length) steps.push({ command: ['pnpm', 'typecheck'], why: `TypeScript changed: ${list(why.typecheck)}` })
if (why.allTests) steps.push({ command: ['pnpm', 'test'], why: why.allTests })
else if (why.tests.size) steps.push({ command: ['pnpm', 'test', ...[...why.tests.keys()].sort()], why: [...why.tests].sort().map(([test, reason]) => `\n    ${test}: ${reason}`).join('') })
if (why.smoke.size) {
  const areas = AREAS.map((area) => area.name).filter((name) => why.smoke.has(name))
  const whole = areas.length === AREAS.length
  steps.push({
    command: ['pnpm', 'smoke', ...whole ? [] : areas],
    why: whole ? `the app changed: ${list([...new Set([...why.smoke.values()].flat())])}` : areas.map((area) => `\n    ${area}: ${list(why.smoke.get(area)!)}`).join(''),
  })
}

say(`${changed.length} file${changed.length === 1 ? '' : 's'} changed since ${base} (${from.slice(0, 8)})${changed.length ? `: ${list(changed)}` : ''}`)
if (untested.length) say(`no test imports or names ${list(untested)} (within ${DEPTH} imports)`)
if (!steps.length) {
  say('nothing to check')
  process.exit(0)
}
for (const step of steps) say(`will run ${step.command.join(' ')}: ${step.why}`)
if (plan) process.exit(0)

// ---- Running it ----

const results: string[] = []
for (const step of steps) {
  const line = step.command.join(' ')
  say(`$ ${line}`)
  const started = Date.now()
  const run = spawnSync(step.command[0]!, step.command.slice(1), { cwd: root, stdio: 'inherit' })
  const status = run.status ?? (run.signal ? 128 : 1)
  const result = status === 0 ? `pass ${line}` : `FAIL ${line} (exit ${status}${run.error ? `: ${run.error.message}` : ''})`
  say(`${result} (${Math.round((Date.now() - started) / 1000)}s)`)
  results.push(result)
}
for (const result of results) say(result)
const failed = results.filter((result) => result.startsWith('FAIL')).length
say(failed ? `${failed} of ${results.length} failed` : 'all passed')
process.exit(failed ? 1 : 0)

// ---- The import graph ----

/** Who imports each module, among the packages, extensions and profiles (what the tests can reach). */
function loadGraph() {
  const files = git('ls-files', '--cached', '--others', '--exclude-standard', '--', 'packages', 'extensions', 'profiles')
    .split('\n').filter((file) => MODULE.test(file) && !file.includes('node_modules/') && existsSync(join(root, file)))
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
  const asFile = (path: string) => {
    for (const candidate of [path, path.replace(/\.js$/, '.ts'), path.replace(/\.js$/, '.tsx'), `${path}.ts`, `${path}.tsx`, `${path}/index.ts`, `${path}/index.tsx`]) {
      if (existsSync(join(root, candidate)) && statSync(join(root, candidate)).isFile()) return candidate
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
  // Static imports and re-exports, side-effect imports and import(): not `import type`/`export type` (gone as it runs).
  const IMPORT = /(?:^|[;\n}])\s*(?:import|export)\s+(type\s+)?(?:[^'";]*?\sfrom\s*)?['"]([^'"\n]+)['"]|\bimport\(\s*['"]([^'"\n]+)['"]\s*\)/g
  const importers = new Map<string, Set<string>>()
  for (const file of files) {
    for (const match of source(file).matchAll(IMPORT)) {
      if (match[1]) continue
      const target = resolve(match[2] ?? match[3]!, file)
      if (!target) continue
      if (!importers.has(target)) importers.set(target, new Set())
      importers.get(target)!.add(file)
    }
  }
  return { importers, tests: files.filter((file) => TEST_FILE.test(file)), source }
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
