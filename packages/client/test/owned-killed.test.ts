// This computer's daemon killed after each write it makes as messages are written to a machine falling asleep, asleep
// and waking: started again, every one arrives once, in order. Every write with SWEEP=all; a few of them otherwise.
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { connectSocket } from '@superegotools/daemon'
import { PROTOCOL_VERSION, type MachineEntry, type RpcPeer, type ThreadInfo } from '@superegotools/protocol'
import { box, machinesFile, until, workspace, type Workspace } from './owned-machines.ts'

let w: Workspace
beforeEach(async () => { w = await workspace(); for (const say of ['error', 'warn'] as const) vi.spyOn(console, say).mockImplementation(() => {}) })
afterEach(async () => { await w.end(); vi.restoreAllMocks() })

const SWEEP = process.env.SWEEP === 'all'

it('sends each message once, in order, wherever it is killed', async () => {
  const b = await box(w)
  const control = createServer((request, response) => {
    void (async () => {
      const what = request.url!.slice(1) as 'look' | 'start' | 'stop'
      response.end(String(await b.owner[what]('', { signal: new AbortController().signal })))
    })().catch((error: Error) => { response.statusCode = 500; response.end(error.message) })
  })
  await new Promise<void>((resolve) => control.listen(0, '127.0.0.1', resolve))
  w.cleanups.push(() => control.close())
  const file = machinesFile(w)
  const { id: machine } = await file.add({ label: 'Box', via: b.via })
  await file.close()
  const socket = join(w.dir, 'home.sock')

  let child: ChildProcess | undefined
  let peer!: RpcPeer
  const start = async () => {
    await rm(socket, { force: true })
    child = spawn(process.execPath, [join(import.meta.dirname, 'fixtures/home.ts')], { stdio: ['ignore', 'pipe', 'ignore'], env: {
      ...process.env, HOME_DIR: join(w.dir, 'home'), HOME_SOCKET: socket, HOME_CONTROL: `http://127.0.0.1:${(control.address() as AddressInfo).port}`, HOME_MACHINE: machine,
    } })
    await once(child.stdout!, 'data')
    const connected = await connectSocket(socket)
    // Killed, its socket goes with it: what was asked is answered no more.
    peer = connected.peer
    await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
  }
  w.cleanups.push(() => { child?.kill('SIGKILL') })
  const there = <T>(method: string, params: object) => peer.call<T>('relay.call', { machine, method, params })
  const state = async () => (await peer.call<{ value: MachineEntry[] }>('machines.watch', {})).value.find((m) => m.id === machine)?.state
  const thread = { id: '' }
  const idle = async () => {
    await until(async () => await state() === 'connected' && (await there<{ thread: ThreadInfo }>('thread.read', { thread: thread.id })).thread.status.state !== 'working' && Object.keys((await peer.call<{ value: object | null }>('value.watch', { key: 'held' })).value ?? {}).length === 0, 'it up, and nothing held')
  }
  await start()
  await until(async () => await state() === 'connected')
  thread.id = (await there<ThreadInfo>('thread.start', { title: 'Seeds' })).id
  const texts: string[] = []
  let deaths = 0

  for (let writes = 1; ; writes += SWEEP ? 1 : 9) {
    /** Sent, and not answered: a window keeps them, and sends them again as they were. */
    const unanswered = new Map<string, true>()
    const send = async (text: string) => {
      unanswered.set(text, true)
      await there('thread.send', { thread: thread.id, text, requestId: text }).then(() => unanswered.delete(text))
    }
    const mine = ['up', 'settling', 'asleep', 'behind it', 'after'].map((name) => `${writes} ${name}`)
    texts.push(...mine)
    await idle()
    const wake = () => peer.call('machine.wake', { id: machine })
    // Asked right after a restart, it may have a message on its way still, or not be linked to yet: then it says so, and
    // is asked again, as its owner would. It sleeps in the end: none keeps it up for good.
    const asleep = async () => {
      let why = ''
      await until(() => peer.call('vms.sleep', {}).then(() => true, (error: { kind?: string; message: string }) => {
        if (error.kind !== 'busy' && error.kind !== 'disconnected') throw error
        why = error.message
        return false
      }), 'it to sleep', 20_000).catch((error: Error) => { throw (error as { kind?: string }).kind ? error : new Error(`${error.message}: ${why}`) })
    }
    const steps = [
      () => send(mine[0]!), idle,
      async () => { const slept = peer.call('vms.sleep', {}).catch(() => { /* It stays up for what's written to it. */ }); await send(mine[1]!); await slept }, wake, idle,
      asleep,
      async () => { await Promise.all([send(mine[2]!), send(mine[3]!)]) }, idle,
      () => send(mine[4]!), idle,
    ]
    await peer.call('vms.arm', { writes })
    const died = once(child!, 'exit').then(() => true)
    let dead = false
    for (const [at, step] of steps.entries()) {
      const gone = await Promise.race([step().then(() => false, (error: unknown) => { if ((error as { kind?: string }).kind === 'closed') return true; throw error }), died])
      if (!gone) continue
      await died
      dead = true
      deaths++
      await start()
      await until(async () => (await state()) !== undefined)
      // As a window does with what it never heard back of; then what it hadn't got to.
      for (const text of [...unanswered.keys()]) await send(text)
      for (const next of steps.slice(at + (step === wake ? 0 : 1))) await next()
      await idle()
      break
    }
    const said = (await there<{ value: { entries: { model?: { role: string; content: unknown }[] }[] } }>('thread.watch', { thread: thread.id })).value.entries
      .flatMap((entry) => entry.model ?? []).filter((m) => m.role === 'user').map((m) => typeof m.content === 'string' ? m.content : (m.content as { text?: string }[]).map((part) => part.text ?? '').join(''))
    expect(said.slice(-mine.length), `killed after ${writes} writes`).toEqual(mine)
    expect(new Set(said).size).toBe(said.length)
    // Fewer writes than that: it was never killed, and every one before was tried.
    if (!dead) break
  }
  expect(deaths).toBeGreaterThan(SWEEP ? 20 : 2)
  expect(b.transports()).not.toContain('STOPPED')
}, SWEEP ? 600_000 : 60_000)
