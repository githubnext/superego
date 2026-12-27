import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'

const root = join(import.meta.dirname, '../../..')
let cwd: string
afterEach(() => rmSync(cwd, { recursive: true, force: true }))
function write(path: string, text = '') {
  mkdirSync(join(cwd, dirname(path)), { recursive: true })
  writeFileSync(join(cwd, path), text)
}
function checkout(setup?: () => void) {
  cwd = mkdtempSync(join(tmpdir(), 'check-'))
  for (const file of ['scripts/check.ts', 'scripts/check-diff.ts', 'app/test/smoke/areas.mjs']) write(file, readFileSync(join(root, file), 'utf8'))
  write('app/tsconfig.json', '{}')
  write('packages/app/tsconfig.json', '{}')
  write('packages/app/test/release.test.ts', `import '../src/release.ts'`)
  write('packages/app/test/app-window.test.ts')
  write('packages/protocol/src/index.ts')
  for (let i = 0; i < 40; i++) write(`packages/protocol/test/${i}.test.ts`, `import '../src/index.ts'`)
  setup?.()
  for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['commit', '-qm', 'base']]) execFileSync('git', args, { cwd })
}
function plan() {
  return execFileSync(process.execPath, ['scripts/check-diff.ts', '--plan'], { cwd, encoding: 'utf8' })
}

it.each(['restart', 'lifecycle', 'command-line'])('checks the desktop consumer and exercises %s on a fresh process', (name) => {
  checkout()
  write(`packages/app/src/main/${name}.ts`)
  const output = plan()
  expect(output).toContain('pnpm typecheck app packages/app:')
  expect(output).toContain('pnpm smoke restart: including prerequisites: threads, restart')
})

it('keeps test-only edits local', () => {
  checkout()
  write('packages/app/test/new.test.ts')
  const output = plan()
  expect(output).toContain('pnpm typecheck packages/app:')
  expect(output).toContain('pnpm test packages/app/test/new.test.ts:')
  expect(output).not.toContain('pnpm smoke')
})

it.each(['release', 'release-checks'])('runs release tests for %s alone', (name) => {
  checkout()
  write(`app/scripts/${name}.ts`)
  const output = plan()
  expect(output).toContain(name === 'release' ? 'pnpm typecheck app:' : 'pnpm typecheck app packages/app:')
  expect(output).toContain('pnpm test packages/app/test/release.test.ts:')
  expect(output).not.toContain('pnpm smoke')
})

it('checks release helpers without starting Electron', () => {
  checkout()
  write('packages/app/src/release.ts')
  const output = plan()
  expect(output).toContain('pnpm typecheck app packages/app:')
  expect(output).toContain('pnpm test packages/app/test/release.test.ts:')
  expect(output).not.toContain('pnpm smoke')
})

it('checks shared SDK consumers through app re-exports, not ordinary imports', () => {
  checkout(() => {
    write('packages/app/package.json', JSON.stringify({ name: '@superegotools/app', exports: { './internals': './src/internals.ts' } }))
    write('packages/sdk/src/testing/panes.ts', `import { run } from '@superegotools/app/internals'`)
    write('packages/app/src/internals.ts', `export { run } from './pane.ts'`)
    write('packages/app/src/pane.ts', `import './private.ts'`)
  })
  write('packages/app/src/private.ts')
  expect(plan()).toContain('pnpm typecheck app packages/app:')
  write('packages/app/src/pane.ts', 'export function run() {}')
  expect(plan()).toContain('pnpm typecheck:')
})

it('checks tests consuming profile exports only when the source changes', () => {
  checkout(() => {
    for (const dir of ['profiles', 'extensions/threads']) write(`${dir}/tsconfig.json`, '{}')
    write('extensions/threads/test/details.test.ts', `import { leadBoard } from '../../../profiles/lead/board.tsx'`)
    write('profiles/lead/board.tsx')
  })
  write('profiles/lead/test/board.test.ts')
  expect(plan()).toContain('pnpm typecheck profiles:')
  write('profiles/lead/board.tsx', 'export function leadBoard() {}')
  expect(plan()).toContain('pnpm typecheck extensions/threads profiles:')
})

it('checks extension consumers including type-only imports without running type-only tests', () => {
  checkout(() => {
    for (const dir of ['extensions/example', 'evals']) write(`${dir}/tsconfig.json`, '{}')
    write('extensions/example/src/shared.ts')
    write('extensions/example/src/ui.ts')
    write('evals/example.ts', `import '../extensions/example/src/ui.ts'`)
    write('packages/app/test/example.test.ts', `import type { T } from '../../../extensions/example/src/shared.ts'`)
  })
  write('extensions/example/src/shared.ts', 'export type T = string')
  const output = plan()
  expect(output).toContain('pnpm typecheck evals extensions/example packages/app:')
  expect(output).not.toContain('pnpm test')
})

it('falls back to workspace types for extensions re-exported by a shared library', () => {
  checkout(() => {
    write('extensions/example/tsconfig.json', '{}')
    write('packages/sdk/src/index.ts', `export type { T } from '../../../extensions/example/src/shared.ts'`)
  })
  write('extensions/example/src/shared.ts', 'export type T = string')
  expect(plan()).toContain('pnpm typecheck:')
})

it('checks shared types, samples broad fan-out and always includes changed tests', () => {
  checkout()
  write('packages/protocol/src/index.ts', 'export {}')
  write('packages/protocol/test/9.test.ts', '// changed')
  write('pnpm-lock.yaml')
  const output = plan()
  expect(output).toContain('pnpm typecheck:')
  expect(output).toContain('sampling 24 of 39')
  expect(output).toContain('pnpm test packages/app/test/app-window.test.ts ')
  expect(output).toContain('packages/protocol/test/9.test.ts: changed')
  expect(output).toContain('pnpm smoke threads panes generation author oauth:')
  expect(output).toContain('deferred to release')
})

it('reports both concurrent failures and still runs the targeted smoke', () => {
  checkout()
  write('packages/app/src/main/index.ts')
  write('pnpm', '#!/bin/sh\ncase "$1" in typecheck) exit 3;; test) exit 4;; smoke) exit 0;; esac\n')
  chmodSync(join(cwd, 'pnpm'), 0o755)
  const env = { ...process.env, PATH: `${cwd}:${process.env.PATH}`, SUPEREGO_CHECK_SLOT: '' }
  const result = spawnSync(process.execPath, ['scripts/check-diff.ts'], { cwd, env, encoding: 'utf8' })
  expect(result.status).toBe(1)
  expect(result.stdout).toContain('FAIL pnpm typecheck app packages/app (exit 3)')
  expect(result.stdout).toContain('FAIL pnpm test packages/app/test/app-window.test.ts (exit 4)')
  expect(result.stdout).toContain('pass pnpm smoke threads panes generation')
  expect(result.stdout).toContain('2 of 3 failed')
})

it('uses a pass earned while waiting, but still honours --force', async () => {
  checkout()
  const home = mkdtempSync(join(tmpdir(), 'check-home-'))
  const env = { ...process.env, HOME: home, SUPEREGO_CHECK_SLOT: '', SUPEREGO_CHECK_SLOTS: '1', SUPEREGO_CHECK_FORCE: '', SUPEREGO_THREAD: '' }
  const args = ['scripts/check.ts', '--inputs', 'tests', process.execPath, '-e', `require('fs').appendFileSync(${JSON.stringify(join(home, 'runs'))}, 'x')`]
  const ticket = join(home, '.superego/check-locks/0-1')
  mkdirSync(dirname(ticket), { recursive: true })
  writeFileSync(ticket, JSON.stringify({ pid: process.pid, cwd, command: 'first' }))
  const queued = spawn(process.execPath, args, { cwd, env })
  try {
    const done = once(queued, 'close')
    const [line] = await once(queued.stderr, 'data')
    expect(String(line)).toContain('waiting for a check slot')
    const options = { cwd, env: { ...env, SUPEREGO_CHECK_SLOT: ticket } }
    execFileSync(process.execPath, args, options)
    rmSync(ticket)
    expect(await done).toEqual([0, null])
    expect(readFileSync(join(home, 'runs'), 'utf8')).toBe('x')
    execFileSync(process.execPath, [...args, '--force'], options)
    expect(readFileSync(join(home, 'runs'), 'utf8')).toBe('xx')
  } finally {
    queued.kill()
    rmSync(home, { recursive: true, force: true })
  }
})
