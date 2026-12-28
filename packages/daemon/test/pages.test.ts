// The daemon's side of driving a page: the one rule it keeps itself (files go into a page only from the thread's
// folder), and the user's answer about a site passed on to every app showing pages here.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { PAGE_EVENTS, RpcError, type PageDrive } from '@superegotools/protocol'
import type { Clients } from '../src/clients.ts'
import { DRIVE_TIMEOUT, Pages, type PageTaken } from '../src/pages.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

/** Apps here showing pages, each hearing `page.drive`. */
function apps(count = 1) {
  const heard: PageDrive[][] = Array.from({ length: count }, () => [])
  const clients = {
    offering: () => heard.map((list, i) => ({
      info: { id: `app${i}`, label: 'mac', activeAt: i },
      async call(_method: string, drive: PageDrive) {
        list.push(drive)
        return drive.op === 'attach' ? { url: 'http://localhost:5173/', title: 'Ledger' } : drive.op === 'site' ? { site: 'github.com', allowed: false } : {}
      },
    })),
  } as unknown as Clients
  return { clients, heard }
}

it('puts into a page only files in the thread\'s folder, as their real paths', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pages-'))
  dirs.push(root)
  const folder = join(root, 'project')
  mkdirSync(folder)
  writeFileSync(join(folder, 'report.csv'), 'a,b\n')
  writeFileSync(join(root, 'secret.txt'), 'x')
  symlinkSync(join(root, 'secret.txt'), join(folder, 'link.txt'))
  const { clients, heard } = apps()
  const pages = new Pages(clients, { folderOf: async () => folder })
  const session = await pages.attach({ thread: 't1', pane: 'p1' })
  await session.send('DOM.setFileInputFiles', { files: ['report.csv'], backendNodeId: 5 })
  const sent = heard[0]!.at(-1) as Extract<PageDrive, { op: 'send' }>
  expect(sent.params).toEqual({ files: [join(await realpath(folder), 'report.csv')], backendNodeId: 5 })
  for (const file of ['../secret.txt', join(root, 'secret.txt'), 'link.txt', '/etc/passwd']) {
    await expect(session.send('DOM.setFileInputFiles', { files: [file], backendNodeId: 5 }), file).rejects.toMatchObject({ kind: 'not_allowed' })
  }
  await expect(session.send('DOM.setFileInputFiles', { files: ['missing.csv'], backendNodeId: 5 })).rejects.toMatchObject({ kind: 'not_found' })
  await expect(session.send('DOM.setFileInputFiles', { files: [], backendNodeId: 5 })).rejects.toMatchObject({ kind: 'invalid_params' })
  expect(heard[0]!.filter((d) => d.op === 'send')).toHaveLength(1)
})

it("tells every app showing pages here the user's answer about a site, for the thread, and asks them all whether it's allowed", async () => {
  const { clients, heard } = apps(2)
  const pages = new Pages(clients)
  expect(await pages.site('t1', 'https://github.com/x')).toEqual({ site: 'github.com', allowed: false })
  expect(heard.map((list) => list.filter((d) => d.op === 'site').length)).toEqual([1, 1])
  await pages.allow('t1', 'github.com')
  expect(heard.map((list) => list.filter((d) => d.op === 'allow'))).toEqual([[{ op: 'allow', thread: 't1', site: 'github.com' }], [{ op: 'allow', thread: 't1', site: 'github.com' }]])
})

it("says a site is allowed only where every app that may attach says so (each keeps its user's always)", async () => {
  const app = (id: string, allowed: boolean) => ({ info: { id, label: id, activeAt: 0 }, call: async () => ({ site: 'github.com', allowed }) })
  const both = (a: boolean, b: boolean) => new Pages({ offering: () => [app('mac', a), app('mini', b)] } as unknown as Clients)
  expect(await both(true, false).site('t1', 'https://github.com/')).toEqual({ site: 'github.com', allowed: false })
  expect(await both(false, true).site('t1', 'https://github.com/')).toEqual({ site: 'github.com', allowed: false })
  expect(await both(true, true).site('t1', 'https://github.com/')).toEqual({ site: 'github.com', allowed: true })
})

it('says there is no app to ask, with none here', async () => {
  const pages = new Pages({ offering: () => [] } as unknown as Clients)
  await expect(pages.site('t1', 'https://github.com/')).rejects.toMatchObject({ kind: 'no_page' })
  await expect(pages.allow('t1', 'github.com')).rejects.toMatchObject({ kind: 'no_page' })
})

/** An app at `label`, answering `handBack` as `had` says; what it was asked kept. */
const holder = (label: string, had: () => unknown, features = ['pages', 'page-holds']) => {
  const asked: PageDrive[] = []
  return { asked, info: { id: label, label, activeAt: 0, features }, async call(_method: string, drive: PageDrive) { asked.push(drive); return drive.op === 'handBack' ? had() : null } }
}
const asleep = () => new Promise(() => {})
const over = (...list: ReturnType<typeof holder>[]) => new Pages({ offering: () => list, get: (id: string) => list.find((app) => app.info.id === id)?.info } as unknown as Clients)
const handBacks = ({ asked }: ReturnType<typeof holder>) => asked.filter((d) => d.op === 'handBack')

it('hands a page back as the app that has it says so, never waiting on another; not known, asks those that never said', async () => {
  const mac = holder('mac', () => true), mini = holder('mini', asleep)
  const pages = over(mini, mac)
  // Known to have it: it alone is asked.
  pages.event('mac', { session: 's1', method: PAGE_EVENTS.takenOver, params: { machine: 'local', thread: 't1', pane: 'p1' } })
  expect(await pages.handBack('t1', 'p1')).toBe(true)
  expect(handBacks(mac)).toEqual([{ op: 'handBack', thread: 't1', pane: 'p1' }])
  expect(handBacks(mini)).toEqual([])
  // Neither said yet: the one that had it answers for it.
  expect(await over(holder('mini', asleep), holder('mac', () => true)).handBack('t1', 'p1')).toBe(true)
  // Both said what they have, and not this: nobody's here, asked of none.
  const knows = over(mini)
  knows.event('mini', { session: '', method: PAGE_EVENTS.held, params: { machine: 'local' } })
  expect(await knows.handBack('t1', 'p1')).toBe(false)
  expect(handBacks(mini)).toEqual([])
  expect(await over(holder('mac', () => false), holder('old', () => null, ['pages'])).handBack('t1', 'p1')).toBe(false)
  // Where one that may have it fails, or none is here, it isn't known.
  await expect(over(holder('mac', () => false), holder('mini', () => { throw new Error('stuck') })).handBack('t1', 'p1')).rejects.toThrow('stuck')
  await expect(over().handBack('t1', 'p1')).rejects.toMatchObject({ kind: 'no_page' })
})

it("doesn't take another app's word, nor one's sleep, for the app that has the page", async () => {
  vi.useFakeTimers()
  try {
    const mac = holder('mac', asleep), pages = over(mac, holder('mini', () => true))
    pages.event('mac', { session: 's1', method: PAGE_EVENTS.takenOver, params: { machine: 'local', thread: 't1', pane: 'p1' } })
    const handed = pages.handBack('t1', 'p1').catch((error: RpcError) => error.kind)
    await vi.advanceTimersByTimeAsync(DRIVE_TIMEOUT)
    expect(await handed).toBe('timeout')
  } finally { vi.useRealTimers() }
})

it('tells who has the page as the apps say: taken, handed back once and from that app alone, not known as it goes', async () => {
  const { clients, heard } = apps()
  Object.assign(clients, { get: () => ({ label: 'mac' }) })
  const pages = new Pages(clients)
  const told: PageTaken[] = []
  pages.onTaken((now) => told.push(now))
  const session = await pages.attach({ thread: 't1', pane: 'p1' })
  const { session: id } = heard[0]!.find((d) => d.op === 'attach') as Extract<PageDrive, { op: 'attach' }>
  const page = { host: 'mac', thread: 't1', pane: 'p1' }
  pages.event('app0', { session: id, method: PAGE_EVENTS.takenOver })
  expect(session.signal.reason).toMatchObject({ kind: 'taken_over' })
  await expect(session.send('Page.reload')).rejects.toMatchObject({ kind: 'taken_over' })
  pages.event('app1', { session: id, method: PAGE_EVENTS.handedBack })
  expect(told).toEqual([{ state: 'taken', ...page }])
  pages.event('app0', { session: id, method: PAGE_EVENTS.handedBack })
  pages.event('app0', { session: id, method: PAGE_EVENTS.handedBack })
  expect(told.slice(1)).toEqual([{ state: 'handedBack', ...page }])
  // Its app goes with one of theirs, and is back on another connection, saying it still is; closed there.
  told.length = 0
  const again = { session: 's2', method: PAGE_EVENTS.takenOver, params: { machine: 'local', thread: 't1', pane: 'p1' } }
  pages.event('app0', again)
  pages.gone('app0')
  pages.event('app2', again)
  pages.event('app2', { session: '', method: PAGE_EVENTS.held, params: { machine: 'local' } })
  pages.gone('app0')
  pages.event('app2', { session: 's2', method: PAGE_EVENTS.detached, params: { reason: 'The page closed.' } })
  expect(told).toEqual([{ state: 'taken', ...page }, { state: 'away', ...page }, { state: 'taken', ...page }, { state: 'known', host: 'mac', pages: [{ thread: 't1', pane: 'p1' }] }, { state: 'closed', ...page }])
})

it('asks an app which pages the user has as it connects, and as it refuses one they have; never one too old to say', async () => {
  const mac = holder('mac', () => true), old = holder('old', () => null, ['pages'])
  mac.call = async (_method, drive) => { mac.asked.push(drive); if (drive.op === 'attach') throw new RpcError('taken_over', 'The user took over the page.'); return { page: 'shown' } }
  const pages = over(mac, old)
  pages.appeared('mac')
  pages.appeared('old')
  expect(mac.asked).toEqual([{ op: 'held' }])
  await expect(pages.attach({ thread: 't1', pane: 'p1' })).rejects.toMatchObject({ kind: 'taken_over' })
  expect(mac.asked.map((d) => d.op)).toEqual(['held', 'find', 'attach', 'held'])
  expect(old.asked.map((d) => d.op)).toEqual(['find'])
})

it("opens a pane's page of another thread's folder (a lane's worktree) from that folder", async () => {
  const asked: PageDrive[] = []
  const host = { info: { id: 'mac', label: 'mac', activeAt: 1 }, async call(_method: string, drive: PageDrive) { asked.push(drive); return drive.op === 'find' ? { page: 'none' } : { url: 'x', title: 'Mock', unseen: true } } }
  const pages = new Pages({ offering: () => [host] } as unknown as Clients, { paneOf: async () => ({ id: 'p1', kind: 'browser', params: { path: 'mock/index.html', thread: 'lane' } }) as never })
  await pages.attach({ thread: 'lead', pane: 'p1' })
  expect(asked.find((d) => d.op === 'attach')).toMatchObject({ thread: 'lead', open: { path: 'mock/index.html', thread: 'lane' } })
})

it('uses the app that shows the pane, on any computer, before the most recently active; the pane\'s address to open it', async () => {
  const asked: { app: string; drive: PageDrive }[] = []
  const app = (id: string, label: string, activeAt: number, page: string, extra: Partial<{ from: string; elsewhere: boolean }> = {}) => ({
    info: { id, label, activeAt, ...extra },
    async call(_method: string, drive: PageDrive) {
      asked.push({ app: id, drive })
      if (drive.op === 'find') return { page }
      if (drive.op === 'attach') return { url: 'http://localhost:5173/', title: 'Ledger', ...(page === 'none' ? { unseen: true } : {}) }
      return {}
    },
  })
  let list = [app('mac', 'mac', 3, 'none'), app('laptop', 'laptop', 2, 'shown', { elsewhere: true }), app('shell', 'workbox', 9, 'shown', { from: 't9' })]
  const clients = { offering: () => list } as unknown as Clients
  const pages = new Pages(clients, { paneOf: async () => ({ id: 'p1', kind: 'browser', params: { url: 'http://localhost:5173/' } }) as never })
  const session = await pages.attach({ thread: 't1', pane: 'p1' })
  // The laptop shows it: used, though the Mac was active more recently. Never an agent's shell, which isn't asked.
  expect(session.host).toBe('laptop')
  expect(session.unseen).toBe(false)
  expect(asked.filter((a) => a.drive.op === 'attach').map((a) => a.app)).toEqual(['laptop'])
  expect(asked.some((a) => a.app === 'shell')).toBe(false)
  expect(asked.find((a) => a.drive.op === 'attach')?.drive).toMatchObject({ open: { url: 'http://localhost:5173/' } })
  // None shows it: the most recently active opens it, where no window shows it, until one does.
  asked.length = 0
  list = [app('mac', 'mac', 3, 'none'), app('laptop', 'laptop', 2, 'none')]
  const unseen = await pages.attach({ thread: 't1', pane: 'p1' })
  expect(unseen.host).toBe('mac')
  expect(unseen.unseen).toBe(true)
  const attached = asked.find((a) => a.drive.op === 'attach')!.drive as Extract<PageDrive, { op: 'attach' }>
  // Its listeners hear it with the session already saying so.
  let heard: boolean | undefined
  unseen.on(PAGE_EVENTS.seen, () => { heard = unseen.unseen })
  pages.event('mac', { session: attached.session, method: PAGE_EVENTS.seen, params: { unseen: false } })
  expect(heard).toBe(false)
  expect(unseen.unseen).toBe(false)
})

it("takes a still through the most recently active app that offers it, and says there's none without one", async () => {
  const asked: [string, unknown][] = []
  const app = (id: string) => ({
    info: { id, label: id, activeAt: 0 },
    async call(_method: string, drive: PageDrive) { asked.push([id, drive]); return { data: 'iVBO', mimeType: 'image/png', width: 1280, height: 800, url: (drive as { url: string }).url } },
  })
  const offered: string[] = []
  const pages = new Pages({ offering: (feature: string) => { offered.push(feature); return [app('mac'), app('mini')] } } as unknown as Clients)
  expect(await pages.capture('t1', { url: 'http://localhost:5173/', width: 1280, height: 800, scheme: 'dark' })).toMatchObject({ data: 'iVBO', url: 'http://localhost:5173/' })
  expect(offered).toEqual(['page-capture'])
  expect(asked).toEqual([['mac', { op: 'capture', thread: 't1', url: 'http://localhost:5173/', width: 1280, height: 800, scheme: 'dark' }]])
  const none = new Pages({ offering: () => [] } as unknown as Clients)
  await expect(none.capture('t1', { url: 'http://localhost:5173/', width: 10, height: 10 })).rejects.toMatchObject({ kind: 'no_page' })
})
