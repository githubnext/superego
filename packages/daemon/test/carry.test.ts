// Pages driven for another machine (away/carry.ts), against apps made up here: what's let go of when that machine's link
// goes at each point of attaching, and when the user takes the page.
import { expect, it, vi } from 'vitest'
import { PAGE_EVENTS, RpcPeer, type PageDrive } from '@superegotools/protocol'
import { createCarry } from '../src/away/carry.ts'
import type { Clients } from '../src/clients.ts'
import { DRIVE_TIMEOUT, Pages } from '../src/pages.ts'

/** An app that answers each `page.drive` as `answer` says, what it was asked kept. */
function app(answer: (drive: PageDrive) => unknown) {
  const asked: string[] = []
  const clients = { offering: () => [{ info: { id: 'app', label: 'mac', features: ['pages', 'page-machines'] }, call: async (_method: string, drive: PageDrive) => { asked.push(drive.op); return answer(drive) } }] } as unknown as Clients
  return { asked, clients }
}
/** Home's half of a link to a machine, and that machine's. */
function link() {
  const ends = {} as { home: RpcPeer; there: RpcPeer }
  ends.home = new RpcPeer((line) => { queueMicrotask(() => ends.there.receive(line)) })
  ends.there = new RpcPeer((line) => { queueMicrotask(() => ends.home.receive(line)) })
  return ends
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
const attach = { op: 'attach', session: 's1', thread: '1', pane: 'p' }
const page = { url: 'http://localhost/', title: 'Farm' }

it("lets go of a page whose machine's link went while it was being attached to", async () => {
  for (const at of ['find', 'attach'] as const) {
    let go!: () => void
    const held = new Promise<void>((resolve) => { go = resolve })
    const { asked, clients } = app(async (drive) => { if (drive.op === at) await held; return drive.op === 'find' ? { page: 'shown' } : drive.op === 'attach' ? page : null })
    const carry = createCarry(clients)
    const { home, there } = link()
    carry.serve('vm', home)
    there.call('page.drive', attach).catch(() => {})
    await settle()
    home.close()
    go()
    await settle()
    // Never attached to, or let go of once it was.
    expect(asked.lastIndexOf('detach'), at).toBeGreaterThanOrEqual(asked.lastIndexOf('attach'))
    expect(asked.includes('attach'), at).toBe(at === 'attach')
    expect(carry.event('app', { session: 's1', method: 'Page.loaded' })).toBe(false)
  }
})

it('is done with a page the user takes over once they hand it back', async () => {
  const { clients } = app((drive) => drive.op === 'find' ? { page: 'shown' } : page)
  const carry = createCarry(clients)
  const { home, there } = link()
  carry.serve('vm', home)
  const heard: string[] = []
  there.on('page.event', ({ method }: { method: string }) => { heard.push(method) })
  await there.call('page.drive', attach)
  expect(carry.event('app', { session: 's1', method: PAGE_EVENTS.takenOver })).toBe(true)
  await settle()
  expect(carry.event('app', { session: 's1', method: PAGE_EVENTS.handedBack })).toBe(true)
  await settle()
  expect(heard).toEqual([PAGE_EVENTS.takenOver, PAGE_EVENTS.handedBack])
  expect(carry.event('app', { session: 's1', method: 'Page.loaded' })).toBe(false)
})

it("hands a machine's page back only as every app here says so", async () => {
  let failing = false
  const { asked, clients } = app(() => { if (failing) throw new Error('gone'); return null })
  const { home, there } = link()
  createCarry(clients).serve('vm', home)
  const handBack = { op: 'handBack', thread: '1', pane: 'p' }
  expect(await there.call('page.drive', handBack)).toBeNull()
  expect(asked).toEqual(['handBack'])
  failing = true
  await expect(there.call('page.drive', handBack)).rejects.toThrow('gone')
  const none = link()
  createCarry({ offering: () => [] }).serve('vm', none.home)
  await expect(none.there.call('page.drive', handBack)).rejects.toMatchObject({ kind: 'no_page' })
})

it('lets go of a page an app attaches to after it was given up on', async () => {
  vi.useFakeTimers()
  try {
    let go!: () => void
    const held = new Promise<void>((resolve) => { go = resolve })
    const { asked, clients } = app(async (drive) => { if (drive.op !== 'attach') return null; await held; return page })
    const attached = new Pages(clients).attach({ thread: '1', pane: 'p' }).catch((error: { kind?: string }) => error.kind)
    await vi.advanceTimersByTimeAsync(DRIVE_TIMEOUT + 1)
    expect(await attached).toBe('timeout')
    expect(asked).toEqual(['attach'])
    go()
    await vi.advanceTimersByTimeAsync(1)
    expect(asked).toEqual(['attach', 'detach'])
  } finally { vi.useRealTimers() }
})
