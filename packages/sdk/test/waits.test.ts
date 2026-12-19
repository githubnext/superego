// superego/testing's waits: a thread waited out by its own notifications (`idle`, `waitFor`), and a live value by its
// changes (`Watched.until`): never a stale status passing for idle, across the lists a thread can be in, and failing
// with what they last saw.
import { afterEach, expect, it } from 'vitest'
import { defineDaemonExtension, defineExtension, defineTool, obj } from '../src/index.ts'
import { callTool, say, testDaemon, type TestDaemon } from '../src/testing.ts'

const open: TestDaemon[] = []
const keep = (daemon: TestDaemon) => { open.push(daemon); return daemon }
afterEach(async () => { for (const daemon of open.splice(0).reverse()) await daemon.close() })

/**
 * A tool that holds its run until the test lets it go (`waits.release`), the thread said to wait on the user meanwhile
 * if asked (`ask`); a hidden thread of its own (`waits.hidden`); and a value the test sets (`waits.count`).
 */
const waits = defineDaemonExtension({
  name: 'waits',
  setup(superego) {
    const held = new Map<string, () => void>()
    const asking = new Set<string>()
    const count = superego.value<number>('waits.count', 0)
    // The threads held now, for the test to let go of once there.
    const holding = superego.value<string[]>('waits.held', [])
    const hold = (thread: string | undefined) => new Promise<void>((resolve) => { held.set(thread!, resolve); holding.set([...held.keys()]) })
    superego.status((thread) => asking.has(thread) ? { kind: 'question', msg: 'Which one?' } : undefined)
    superego.method('waits.release', () => { for (const go of held.values()) go(); held.clear(); holding.set([]); return null })
    superego.method('waits.count', ({ to }) => { count.set(Number(to)); return null })
    superego.method('waits.hidden', async () => (await superego.threads.start({ hidden: true, title: 'hidden' })).id)
    superego.agent(defineExtension({ name: 'waits', tools: [
      defineTool({
        name: 'hold', description: 'Hold the run.', parameters: obj({}),
        async execute(_args, api) {
          await hold(superego.threads.of(api.conversationId))
          return { output: [{ type: 'text', text: 'Let go' }] }
        },
      }),
      defineTool({
        name: 'ask', description: 'Wait on the user.', parameters: obj({}),
        async execute(_args, api) {
          const thread = superego.threads.of(api.conversationId)!
          asking.add(thread)
          superego.invalidate()
          await hold(thread)
          asking.delete(thread)
          superego.invalidate()
          return { output: [{ type: 'text', text: 'Answered' }] }
        },
      }),
      defineTool({
        name: 'pause', description: 'Take a moment.', parameters: obj({}),
        async execute() {
          await new Promise((resolve) => setTimeout(resolve, 30))
          return { output: [{ type: 'text', text: 'Paused' }] }
        },
      }),
    ] }))
  },
})

it("waits out a message just sent: its run taking it from the queue is never read as idle from a status before it", async () => {
  const rounds = 5
  const daemon = keep(await testDaemon({ extensions: [waits], model: Array.from({ length: rounds }, (_, i) => [callTool('pause'), say(`Done ${i}.`)]).flat() }))
  const thread = await daemon.thread()
  for (let i = 0; i < rounds; i++) {
    // Sent by hand, waited out at once: no wait for its run to start first, as `send` has.
    await daemon.call('thread.send', { thread: thread.id, text: `go ${i}` })
    const info = await daemon.idle(thread)
    expect(info.status.state).toBe('done')
    expect(await daemon.transcript(thread)).toContain(`Done ${i}.`)
  }
})

it('waits out a message queued behind a run, not only the run', async () => {
  const daemon = keep(await testDaemon({ extensions: [waits], model: [callTool('hold'), say('First.'), say('Second.')] }))
  const thread = await daemon.thread()
  await daemon.call('thread.send', { thread: thread.id, text: 'first' })
  const held = await daemon.watch<string[]>('waits.held')
  await held.until((threads) => threads.includes(thread.id), 'its run held')
  await daemon.call('thread.send', { thread: thread.id, text: 'second', whenBusy: 'followUp' })
  const waited = daemon.idle(thread)
  await daemon.call('waits.release')
  expect((await waited).status.state).toBe('done')
  expect(await daemon.transcript(thread)).toContain('Second.')
})

it('ends a wait on a thread that waits on the user, mid-run, with what it asks', async () => {
  const daemon = keep(await testDaemon({ extensions: [waits], model: [callTool('ask'), say('Thanks.')] }))
  const thread = await daemon.thread()
  const asked = await daemon.send(thread, 'pick one')
  expect(asked.status).toMatchObject({ state: 'blocked', kind: 'question', msg: 'Which one?' })
  await daemon.call('waits.release')
  expect((await daemon.idle(thread)).status.state).toBe('done')
  expect(await daemon.transcript(thread)).toContain('Thanks.')
})

it('waits out a hidden thread, a snoozed one and an archived one', async () => {
  const daemon = keep(await testDaemon({ extensions: [waits], model: [say('Hidden.'), say('Snoozed.')] }))
  const hidden = await daemon.call<string>('waits.hidden')
  expect((await daemon.send(hidden, 'in no list')).hidden).toBe(true)
  expect(await daemon.transcript(hidden)).toContain('Hidden.')

  const snoozed = await daemon.thread(undefined, { title: 'snoozed' })
  await daemon.dispatch('thread.snooze', { thread: snoozed.id, until: Date.now() + 60 * 60_000 })
  await daemon.waitFor(snoozed, (info) => Boolean(info.snoozed), 'it snoozed')
  const ran = await daemon.send(snoozed, 'while away')
  expect(ran.status.state).toBe('done')
  expect(await daemon.transcript(snoozed)).toContain('Snoozed.')

  const archived = await daemon.thread(undefined, { title: 'archived' })
  await daemon.dispatch('thread.archive', { thread: archived.id })
  const away = await daemon.waitFor(archived, (info) => Boolean(info.archived), 'it archived')
  expect((await daemon.idle(archived)).id).toBe(away.id)
  // Brought back, it's found again in the list it's in now.
  await daemon.dispatch('thread.unarchive', { thread: archived.id })
  expect((await daemon.waitFor(archived, (info) => !info.archived, 'it back')).title).toBe('archived')
})

it('waits for a thread to change, by what it changes, and says what it last saw when it times out', async () => {
  const daemon = keep(await testDaemon({ model: [say('Hello.')] }))
  const thread = await daemon.thread(undefined, { title: 'before' })
  const renamed = daemon.waitFor(thread, (info) => info.title === 'after', 'its new title')
  await daemon.dispatch('thread.rename', { thread: thread.id, title: 'after' })
  expect((await renamed).title).toBe('after')
  // A check reading more than its info: tried as its transcript changes.
  const told = daemon.waitFor(thread, async () => (await daemon.transcript(thread)).includes('Hello.'), 'its answer')
  await daemon.call('thread.send', { thread: thread.id, text: 'hi' })
  expect((await told).id).toBe(thread.id)
  await expect(daemon.waitFor(thread, (info) => info.title === 'never', 'a title it never gets', 200))
    .rejects.toThrow(new RegExp(`^Timed out waiting for a title it never gets on thread ${thread.id}: last saw status (idle|done).*"title":"after"`))
  await expect(daemon.waitFor('nothing', () => true, 'a thread that isn\'t', 200)).rejects.toThrow(/No thread nothing/)
})

it('waits on a live value as it changes, across a restart, and says what it last saw', async () => {
  const daemon = keep(await testDaemon({ extensions: [waits] }))
  const count = await daemon.watch<number>('waits.count')
  const three = count.until((n) => n === 3, 'three')
  for (const n of [1, 2, 3]) await daemon.call('waits.count', { to: n })
  expect(await three).toBe(3)
  await daemon.restart()
  // The restarted daemon's value starts over, and is followed on.
  expect(await count.until((n) => n === 0, 'the new value')).toBe(0)
  const five = count.until((n) => n === 5, 'five')
  await daemon.call('waits.count', { to: 5 })
  expect(await five).toBe(5)
  await expect(count.until((n) => n === 9, 'nine', 200)).rejects.toThrow('Timed out waiting for nine: last saw 5')
  await count.stop()
})
