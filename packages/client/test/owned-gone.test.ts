// A machine deleted at its provider while it sleeps, its owner as the real one is: starting it throws what the provider
// said, stopping what isn't there succeeds, and only `look` knows it's gone. Whatever's asked of it next finds that out.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RpcError } from '@superegotools/protocol'
import { box, home, linked, SHORT, talk, until, workspace, type Workspace } from './owned-machines.ts'

let w: Workspace
beforeEach(async () => { w = await workspace(); for (const say of ['error', 'warn'] as const) vi.spyOn(console, say).mockImplementation(() => {}) })
afterEach(async () => { await w.end(); vi.restoreAllMocks() })

/** Asleep with a conversation, and deleted at its provider; one thread's own with `its`. */
async function deleted({ its = false } = {}) {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  const thread = await talk(h, id, 'Remember this')
  if (its) h.away.store.transaction(() => h.away.machines.change(id, { thread }))
  await h.away.sleep('vms', id)
  await until(() => h.state(id) === 'asleep' && !h.entry(id).sleep?.pausing, 'it asleep')
  const vanish = () => {
    b.gone = true
    b.owner.start = async () => { throw new RpcError('gone', 'The VM is gone') }
    b.owner.stop = async () => {}
    b.asked.length = 0
  }
  return { b, h, id, thread, vanish }
}
type Deleted = Awaited<ReturnType<typeof deleted>>
const kept = ({ h }: Pick<Deleted, 'h'>) => h.away.copies.threads('')
const left = async (d: Pick<Deleted, 'h' | 'id'>) => {
  await until(() => !d.h.entry(d.id), 'it off the list')
  expect(kept(d)).toMatchObject([{ title: 'Remember this', archived: true, copy: { ended: { title: 'The VM is gone' } } }])
}

it('lets go of it as it is written to, and gives the message back with the conversation', async () => {
  const d = await deleted()
  d.vanish()
  await d.h.call(d.id, 'thread.send', { thread: d.thread, text: 'Still there?', requestId: 'm1' })
  await left(d)
  expect(d.h.away.queue.all()).toMatchObject({ [`local/${kept(d)[0]!.id}`]: [{ id: 'm1', text: 'Still there?', failed: 'The VM is gone' }] })
})

it('says so to a wake, a refresh, and whoever needs it up', async () => {
  for (const how of ['wake', 'refresh', 'up'] as const) {
    const d = await deleted()
    d.vanish()
    const asked = how === 'wake' ? d.h.away.machines.wake(d.id) : how === 'refresh' ? d.h.away.refresh('vms', d.id) : d.h.away.machines.exclusive(d.id, (at) => at.up())
    await expect(asked, how).rejects.toMatchObject({ kind: 'gone' })
    await left(d)
    await w.end()
    w = await workspace()
  }
})

it('fails a thread started on it, saying why', async () => {
  const d = await deleted()
  d.vanish()
  const { id: start } = await d.h.away.local.starts.start({ place: d.id, cwd: w.dir, prompt: 'Count the seeds' })
  await until(() => d.h.away.local.jobs.get(start)?.state === 'failed', 'it to fail')
  expect(d.h.away.local.jobs.get(start)).toMatchObject({ detail: 'The VM is gone' })
  await left(d)
})

it('ends its archive, and its deletion, with nothing left to delete', async () => {
  for (const its of [true, false]) {
    const d = await deleted({ its })
    d.vanish()
    await d.h.away.machines.remove(d.id, its ? d.thread : null)
    await left(d)
    await until(() => d.h.away.store.all('SELECT * FROM jobs').length === 0, 'its job over')
    expect(d.h.away.store.all('SELECT * FROM archives')).toEqual([])
    await w.end()
    w = await workspace()
  }
})

it('ends an archive whose last look had stopped it, too', async () => {
  const d = await deleted({ its: true })
  await d.h.away.machines.wake(d.id)
  d.b.owner.archive = async () => ({ print: 'p', checkouts: [], ended: { title: 'Done' } })
  d.b.owner.print = async () => { await d.b.stop(); d.vanish(); throw new Error('Cubicle answered 404') }
  await d.h.away.machines.remove(d.id, d.thread)
  await left(d)
  await until(() => d.h.away.store.all('SELECT * FROM archives').length === 0, 'its archive over')
})

it('is found gone when a stop that failed is looked into', async () => {
  const b = await box(w)
  const h = await home(w, b.owner)
  const id = await linked(h, b)
  await talk(h, id, 'Remember this')
  b.owner.stop = async () => { await b.stop(); b.gone = true; throw new Error('Cubicle answered 404') }
  await h.away.sleep('vms', id)
  await left({ h, id })
})

it('says so with nobody writing: looked at as home starts, and now and then while it sleeps, reached for by neither', async () => {
  const d = await deleted()
  await d.h.close()
  d.vanish()
  const h = await home(w, d.b.owner)
  await left({ h, id: d.id })
  expect(d.b.asked).toEqual(['look'])

  await w.end()
  w = await workspace()
  const b = await box(w)
  const again = await home(w, b.owner, { ...SHORT, check: 50 })
  const id = await linked(again, b)
  await talk(again, id, 'Remember this')
  await again.away.sleep('vms', id)
  await until(() => !b.running)
  const transports = b.transports().length
  // One that's there sleeps on, and one whose provider can't say isn't taken for gone.
  const look = b.owner.look
  b.owner.look = async () => { throw new Error('offline') }
  await new Promise((resolve) => setTimeout(resolve, 150))
  expect(again.state(id)).toBe('asleep')
  b.owner.look = look
  b.gone = true
  await left({ h: again, id })
  expect(b.transports()).toHaveLength(transports)
})
