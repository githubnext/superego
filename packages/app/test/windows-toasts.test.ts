// Notifications under WSLg, shown by Windows through one PowerShell kept while the app runs: told who the toasts are
// from, then each toast; its clicks run what the notification asked; what fails is said, and the next starts it again.
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import { windowsToasts, type ToastsIO } from '../src/main/windows-toasts.ts'

/** A fake PowerShell: what it was given, its input as lines, and a way to make it print or end. */
function fakePowershell() {
  const runs: { program: string; args: string[]; lines: string[]; say(line: string): void; end(code: number, stderr?: string): void; fail(error: string): void }[] = []
  const spawn: ToastsIO['spawn'] = (program, args) => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr }) as unknown as ChildProcess
    const lines: string[] = []
    let buffer = ''
    stdin.setEncoding('utf8')
    stdin.on('data', (chunk: string) => {
      buffer += chunk
      for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) { lines.push(buffer.slice(0, at)); buffer = buffer.slice(at + 1) }
    })
    runs.push({
      program, args, lines,
      say: (line) => stdout.write(`${line}\r\n`),
      end: (code, said) => { if (said) stderr.write(said); setImmediate(() => child.emit('exit', code, null)) },
      fail: (error) => child.emit('error', new Error(error)),
    })
    return child
  }
  return { spawn, runs }
}

const setup = { id: 'com.example.app.wslg', name: 'App', folder: 'App', icon: 'aWNvbg==' }
const tick = () => new Promise((resolve) => setImmediate(resolve))

describe('windowsToasts', () => {
  it('starts one PowerShell at the first toast, tells it who they are from, then each toast', async () => {
    const { spawn, runs } = fakePowershell()
    const toasts = windowsToasts({ setup, spawn, said: vi.fn() })
    expect(runs).toHaveLength(0)
    toasts.show({ title: 'Fix the login', subtitle: 'workbox', body: 'Wants a look' }, () => {})
    toasts.show({ title: 'Second', body: '' }, () => {})
    await tick()
    expect(runs).toHaveLength(1)
    expect(runs[0]!.program).toBe('powershell.exe')
    expect(runs[0]!.args).toContain('-EncodedCommand')
    const [first, ...asked] = runs[0]!.lines.map((line) => JSON.parse(line))
    expect(first).toEqual(setup)
    expect(asked.map((a) => a.id)).toEqual(['1', '2'])
    expect(asked[0].xml).toContain('<text>Fix the login</text><text>workbox</text><text>Wants a look</text>')
  })

  it("runs a toast's click when it's clicked, once, and not another's", async () => {
    const { spawn, runs } = fakePowershell()
    const toasts = windowsToasts({ setup, spawn, said: vi.fn() })
    const one = vi.fn()
    const two = vi.fn()
    toasts.show({ title: 'One', body: '' }, one)
    toasts.show({ title: 'Two', body: '' }, two)
    runs[0]!.say('ready')
    runs[0]!.say('clicked 2')
    runs[0]!.say('clicked 2')
    runs[0]!.say('closed 1')
    runs[0]!.say('clicked 1')
    await tick()
    expect(two).toHaveBeenCalledTimes(1)
    expect(one).not.toHaveBeenCalled()
  })

  it('says a toast Windows failed to show', async () => {
    const { spawn, runs } = fakePowershell()
    const said = vi.fn()
    windowsToasts({ setup, spawn, said }).show({ title: 'One', body: '' }, () => {})
    runs[0]!.say('failed 1 The notification platform is unavailable.')
    await tick()
    expect(said).toHaveBeenCalledWith('Windows didn\'t show a notification: The notification platform is unavailable.')
  })

  it("says why it couldn't start, once, and starts again for the next toast", async () => {
    const { spawn, runs } = fakePowershell()
    const said = vi.fn()
    const toasts = windowsToasts({ setup, spawn, said })
    toasts.show({ title: 'One', body: '' }, () => {})
    runs[0]!.say('error Requested registry access is not allowed.')
    runs[0]!.end(1)
    await tick(); await tick()
    expect(said).toHaveBeenCalledTimes(1)
    expect(said).toHaveBeenCalledWith('Notifications can\'t be shown in Windows: Requested registry access is not allowed.')
    toasts.show({ title: 'Two', body: '' }, () => {})
    expect(runs).toHaveLength(2)
  })

  it("says PowerShell ending, or not running at all, with what it last printed", async () => {
    const { spawn, runs } = fakePowershell()
    const said = vi.fn()
    const toasts = windowsToasts({ setup, spawn, said })
    toasts.show({ title: 'One', body: '' }, () => {})
    runs[0]!.end(1, 'something\nThe term is not recognized\n')
    await tick(); await tick()
    expect(said).toHaveBeenLastCalledWith('Notifications can\'t be shown in Windows: The term is not recognized')
    toasts.show({ title: 'Two', body: '' }, () => {})
    runs[1]!.fail('spawn powershell.exe ENOENT')
    expect(said).toHaveBeenLastCalledWith('Notifications can\'t be shown in Windows: couldn\'t run powershell.exe (spawn powershell.exe ENOENT)')
  })

  it('stops PowerShell quietly as the app quits', async () => {
    const { spawn, runs } = fakePowershell()
    const said = vi.fn()
    const toasts = windowsToasts({ setup, spawn, said })
    toasts.show({ title: 'One', body: '' }, () => {})
    toasts.stop()
    runs[0]!.end(0)
    await tick(); await tick()
    expect(said).not.toHaveBeenCalled()
  })
})
