// This computer's daemon killed after each write it makes as a machine is packed, goes to sleep, and is put away: started
// again, it's asleep in the end, then gone, once, with what was there here. Every write with SWEEP=all; some otherwise.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { connectSocket } from '@superegotools/daemon'
import { PROTOCOL_VERSION, type Job, type MachineEntry, type RpcPeer, type ThreadInfo } from '@superegotools/protocol'
import { git, packs, vm } from './archived-vm.ts'
import { machinesFile, until, workspace, type Workspace } from './owned-machines.ts'

let w: Workspace
beforeEach(async () => { w = await workspace(); for (const say of ['error', 'warn'] as const) vi.spyOn(console, say).mockImplementation(() => {}) })
afterEach(async () => { await w.end(); vi.restoreAllMocks() })
const SWEEP = process.env.SWEEP === 'all'

it('is put away once, with nothing lost, wherever home is killed', async () => {
  let deaths = 0, unwoken = 0
  for (let writes = 1; ; writes += SWEEP ? 1 : 7) {
    const repo = join(w.dir, `farm-${writes}`)
    execFileSync('git', ['init', '-q', '-b', 'main', repo])
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'first')
    const v = await vm(w, repo)
    packs(v, repo)
    const nothing = { signal: new AbortController().signal }
    const control = createServer((request, response) => {
      void (async () => {
        const chunks: Buffer[] = []
        for await (const chunk of request) chunks.push(chunk as Buffer)
        const [first, second, third] = JSON.parse(Buffer.concat(chunks).toString() || '[]') as unknown[]
        const { owner } = v.b
        const what = request.url!.slice(1)
        const job = { step() {}, log() {}, ask: () => Promise.reject(new Error('nobody to ask')), id: 'x', signal: nothing.signal }
        const answers: Record<string, () => unknown> = {
          look: () => owner.look('', nothing), start: () => owner.start('', nothing), stop: () => owner.stop('', nothing, (third ?? undefined) as never), pack: () => owner.pack!(first as never, nothing), slept: () => owner.slept!('', nothing),
          archive: () => owner.archive(first as never, job, nothing), print: () => owner.print('', second as never, nothing), delete: () => owner.delete('', nothing),
        }
        const answer = await answers[what]!()
        response.end(what === 'look' ? String(answer) : JSON.stringify(answer))
      })().catch((error: Error) => { response.statusCode = 500; response.end(error.message) })
    })
    await new Promise<void>((resolve) => control.listen(0, '127.0.0.1', resolve))
    const file = machinesFile(w)
    const { id: machine } = await file.add({ label: 'Box', via: v.b.via })
    await file.close()
    const socket = join(w.dir, 'home.sock')
    let child: ChildProcess | undefined
    let peer!: RpcPeer
    const start = async () => {
      await rm(socket, { force: true })
      child = spawn(process.execPath, [join(import.meta.dirname, 'fixtures/home.ts')], { stdio: ['ignore', 'pipe', 'ignore'], env: {
        ...process.env, HOME_DIR: join(w.dir, 'home'), HOME_SOCKET: socket, HOME_CONTROL: `http://127.0.0.1:${(control.address() as AddressInfo).port}`, HOME_MACHINE: machine, HOME_ARCHIVES: '1', HOME_COUNTED: 'machines|archives|jobs',
      } })
      await once(child.stdout!, 'data')
      peer = (await connectSocket(socket)).peer
      await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
    }
    const kill = () => { child?.kill('SIGKILL') }
    w.cleanups.push(kill, () => control.close())
    const there = <T>(method: string, params: object) => peer.call<T>('relay.call', { machine, method, params })
    const entry = async () => (await peer.call<{ value: MachineEntry[] }>('machines.watch', {})).value.find((m) => m.id === machine)
    await start()
    await until(async () => (await entry())?.state === 'connected')
    const made = await there<ThreadInfo>('thread.start', { title: 'Seeds', prompt: 'Sow them' })
    await until(async () => (await there<ThreadInfo[]>('thread.list', {}))[0]?.status.state === 'done')
    v.b.asked.length = 0

    const jobs = async () => Object.values((await peer.call<{ value: Record<string, Job> | null }>('value.watch', { key: 'jobs' })).value ?? {})
    const steps = [
      // Asked again until it does: up after a restart, it isn't linked to at once.
      async () => {
        let why = ''
        await until(async () => {
          const now = await entry()
          why = JSON.stringify([now?.state, now?.sleep, why.slice(0, 200)])
          if (now?.state === 'asleep') return !now.sleep?.pausing
          await peer.call('vms.sleep', {}).catch((error: { kind?: string; message: string }) => { if (error.kind === 'closed') throw error; why = error.message })
          return false
        }, 'it to sleep').catch((error: Error & { kind?: string }) => { throw error.kind ? error : new Error(`${error.message}, killed after ${writes} writes: ${why} ${v.b.asked.join()}`) })
      },
      // The one it belongs to is none's here: deleted as a kept one is.
      async () => { if (await entry() && !(await jobs()).length) await peer.call('machine.delete', { id: machine, thread: null }).catch((error: { kind?: string }) => { if (error.kind !== 'busy' && error.kind !== 'gone') throw error }) },
      () => until(async () => {
        const failed = (await jobs()).find((job) => job.state === 'failed')
        if (failed) throw new Error(`${failed.title}: ${failed.detail}`)
        return !await entry()
      }, 'it to be gone'),
    ]
    await peer.call('vms.arm', { writes })
    const died = once(child!, 'exit').then(() => true)
    let dead = false
    for (let at = 0; at < steps.length; at++) {
      const gone = await Promise.race([steps[at]!().then(() => false, async (error: unknown) => { if ((error as { kind?: string }).kind === 'closed') return true; throw error }), died])
      if (!gone) continue
      await died
      dead = true
      deaths++
      await start()
      for (const next of steps.slice(at)) await next()
      break
    }
    const said = `killed after ${writes} writes`
    expect(v.b.gone, said).toBe(true)
    expect(git(repo, 'log', '--format=%s', 'fix').split('\n'), said).toEqual(['the fix', 'first'])
    const kept = await peer.call<ThreadInfo[]>('thread.list', { archived: true })
    expect(kept, said).toMatchObject([{ title: 'Seeds', copy: { ended: { title: 'fix is on this computer' } } }])
    expect(JSON.stringify(await peer.call('thread.read', { thread: kept[0]!.id })), said).toContain('Sow them')
    expect(v.b.transports(), said).not.toContain('STOPPED')
    expect(made.id).toBeTruthy()
    if (!v.b.asked.includes('start')) unwoken++
    kill()
    await once(child!, 'exit').catch(() => {})
    await v.b.stop()
    execFileSync('rm', ['-rf', v.there, join(w.dir, 'home'), join(w.dir, 'box'), join(w.dir, 'box.opened')])
    if (!dead) break
  }
  expect(deaths).toBeGreaterThan(SWEEP ? 10 : 2)
  expect(unwoken).toBeGreaterThan(1)
}, SWEEP ? 600_000 : 120_000)
