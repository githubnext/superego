import { expect, it, vi } from 'vitest'
import { createModels } from '@earendil-works/pi-ai'
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context'
import { createRegistry, defineExtension, Harness, MemoryStorage } from '@earendil-works/pi-durable'
import { turnTask, type TurnHost } from '../src/turn.ts'

it.each([false, true])('Stop during take closes only a new Claude process (reused: %s)', async (reused) => {
  let taking!: () => void
  const taken = new Promise<void>((resolve) => { taking = resolve })
  let stopped!: () => void
  const abort = new Promise<void>((resolve) => { stopped = resolve })
  const process = { attach: vi.fn(), close: vi.fn(), send: vi.fn() }
  const host = {
    executable: async () => '/unused', env: () => ({}), sources: async () => [],
    threadOf: () => '1', options: () => ({}), rules: () => [],
    place: async (_thread: string, signal: AbortSignal) => {
      signal.addEventListener('abort', stopped)
      return () => {}
    },
    processes: { take: async () => { taking(); await abort; return { process, reused } } },
  } as unknown as TurnHost
  const registry = createRegistry()
  registry.install(defineExtension({ name: 'test', tasks: [turnTask('test.turn', host)] }))
  const harness = await Harness.open(new MemoryStorage(), { registry, models: createModels({ credentials: { get: async () => undefined } as never }) }, ctx)
  harness.resume()
  try {
    const conversation = await harness.createConversation({ ownership: { kind: 'ownerless' }, agent: { runner: 'test.turn' } }, ctx)
    await conversation.submit({ type: 'input', content: 'hello' }, ctx)
    await taken
    await conversation.abort(ctx)
    expect(process.attach).not.toHaveBeenCalled()
    expect(process.send).not.toHaveBeenCalled()
    expect(process.close).toHaveBeenCalledTimes(reused ? 0 : 1)
  } finally { await harness.close(ctx) }
})
