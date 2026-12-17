import { defineDaemonExtension } from '@superegotools/daemon'
import { expect, it, vi } from 'vitest'
import { testDaemon } from '@superegotools/sdk/testing'
import { processesExtension } from '../src/daemon.ts'
import { Runner } from '../src/runner.ts'
import type { ProcessInfo } from '../src/shared.ts'

// Exercise concurrent daemon actions without leaving real children behind on a regression.
const events: string[] = []
let fail: () => void
const restarting = gate()
const resumeRestart = gate()
vi.mock('../src/spawn.ts', () => ({
  async startDetached({ command }: { command: string }) {
    events.push(`start ${command}`)
    if (command === 'blocked') { entered.resolve(); await release.promise }
    let stop!: () => void
    const exited = new Promise((resolve) => {
      if (command === 'fail') fail = () => resolve({ code: 1, stopped: false })
      stop = async () => {
        events.push(`stop ${command}`)
        if (command === 'gated') { restarting.resolve(); await resumeRestart.promise }
        resolve({ code: 0, stopped: true })
      }
    })
    return { child: { pid: 9000000 + events.length }, exited, stop }
  },
}))

it.each(['error', 'keep', 'restart', 'define'])('reserves a new name through spawn: %s', async (policy) => {
  events.length = 0
  const daemon = await testDaemon({ extensions: [processesExtension()] })
  const target = { owner: { machine: true }, name: 'dev' }
  try {
    const [first, second] = await Promise.allSettled([
      daemon.dispatch<ProcessInfo>('processes.start', { ...target, command: 'one', ready: 'waiting' }),
      policy === 'define' ? daemon.dispatch('processes.define', { ...target, command: 'two' })
        : daemon.dispatch('processes.start', { ...target, command: 'two', ifRunning: policy }),
    ])
    const stopped = await daemon.dispatch<ProcessInfo>('processes.stop', target)
    expect(events).toEqual(policy === 'restart' ? ['start one', 'stop one', 'start two', 'stop two'] : ['start one', 'stop one'])
    expect(first).toMatchObject({ status: 'fulfilled', value: { id: stopped.id, command: 'one', run: 1, state: 'starting' } })
    if (policy === 'keep') expect(second).toEqual(first)
    else if (policy === 'restart') expect(second).toMatchObject({ status: 'fulfilled', value: { id: stopped.id, command: 'two', run: 2, state: 'running' } })
    else expect(second).toMatchObject({ status: 'rejected', reason: { kind: 'busy' } })
    expect(stopped.command).toBe(policy === 'restart' ? 'two' : 'one')
  } finally {
    await daemon.close()
  }
})

it('cannot remove a reserved idle definition from under a queued start', async () => {
  events.length = 0
  const daemon = await testDaemon({ extensions: [processesExtension()] })
  const target = { owner: { machine: true }, name: 'dev' }
  try {
    const { id } = await daemon.dispatch<ProcessInfo>('processes.define', { ...target, command: 'new' })
    const [started, removed] = await Promise.allSettled([
      daemon.dispatch('processes.restart', { id }),
      daemon.dispatch('processes.remove', { id }),
    ])
    expect(started).toMatchObject({ status: 'fulfilled', value: { id, command: 'new' } })
    expect(removed).toMatchObject({ status: 'rejected', reason: { message: expect.stringContaining('stop it first') } })
    await daemon.dispatch('processes.stop', { id })
    expect(events).toEqual(['start new', 'stop new'])
  } finally {
    await daemon.close()
  }
})

function gate() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}
const entered = gate()
const release = gate()
const all = (daemon: Awaited<ReturnType<typeof testDaemon>>) => daemon.call<(ProcessInfo & { retryAt?: number; failures?: number[] })[]>('processes.list', { all: true })

it.each(['define', 'queued', 'archive', 'off'])('cancels a failed command’s pending retry: %s', async (how) => {
  events.length = 0
  const daemon = await testDaemon({ extensions: [processesExtension()] })
  try {
    const thread = (await daemon.thread()).id
    const target = { thread, name: 'dev', notify: 'never' }
    const { id } = await daemon.dispatch<ProcessInfo>('processes.start', { ...target, command: 'fail', restart: 'on-failure' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fail()
    await vi.waitFor(async () => expect((await all(daemon))[0]?.retryAt).toBeDefined())
    if (how === 'archive') await daemon.dispatch('thread.archive', { thread })
    else if (how === 'off') {
      await daemon.dispatch('settings.set', { key: 'extensions.processes', value: false })
      await daemon.dispatch('settings.set', { key: 'extensions.processes', value: true })
    } else {
      if (how === 'queued') {
        const define = Runner.prototype.define
        vi.spyOn(Runner.prototype, 'define').mockImplementationOnce(function (this: Runner, spec) {
          const pending = define.call(this, spec)
          vi.advanceTimersByTime(1100)
          return pending
        })
      }
      await daemon.dispatch('processes.define', { ...target, command: 'replacement', restart: how === 'queued' ? 'never' : 'on-failure' })
    }
    vi.advanceTimersByTime(1100)
    vi.useRealTimers()
    const [record] = await all(daemon)
    expect(record?.retryAt).toBeUndefined()
    if (how === 'define' || how === 'queued') {
      expect(record?.failures).toBeUndefined()
      await daemon.restart()
      expect((await all(daemon))[0]?.retryAt).toBeUndefined()
      expect(events).toEqual(['start fail'])
      await daemon.dispatch('processes.restart', { id })
      expect(events).toEqual(['start fail', 'start replacement'])
    } else expect(events).toEqual(['start fail'])
  } finally {
    vi.useRealTimers()
    vi.restoreAllMocks()
    await daemon.close()
  }
})

it('drains a reserved start before archive and rejects restarts until unarchive', async () => {
  events.length = 0
  const draining = gate()
  const daemon = await testDaemon({ extensions: [processesExtension()] })
  const drain = Runner.prototype.drain
  vi.spyOn(Runner.prototype, 'drain').mockImplementationOnce(function (this: Runner, matches) {
    const pending = drain.call(this, matches)
    draining.resolve()
    return pending
  })
  try {
    const thread = (await daemon.thread()).id
    const start = daemon.dispatch<ProcessInfo>('processes.start', { thread, command: 'blocked' })
    await entered.promise
    const archive = daemon.dispatch('thread.archive', { thread })
    await draining.promise
    release.resolve()
    const { id } = await start
    await archive
    expect(events).toEqual(['start blocked', 'stop blocked'])
    await expect(daemon.dispatch('processes.restart', { id })).rejects.toMatchObject({ kind: 'archived' })
    await daemon.dispatch('thread.unarchive', { thread })
    await daemon.dispatch('processes.restart', { id })
    await daemon.dispatch('processes.stop', { id })
  } finally { release.resolve(); vi.restoreAllMocks(); await daemon.close() }
})

it('keeps shared folder and handed-off jobs until their last thread is archived', async () => {
  events.length = 0
  const daemon = await testDaemon({ extensions: [processesExtension()] })
  try {
    const { id: thread, cwd } = await daemon.thread()
    await daemon.dispatch('processes.start', { folder: cwd, command: 'folder' })
    const { id } = await daemon.dispatch<ProcessInfo>('processes.start', { thread, command: 'mine' })
    const next = await daemon.dispatch<{ thread: string }>('thread.handoff', { thread })
    await daemon.dispatch('thread.archive', { thread })
    expect(events).toEqual(['start folder', 'start mine'])
    await daemon.dispatch('processes.restart', { id })
    expect(events.slice(2)).toEqual(['stop mine', 'start mine'])
    await vi.waitFor(async () => expect((await daemon.info(next.thread)).status.state).toBe('done'), { timeout: 10_000 })
    await daemon.dispatch('thread.archive', next)
    expect(events.slice(4).sort()).toEqual(['stop folder', 'stop mine'])
  } finally { await daemon.close() }
})

it('reopens admission after a veto, but not during post-veto cleanup', async () => {
  events.length = 0
  let veto = true
  const cleaning = gate()
  const done = gate()
  const later = defineDaemonExtension({
    name: 'later',
    setup(api) {
      api.thread({
        archiving() { if (veto) throw new Error('not yet') },
        async archived() { cleaning.resolve(); await done.promise },
      })
    },
  })
  const daemon = await testDaemon({ extensions: [processesExtension(), later] })
  try {
    const thread = (await daemon.thread()).id
    const spec = { thread, command: 'mine', name: 'server' }
    const { id } = await daemon.dispatch<ProcessInfo>('processes.define', spec)
    await expect(daemon.dispatch('thread.archive', { thread })).rejects.toThrow(/not yet/)
    await daemon.dispatch('processes.restart', { id })
    veto = false
    const archive = daemon.dispatch('thread.archive', { thread })
    await cleaning.promise
    await expect(daemon.dispatch('processes.restart', { id })).rejects.toMatchObject({ kind: 'archived' })
    await expect(daemon.dispatch('processes.start', spec)).rejects.toMatchObject({ kind: 'archived' })
    done.resolve()
    await archive
    expect(events).toEqual(['start mine', 'stop mine'])
  } finally { done.resolve(); await daemon.close() }
})

it('checks the expected run inside Stop queued behind a restart', async () => {
  events.length = 0
  const daemon = await testDaemon({ extensions: [processesExtension()] })
  const queued = vi.spyOn(Runner.prototype, 'stop')
  try {
    const { id } = await daemon.dispatch<ProcessInfo>('processes.start', { owner: { machine: true }, name: 'dev', command: 'gated' })
    const restart = daemon.dispatch('processes.restart', { id })
    await restarting.promise
    expect((await all(daemon))[0]?.run).toBe(1)
    const stop = daemon.dispatch<ProcessInfo>('processes.stop', { id, expectedRun: 1 })
    await vi.waitFor(() => expect(queued).toHaveBeenCalled())
    resumeRestart.resolve()
    await restart
    expect(await stop).toMatchObject({ run: 2, state: 'running' })
    expect(events).toEqual(['start gated', 'stop gated', 'start gated'])
  } finally {
    resumeRestart.resolve()
    queued.mockRestore()
    await daemon.close()
  }
})

it.each(['veto', 'success'])('holds admission between the drain and archive publication: %s', async outcome => {
  events.length = 0
  const deciding = gate(), decide = gate(), cleaning = gate(), finish = gate()
  // Worktrees runs before Processes in archived; a later archiving hook can still veto after the drain.
  const earlier = defineDaemonExtension({ name: 'earlier', setup(s) {
    s.thread({ async archived() { cleaning.resolve(); await finish.promise } })
  } })
  const later = defineDaemonExtension({ name: 'later', setup(s) {
    s.thread({ async archiving() {
      deciding.resolve()
      await decide.promise
      if (outcome === 'veto') throw new Error('not yet')
    } })
  } })
  const daemon = await testDaemon({ extensions: [earlier, processesExtension(), later] })
  const { id: thread, cwd: folder } = await daemon.thread()
  const mine = await daemon.dispatch<ProcessInfo>('processes.define', { thread, name: 'mine', command: 'mine' })
  const shared = await daemon.dispatch<ProcessInfo>('processes.define', { folder, name: 'shared', command: 'shared' })
  const archive = daemon.dispatch('thread.archive', { thread })
  const result = outcome === 'veto' ? expect(archive).rejects.toThrow(/not yet/) : archive
  const blocked = async () => {
    for (const { id } of [mine, shared]) await expect(daemon.dispatch('processes.restart', { id })).rejects.toMatchObject({ kind: 'archived' })
    for (const owner of [{ thread }, { folder }]) await expect(daemon.dispatch('processes.start', { owner, command: 'late' })).rejects.toMatchObject({ kind: 'archived' })
    expect(events).toEqual([])
  }
  try {
    await deciding.promise
    await blocked()
    decide.resolve()
    if (outcome === 'success') {
      await cleaning.promise
      await blocked()
      finish.resolve()
    }
    await result
    if (outcome === 'success') await blocked()
    else {
      await daemon.dispatch('processes.restart', { id: mine.id })
      await daemon.dispatch('processes.restart', { id: shared.id })
      expect(events).toEqual(['start mine', 'start shared'])
    }
  } finally {
    decide.resolve(); finish.resolve()
    await result
    await daemon.close()
  }
})

it('refuses restart before the drain without stopping the job, but another folder user can still start', async () => {
  events.length = 0
  const paused = gate(), release = gate()
  const earlier = defineDaemonExtension({ name: 'earlier', setup(s) {
    s.thread({ async archiving() { paused.resolve(); await release.promise; throw new Error('keep it') } })
  } })
  const daemon = await testDaemon({ extensions: [earlier, processesExtension()] })
  const { id: thread, cwd: folder } = await daemon.thread()
  await daemon.thread(undefined, { cwd: folder })
  const { id } = await daemon.dispatch<ProcessInfo>('processes.start', { thread, command: 'mine' })
  const refused = expect(daemon.dispatch('thread.archive', { thread })).rejects.toThrow(/keep it/)
  try {
    await paused.promise
    await expect(daemon.dispatch('processes.restart', { id })).rejects.toMatchObject({ kind: 'archived' })
    await daemon.dispatch('processes.start', { folder, command: 'shared' })
    expect(events).toEqual(['start mine', 'start shared'])
  } finally {
    release.resolve()
    await refused
    await daemon.close()
  }
})

it.each(['thread', 'folder', 'drained'])('rechecks a due retry after an earlier archive hook: %s', async kind => {
  events.length = 0
  const paused = gate(), release = gate()
  const earlier = defineDaemonExtension({ name: 'earlier', setup(s) {
    s.thread({ async archiving() {
      paused.resolve()
      await release.promise
      if (kind !== 'drained') throw new Error('keep it')
    } })
  } })
  const daemon = await testDaemon({ extensions: [earlier, processesExtension()] })
  const { id: thread, cwd: folder } = await daemon.thread()
  const owner = kind === 'folder' ? { folder } : { thread }
  const { id } = await daemon.dispatch<ProcessInfo>('processes.start', { owner, command: 'fail', restart: 'on-failure', notify: 'never' })
  try {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fail()
    await vi.waitFor(async () => expect((await all(daemon))[0]?.retryAt).toBeDefined())
    const archive = daemon.dispatch('thread.archive', { thread })
    const result = kind === 'drained' ? archive : expect(archive).rejects.toThrow(/keep it/)
    await paused.promise
    vi.advanceTimersByTime(1100)
    // Queued behind the due retry: it has encountered the reservation before we release it.
    await expect(daemon.dispatch('processes.restart', { id })).rejects.toMatchObject({ kind: 'archived' })
    expect(events).toEqual(['start fail'])
    release.resolve()
    await result
    if (kind === 'drained') {
      expect((await all(daemon))[0]?.retryAt).toBeUndefined()
      await daemon.dispatch('thread.unarchive', { thread })
      await daemon.dispatch('processes.stop', { id })
      expect(events).toEqual(['start fail'])
      return
    }
    await vi.waitFor(async () => expect((await all(daemon))[0]).toMatchObject({ state: 'running', run: 2 }))
    expect((await all(daemon))[0]?.retryAt).toBeUndefined()
    expect(events).toEqual(['start fail', 'start fail'])
  } finally { release.resolve(); vi.useRealTimers(); await daemon.close() }
})
