import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, expect, it, vi } from 'vitest'
import { servicePath, socketPath } from '@superegotools/daemon/client'
import app from '../../../app/superego.config.ts'
import { CLI, superego } from './harness.ts'

const integration = it.runIf(process.platform === 'darwin' || process.platform === 'linux')
const homes: string[] = []
afterEach(() => { vi.unstubAllEnvs(); for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true }) })
function fixture() {
  vi.stubEnv('SUPEREGO_SOCKET', '')
  // Force the hashed socket path even on hosts with a short tmpdir.
  const HOME = mkdtempSync(join(tmpdir(), 'se-'.padEnd(90, 'x')))
  homes.push(HOME)
  const dir = join(HOME, '.superego')
  mkdirSync(dir)
  const runner = join(HOME, 'runner')
  writeFileSync(runner, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const env = { HOME, SUPEREGO_HOME: '', SUPEREGO_SOCKET: '', SUPEREGO_APP: HOME, SUPEREGO_SERVICE_RUNNER: runner }
  return { HOME, dir, runner, cli: (...args: string[]) => superego(['daemon', ...args], undefined, undefined, env) }
}

const manager = process.platform === 'darwin' ? 'launchd' : 'systemd'

integration.each(['foreign', 'unknown', 'ours'])('verifies successor under the same manager: %s', async (mode) => {
  const { dir, cli, runner } = fixture()
  let replacing = false
  const server = createServer((socket) => {
    createInterface({ input: socket }).on('line', (line) => {
      const { id, method } = JSON.parse(line)
      if (method === 'thread.list') replacing = true
      const command = !replacing || mode === 'foreign' ? [runner] : mode === 'ours' ? [CLI] : undefined
      const machine = { command, pid: 99999999, build: 'fixture', keepsRunning: { service: manager } }
      socket.write(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'hello' ? { machine } : [] }) + '\n')
    })
  })
  server.listen(socketPath(app, dir))
  try {
    await once(server, 'listening')
    if (mode === 'ours') {
      expect(JSON.parse(await cli('install', '--replace', '--json')).replaced).toContain('runner')
    } else {
      for (const flags of [[], ['--json']]) {
        replacing = false
        await expect(cli('install', '--replace', ...flags)).rejects.toMatchObject({ message: expect.stringMatching(/takeover incomplete/i), stdout: '' })
      }
    }
  } finally { server.close() }
})

integration.each(['managed', 'self', 'wrong manager', 'busy'])('prints one install response for a %s handover', async (mode) => {
  const { dir, cli } = fixture()
  let restarted = false
  const server = createServer((socket) => {
    createInterface({ input: socket }).on('line', (line) => {
      const { id, method } = JSON.parse(line)
      if (method === 'daemon.restart') restarted = mode !== 'busy'
      const other = manager === 'launchd' ? 'systemd' : 'launchd'
      const service = !restarted ? null : mode === 'managed' ? manager : mode === 'wrong manager' ? other : null
      const machine = { pid: restarted ? process.pid : 99999999, build: 'fixture', keepsRunning: { service } }
      socket.write(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'hello' ? { machine } : { restarted } }) + '\n')
    })
  })
  server.listen(socketPath(app, dir))
  try {
    await once(server, 'listening')
    const result = JSON.parse(await cli('install', '--json'))
    expect(result.handover).toMatch(mode === 'busy' ? /Agents are working/ : mode === 'managed' ? /runs under/ : /not running under/)
  } finally { server.close() }
})

integration('fails uninstall in text and JSON modes without printing removal success', async () => {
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

integration('rejects a dangling service link in text and JSON without running the manager', async () => {
  const { HOME, runner, cli } = fixture()
  await cli('install')
  const file = servicePath({ app, home: HOME })
  rmSync(file)
  symlinkSync(join(HOME, 'missing'), file)
  writeFileSync(runner, '#!/bin/sh\necho called > "$HOME/called"\n')
  for (const flags of [[], ['--json']]) {
    await expect(cli('uninstall', ...flags)).rejects.toMatchObject({ message: expect.stringContaining('regular file'), stdout: '' })
  }
  expect(existsSync(join(HOME, 'called'))).toBe(false)
})
