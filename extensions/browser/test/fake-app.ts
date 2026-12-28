// An app that shows pages, as the browser's daemon half asks it (`page.drive`), for its tests.
import { PAGE_EVENTS, PROTOCOL_VERSION, RpcError, siteOf, type Json, type PageDrive } from '@superegotools/protocol'
import type { testDaemon } from '@superegotools/sdk/testing'

export type Result = { role?: string; isError?: boolean }

/**
 * An app that shows pages (`page.drive`): one page per pane, at `pages[pane]`, of the sites allowed. On this computer, or
 * `label`; connecting with the user having `taken`'s panes (their threads); `asleep`, it never answers.
 */
export async function fakeApp(daemon: Awaited<ReturnType<typeof testDaemon>>, options: { from?: string; files?: boolean; hang?: string; stills?: boolean; label?: string; taken?: [pane: string, thread: string][]; asleep?: boolean } = {}) {
  const { peer, close } = await daemon.connect()
  const allowed = new Map<string, Set<string>>()
  const always = new Set<string>()
  /** The panes whose page the user has, and their threads; the sessions they took them from, and those holding one now. */
  const taken = new Map<string, string>(options.taken)
  const sessions = new Map<string, string>()
  /** How a hand-back, or any command to the page, fails, when it does. */
  const failing: { handBack?: RpcError; send?: RpcError } = {}
  const event = (pane: string, method: string, params?: Json) => { if (sessions.has(pane)) peer.notify('page.event', { session: sessions.get(pane)!, method, ...(params ? { params } : {}) }) }
  const drives: PageDrive[] = []
  const urls = new Map<string, string>()
  /** Files put into the page, and those the user let go there (by site), each once. */
  const uploaded: string[][] = []
  const uploads: string[] = []
  const may = (thread: string, url: string) => { const site = siteOf(url); return !site || always.has(site) || Boolean(allowed.get(thread)?.has(site)) }
  peer.handle('page.drive', async (drive: PageDrive) => {
    drives.push(drive)
    if (options.asleep) return new Promise(() => {})
    switch (drive.op) {
      case 'find': return { page: urls.has(drive.pane) ? 'shown' : 'none' }
      case 'held':
        for (const [pane, thread] of taken) {
          if (!sessions.has(pane)) sessions.set(pane, `taken ${pane}`)
          event(pane, PAGE_EVENTS.takenOver, { machine: 'local', thread, pane })
        }
        peer.notify('page.event', { session: '', method: PAGE_EVENTS.held, params: { machine: 'local' } })
        return null
      case 'site': { const site = siteOf(drive.url); return { ...(site ? { site } : {}), allowed: may(drive.thread, drive.url) } }
      case 'allow':
        allowed.set(drive.thread, new Set([...allowed.get(drive.thread) ?? [], drive.site]))
        return null
      case 'handBack': {
        if (failing.handBack) throw failing.handBack
        let had = false
        for (const [pane, thread] of taken) {
          if (thread !== drive.thread || (drive.pane && drive.pane !== pane)) continue
          taken.delete(pane)
          had = true
          event(pane, PAGE_EVENTS.handedBack)
        }
        return had
      }
      case 'attach': {
        if (taken.has(drive.pane)) throw new RpcError('taken_over', 'The user took over the page.')
        const url = urls.get(drive.pane) ?? ''
        if (!may(drive.thread, url)) throw new RpcError('site_not_allowed', `The page is on ${siteOf(url)}, which the user hasn't let the agent use in this thread.`, { data: { site: siteOf(url)! } })
        sessions.set(drive.pane, drive.session)
        return { url, title: 'Ledger' }
      }
      case 'upload': uploads.push(`${drive.site}\n${drive.files.join('\n')}`); return null
      case 'frames': return []
      case 'send': {
        if (failing.send) throw failing.send
        if (drive.method === options.hang) return new Promise(() => {})
        if (options.files && drive.method === 'DOM.describeNode') return { node: { nodeName: 'INPUT', attributes: ['type', 'file'] } }
        if (drive.method === 'DOM.setFileInputFiles') {
          const files = (drive.params as { files: string[] }).files
          const url = [...urls.values()].at(-1) ?? ''
          const site = siteOf(url)
          if (site) {
            const index = uploads.indexOf(`${site}\n${files.join('\n')}`)
            if (index < 0) throw new RpcError('upload_not_allowed', `Files go into a page on ${site} only once the user says so, each time.`, { data: { site, files } })
            uploads.splice(index, 1)
          }
          uploaded.push(files)
          return {}
        }
        if (drive.method === 'Accessibility.getFullAXTree') return { nodes: [{ nodeId: 'r', role: { value: 'RootWebArea' }, childIds: ['h'] }, { nodeId: 'h', parentId: 'r', role: { value: 'heading' }, name: { value: 'Issues' }, backendDOMNodeId: 4 }] }
        if (drive.method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', url: 'https://github.com/' } } }
        if (drive.method === 'Page.createIsolatedWorld') return { executionContextId: 7 }
        if (drive.method === 'Page.getLayoutMetrics') return { cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 800, clientHeight: 600 } }
        if (drive.method === 'Page.captureScreenshot' && options.stills) return { data: Buffer.from('still').toString('base64') }
        if (drive.method === 'Page.captureScreenshot') throw new RpcError('not_allowed', 'No stills here.')
        return {}
      }
      default: return null
    }
  })
  await peer.call('hello', { client: 'superego-app', version: PROTOCOL_VERSION, features: ['pages', 'page-holds'], ...(options.label ? { label: options.label } : {}), ...(options.from ? { from: options.from } : {}) })
  /** The user takes `pane`'s page over: its session hears it. */
  const take = (thread: string, pane: string) => { taken.set(pane, thread); event(pane, PAGE_EVENTS.takenOver, { machine: 'local', thread, pane }) }
  return { peer, close, drives, urls, allowed, always, taken, uploaded, take, event, failing }
}

/** What each of a thread's tool calls came to. */
export const results = async (daemon: Awaited<ReturnType<typeof testDaemon>>, thread: string) =>
  (JSON.parse(await daemon.transcript(thread)) as { model?: (Result & { content?: { text?: string }[] })[] }[]).flatMap((e) => e.model ?? []).filter((m) => m.role === 'toolResult')
