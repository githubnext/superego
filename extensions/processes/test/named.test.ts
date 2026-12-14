import { expect, it, vi } from 'vitest'
import { testDaemon } from '@superegotools/sdk/testing'
import { processesExtension } from '../src/daemon.ts'
import type { ProcessInfo } from '../src/shared.ts'

// Exercise concurrent daemon actions without leaving real children behind on a regression.
const events: string[] = []
vi.mock('../src/spawn.ts', () => ({
  startDetached({ command }: { command: string }) {
    events.push(`start ${command}`)
    let stop!: () => void
    const exited = new Promise((resolve) => {
      stop = () => { events.push(`stop ${command}`); resolve({ code: 0, stopped: true }) }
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
