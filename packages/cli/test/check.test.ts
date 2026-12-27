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
function checkout() {
  cwd = mkdtempSync(join(tmpdir(), 'check-'))
  for (const file of ['scripts/check.ts', 'scripts/check-diff.ts', 'app/test/smoke/areas.mjs']) write(file, readFileSync(join(root, file), 'utf8'))
  write('packages/app/tsconfig.json', '{}')
  write('packages/app/test/app-window.test.ts')
  write('packages/protocol/src/index.ts')
  for (let i = 0; i < 40; i++) write(`packages/protocol/test/${i}.test.ts`, `import '../src/index.ts'`)
  for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['commit', '-qm', 'base']]) execFileSync('git', args, { cwd })
}
function plan() {
  return execFileSync(process.execPath, ['scripts/check-diff.ts', '--plan'], { cwd, encoding: 'utf8' })
}

it('keeps app checks local, including prerequisites but not the whole first phase for restart', () => {
  checkout()
  write('packages/app/src/main/restart.ts')
  write('packages/app/test/new.test.ts')
  const output = plan()
  expect(output).toContain('pnpm typecheck packages/app:')
  expect(output).toContain('pnpm test packages/app/test/new.test.ts:')
  expect(output).toContain('pnpm smoke session: including prerequisites: threads, panes, session')
  expect(output).toContain('reopen requires')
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
  expect(result.stdout).toContain('FAIL pnpm typecheck packages/app (exit 3)')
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
