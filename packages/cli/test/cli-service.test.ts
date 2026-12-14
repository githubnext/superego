import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, expect, it } from 'vitest'
import { superego } from './harness.ts'

const homes: string[] = []
afterEach(() => { for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true }) })
function fixture() {
  const HOME = mkdtempSync(join(tmpdir(), 'se-'))
  homes.push(HOME)
  const dir = join(HOME, '.superego')
  mkdirSync(dir)
  const runner = join(HOME, 'runner')
  writeFileSync(runner, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const env = { HOME, SUPEREGO_HOME: '', SUPEREGO_SOCKET: '', SUPEREGO_APP: HOME, SUPEREGO_SERVICE_RUNNER: runner }
  return { dir, runner, cli: (...args: string[]) => superego(['daemon', ...args], undefined, undefined, env) }
}

it.each(['managed', 'self', 'wrong manager', 'busy'])('prints one install response for a %s handover', async (mode) => {
  const { dir, cli } = fixture()
  let restarted = false
  const server = createServer((socket) => {
    createInterface({ input: socket }).on('line', (line) => {
      const { id, method } = JSON.parse(line)
      if (method === 'daemon.restart') restarted = mode !== 'busy'
      const manager = process.platform === 'darwin' ? 'launchd' : 'systemd'
      const other = manager === 'launchd' ? 'systemd' : 'launchd'
      const service = !restarted ? null : mode === 'managed' ? manager : mode === 'wrong manager' ? other : null
      const machine = { pid: restarted ? process.pid : 99999999, build: 'fixture', keepsRunning: { service } }
      socket.write(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'hello' ? { machine } : { restarted } }) + '\n')
    })
  })
  server.listen(join(dir, 'superego.sock'))
  try {
    await once(server, 'listening')
    const result = JSON.parse(await cli('install', '--json'))
    expect(result.handover).toMatch(mode === 'busy' ? /Agents are working/ : mode === 'managed' ? /runs under/ : /not running under/)
  } finally { server.close() }
})

it('fails uninstall in text and JSON modes without printing removal success', async () => {
  const { cli, runner } = fixture()
  await cli('install')
  writeFileSync(runner, '#!/bin/sh\necho offline >&2\nexit 1\n')
  for (const flags of [[], ['--json']]) {
    await expect(cli('uninstall', ...flags)).rejects.toMatchObject({ message: expect.stringContaining('offline'), stdout: '' })
  }
  writeFileSync(runner, '#!/bin/sh\nexit 0\n')
  expect(JSON.parse(await cli('uninstall', '--json'))).toEqual({ removed: true })
  expect(await cli('uninstall')).toContain('No service file')
})
