import { afterEach, expect, it, vi } from 'vitest'
import { defineApp } from '@superegotools/protocol'

vi.mock('electron', () => ({ BrowserWindow: class {}, dialog: {} }))
vi.mock('@superegotools/client', async (original) => ({
  ...await original<typeof import('@superegotools/client')>(),
  Link: class {
    state = 'connected'
    hello = { client: 'one' }
    constructor(options: { onEvent(method: string, params: unknown): void }) { emit = options.onEvent }
    entry() { return { id: 'local', state: this.state, problems: ['existing'] } }
    start() {}
    stop() {}
    call(method: string) { return method === 'machines.watch' ? Promise.resolve({ sub: 'm', value: [] }) : method === 'threads.watch' ? threads() : auth() }
  },
  MachineStore: class { hereColour() {} },
  MachineLinks: class { entries() { return [] } list() { return [] } },
  UiAllowStore: class { onChange() {} watch() {} },
}))
const { createMachines } = await import('../src/main/machines.ts')
let emit: (method: string, params: unknown) => void
const working = { id: '1', status: { state: 'working' } }
const threads = vi.fn(async () => ({ sub: 't', value: [working] }))
const auth = vi.fn(async () => ({ sub: 'a', value: [] }))
function connect() {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const machines = createMachines({
    app: defineApp({ name: 'Superego', id: 'superego', bundleId: 'com.example.superego' }), dataDir: '/unused', headless: true,
    broadcast() {}, onEvent() {}, changed() {}, connection() {}, threads() {}, rejected() {},
  })
  machines.restartLocal()
  emit('$connection', { state: 'connected' })
  return machines
}
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); vi.restoreAllMocks() })

it('retries only the failed watch on the same connection, even as features change', async () => {
  threads.mockRejectedValueOnce(new Error('mount failed'))
  const machines = connect()
  await vi.advanceTimersByTimeAsync(0)
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('local'), expect.any(Error))
  const problems = machines.entries()[0]?.problems
  emit('$machines', { features: ['new'] })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(machines.working('local')).toEqual([working])
  expect(threads).toHaveBeenCalledTimes(2)
  expect(auth).toHaveBeenCalledTimes(1)
  expect(problems).toEqual(['existing', expect.stringContaining('mount failed')])
  expect(machines.entries()[0]?.problems).toEqual(['existing'])
  emit('threads.changed', { sub: 't', value: [] })
  expect(machines.working('local')).toEqual([])
  machines.stop()
})

it('backs off failed auth watches independently and cancels on disconnect', async () => {
  auth.mockRejectedValueOnce(new Error('busy')).mockRejectedValueOnce(new Error('busy'))
  const machines = connect()
  await vi.advanceTimersByTimeAsync(2999)
  expect(auth).toHaveBeenCalledTimes(2)
  expect(threads).toHaveBeenCalledTimes(1)
  emit('$connection', { state: 'disconnected' })
  expect(vi.getTimerCount()).toBe(0)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(auth).toHaveBeenCalledTimes(2)
  machines.stop()
})

it('ignores an old connection’s late failure after reconnecting', async () => {
  let fail!: (error: Error) => void
  threads.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
  const machines = connect()
  emit('$connection', { state: 'disconnected' })
  emit('$connection', { state: 'connected' })
  fail(new Error('old'))
  await vi.advanceTimersByTimeAsync(60_000)
  expect(threads).toHaveBeenCalledTimes(2)
  expect(machines.working('local')).toEqual([working])
  expect(console.error).not.toHaveBeenCalled()
  machines.stop()
})
