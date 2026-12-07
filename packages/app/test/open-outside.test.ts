// Links opened outside the app: Windows opens them under WSLg, xdg-open on other Linux (its ending read, since Electron
// says it worked whatever happens there), Electron elsewhere; and what fails says why.
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { outsideOpener, type OpenerIO } from '../src/main/open-outside.ts'

/** A launcher that ends as told: `exit` with a code (after printing `said`), fails to start, or keeps running. */
function launcher(end: { exit: number; said?: string } | { error: string } | 'runs') {
  const runs: { program: string; args: string[]; unref: ReturnType<typeof vi.fn> }[] = []
  const spawn: OpenerIO['spawn'] = (program, args) => {
    const stderr = new PassThrough()
    const child = Object.assign(new EventEmitter(), { stderr, unref: vi.fn() }) as unknown as ChildProcess
    runs.push({ program, args, unref: child.unref as ReturnType<typeof vi.fn> })
    setImmediate(() => {
      if (end === 'runs') return
      if ('error' in end) { child.emit('error', new Error(end.error)); return }
      if (end.said) stderr.write(end.said)
      setImmediate(() => child.emit('exit', end.exit, null))
    })
    return child
  }
  return { spawn, runs }
}

const openExternal = vi.fn(async (_url: string) => {})
afterEach(() => { openExternal.mockClear(); vi.useRealTimers() })

describe('outsideOpener', () => {
  it('hands the link to Windows under WSLg', async () => {
    const { spawn, runs } = launcher({ exit: 0 })
    await outsideOpener({ platform: 'linux', wslg: true, spawn, openExternal })('https://example.com/?a=1&b=2')
    expect(runs.map(({ program, args }) => [program, ...args])).toEqual([['rundll32.exe', 'url.dll,FileProtocolHandler', 'https://example.com/?a=1&b=2']])
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('runs xdg-open on other Linux', async () => {
    const { spawn, runs } = launcher({ exit: 0 })
    await outsideOpener({ platform: 'linux', wslg: false, spawn, openExternal })('https://example.com/')
    expect(runs.map(({ program, args }) => [program, ...args])).toEqual([['xdg-open', 'https://example.com/']])
  })

  it('leaves it to Electron on macOS and Windows, which say when it failed', async () => {
    const { spawn, runs } = launcher({ exit: 0 })
    await outsideOpener({ platform: 'darwin', wslg: false, spawn, openExternal })('https://example.com/')
    await outsideOpener({ platform: 'win32', wslg: false, spawn, openExternal })('mailto:me@example.com')
    expect(openExternal.mock.calls).toEqual([['https://example.com/'], ['mailto:me@example.com']])
    expect(runs).toEqual([])
    openExternal.mockRejectedValueOnce(new Error('No application'))
    await expect(outsideOpener({ platform: 'darwin', wslg: false, spawn, openExternal })('https://example.com/')).rejects.toThrow('No application')
  })

  it("fails, saying what the launcher last said, when it exits otherwise: xdg-open with no browser", async () => {
    const { spawn } = launcher({ exit: 3, said: "/usr/bin/xdg-open: 882: w3m: not found\nxdg-open: no method available for opening 'https://example.com/'\n" })
    await expect(outsideOpener({ platform: 'linux', wslg: false, spawn, openExternal })('https://example.com/')).rejects.toThrow("xdg-open: no method available for opening 'https://example.com/'")
  })

  it('fails, saying so, when it exits otherwise without a word', async () => {
    const { spawn } = launcher({ exit: 1 })
    await expect(outsideOpener({ platform: 'linux', wslg: true, spawn, openExternal })('https://example.com/')).rejects.toThrow('rundll32.exe exited with 1')
  })

  it("fails when the launcher can't run: no xdg-open, or WSL's interop off", async () => {
    const { spawn } = launcher({ error: 'spawn xdg-open ENOENT' })
    await expect(outsideOpener({ platform: 'linux', wslg: false, spawn, openExternal })('https://example.com/')).rejects.toThrow("Couldn't run xdg-open: spawn xdg-open ENOENT")
  })

  it('takes one still running after a while to have opened it (xdg-open waiting on the browser it started), and lets it be', async () => {
    vi.useFakeTimers()
    const { spawn, runs } = launcher('runs')
    const opened = outsideOpener({ platform: 'linux', wslg: false, spawn, openExternal, settle: 3000 })('https://example.com/')
    await vi.advanceTimersByTimeAsync(3000)
    await expect(opened).resolves.toBeUndefined()
    expect(runs[0]!.unref).toHaveBeenCalled()
  })
})
