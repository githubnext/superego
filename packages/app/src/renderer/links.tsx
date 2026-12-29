// Links in Markdown, claimed by handlers (`superego.link`): what a link of a kind looks like and what following it does.
// The core claims the files a thread names (`[[wikilinks]]`, relative links, code that reads as a path) and web pages,
// as defaults: a thread's profile is asked first, then the extensions, so either can claim these its own way (the
// obsidian profile's notes). The core claims panes too (`pane:<kind>`: the board, the canvas, Changes), each opened
// beside the thread, or brought forward. The threads extension claims threads (`thread:<id>`). Messages, a file's rendered text and
// the editor's live preview all follow links through the same handlers (`linkHandler`, `follow`).
// They stay the core's, not the files' or browser extensions': both are optional, and a link to a file or a page
// must work in a thread that goes without them (a file opens in the core's editor, a page in the browser).
// A thread's transcript keeps the links it draws, in order, for ⌃O's list (`transcriptLinks`).
import { cloneElement, Component, createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import type { ThreadInfo } from '@superegotools/protocol'
import { FileTextIcon, HoverCard, SquareSplitHorizontalIcon } from '@superegotools/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import { machine as client, has } from './client.ts'
import { knownFile } from './known-files.ts'
import { atHand } from './machine-state.ts'
import type { LinkAttributes, LinkHandler, LinkProps, LinkWhere, UiApi } from './extension-api.ts'
import { scopeOfEntry, useRegistry, whose, type Registry, type Where } from './registry.tsx'
import { fileKind, folderKind, paneKind, sourceKind, urlKind } from './lookups.ts'
import { Contained } from './contained.tsx'
import { looksLikePath, resolve } from './markdown-html.ts'
import { shortPath } from './short-path.ts'
import { parseWikilink, WIKILINK } from './wikilinks.ts'

/** A link drawn in a transcript: what it says, where it goes, and a way to follow it. */
export type TranscriptLink = { text: string; href: string; target: string; open(beside: boolean): Promise<string | undefined> }
type Kept = TranscriptLink & { element: Element }

/** Where Markdown is drawn, for its links; `collect` keeps them for a thread's transcript. */
export type LinkPlaceValue = LinkWhere & { snippets?: boolean; collect?: (link: Kept) => () => void }
export const LinkPlace = createContext<LinkPlaceValue>({})

/** A name split from the line it names: `src/a.ts:12` (`:12:3` too), `src/a.ts#L12`. */
const withLine = (name: string) => {
  const at = /^(.+?)((?::\d+)+|#L\d+.*)$/.exec(name)
  return { name: at?.[1] ?? name, line: at?.[2] ?? '' }
}

/**
 * Where a thread's Markdown is drawn (its transcript, a file's rendered text), for its links: a file it names opens
 * beside the thread, in the pane kind that takes it, at the line it names (a folder in the kind that shows folders);
 * else why not, for the link to say. A file's links (`near`: the folder it's in) look beside it first. Code that names a
 * path is a link once the thread's machine has said there's a file or folder there (`file`, known-files.ts). A web page
 * opens beside it in the pane kind that shows web pages; with none here, links open in the browser only. Kept the same
 * while what links care about is, so the text isn't drawn again as the thread moves on.
 */
export function useLinkPlace(machine: MachineEntry, thread: ThreadInfo, { near, source }: { near?: string; source: string }): LinkPlaceValue {
  const registry = useRegistry()
  const machineId = machine.id
  const snippets = has(machine, 'ext:files@^1.4') && !thread.without?.includes('files')
  // An older daemon can't say: its code stays code.
  const locates = has(machine, 'file-locate')
  const latest = useRef({ machineId, thread, near, source, registry })
  latest.current = { machineId, thread, near, source, registry }
  const openFile = useCallback(async (name: string, { exact = false, source: asSource = false }: { exact?: boolean; source?: boolean } = {}): Promise<string | undefined> => {
    const { machineId: machine, thread, near, source, registry } = latest.current
    try {
      const peer = client(machine)
      const at = withLine(name)
      const beside = near === undefined ? undefined : resolve(near, at.name)
      // A path from the top (absolute, `~`) is looked for as it is; any other, in the thread's folder.
      const elsewhere = /^(\/|~(\/|$))/.test(at.name)
      let found: { path: string | null; folder?: boolean; line?: number }
      if (exact) {
        // As the path it is, beside the file first: what was drawn as a link, unless it has gone since.
        const names = beside ? [`${beside}${at.line}`, name] : [name]
        const { found: each } = await peer.call('file.locate', { thread: thread.id, names })
        const hit = each.find((one) => one !== null)
        if (!hit) return elsewhere ? 'no longer there' : `no longer in ${shortPath(thread.cwd)}`
        found = hit
      } else {
        const there = beside ? await peer.call('file.find', { thread: thread.id, name: `${beside}${at.line}` }) : undefined
        found = there && (there.path === beside || there.path === `${beside}.md`) ? there : await peer.call('file.find', { thread: thread.id, name })
        if (found.path === null) return elsewhere ? 'not found' : `not in ${shortPath(thread.cwd)}`
      }
      const where = { machine, thread }
      const kind = found.folder ? folderKind(registry, where) : asSource ? sourceKind(registry, where) : fileKind(registry, where, found.path!)
      if (!kind) return found.folder ? 'a folder, and nothing here shows folders' : 'a file, and nothing here shows files'
      await registry.router.dispatch('pane.open', { thread: thread.id, kind, params: { path: found.path, ...(found.line ? { line: found.line } : {}) } }, { machine, source })
      return undefined
    } catch (error) { return (error as Error).message }
  }, [])
  const file = useCallback((name: string) => {
    const { machineId: machine, thread, near } = latest.current
    // Asleep, or not a thread of a machine's, there's none to say what's there.
    if (!atHand(thread)) return null
    const at = withLine(name)
    const beside = near === undefined ? undefined : resolve(near, at.name)
    if (beside !== undefined) {
      const there = knownFile(machine, thread.id, `${beside}${at.line}`)
      if (there !== null) return there
    }
    return knownFile(machine, thread.id, name)
  }, [])
  const web = urlKind(registry, { machine: machineId, thread })
  const openUrl = useCallback((url: string) => {
    const { machineId: machine, thread, source, registry } = latest.current
    const kind = urlKind(registry, { machine, thread })
    if (!kind) return
    const host = URL.parse(url)?.host
    void registry.router.dispatch('pane.open', { thread: thread.id, kind, ...(host ? { title: host } : {}), params: { url } }, { machine, source })
      .catch((error) => console.error(error))
  }, [])
  const openPane = useCallback(async (kind: string): Promise<string | undefined> => {
    const { machineId: machine, thread, source, registry } = latest.current
    const found = paneToOpen(registry, kind, { machine, thread })
    if ('problem' in found) return found.problem
    // The same pane, where it's open already (`pane.open` finds it); the window moves its focus into it either way.
    try { await registry.router.dispatch('pane.open', { thread: thread.id, kind }, { machine, source }) } catch (error) { return (error as Error).message }
    return undefined
  }, [])
  const linkThread = useMemo(() => thread, [thread.id, thread.profile?.dir, String(thread.without)])
  return useMemo(() => ({ machine: machineId, thread: linkThread, snippets, openFile, openPane, ...(locates ? { file } : {}), ...(web ? { openUrl } : {}) }), [machineId, linkThread, snippets, locates, web])
}

const PANE = 'pane:'
/** The pane kind a `pane:<kind>` link names. */
const paneOf = (href: string) => href.slice(PANE.length)

/**
 * The pane kind a `pane:<kind>` link opens for `where`: one the thread has (its profile's, or an extension's it goes
 * with) that shows something by itself, without params (`menu`, as the pane menu offers it). Else why not.
 */
export function paneToOpen(registry: Registry, kind: string, where: Where): { pane: Registry['panes'][number] } | { problem: string } {
  const pane = kind ? paneKind(registry, kind, where) : undefined
  if (!pane) return { problem: `no ${kind || 'such'} pane here` }
  if (!pane.menu) return { problem: 'this pane opens only on something to show' }
  return { pane }
}

/** By thread: one window draws one transcript (Shell's ThreadView), so a thread's links are one view's. */
const kept = new Map<string, Set<Kept>>()

/** Keeps the links drawn in a thread's transcript, for `transcriptLinks`. */
export function collector(machine: string, thread: string) {
  const key = `${machine}/${thread}`
  return (link: Kept) => {
    const set = kept.get(key) ?? kept.set(key, new Set()).get(key)!
    set.add(link)
    return () => { set.delete(link); if (!set.size) kept.delete(key) }
  }
}

/** The links a thread's transcript shows now, in its order (oldest first). */
export function transcriptLinks(machine: string, thread: string): TranscriptLink[] {
  const order = [...kept.get(`${machine}/${thread}`) ?? []].filter((link) => link.element.isConnected)
  order.sort((a, b) => a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)
  return order.map(({ element: _element, ...link }) => link)
}

export { parseWikilink, WIKILINK, wikilinkHref, wikilinks, type Wikilink } from './wikilinks.ts'

/** The file a link names: a wikilink's note (its #heading left off), a relative link's path (its #anchor too), or code as it reads. */
function fileName(href: string, kind: 'link' | 'code') {
  if (kind === 'code') return href
  const wiki = parseWikilink(href)
  if (wiki) return wiki.target
  try { return decodeURI(href.split('#')[0]!) } catch { return href }
}

/** A web address as a list shows it: host and path, no scheme. */
export const shortUrl = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')

/** The core's: files and web pages. */
export function registerLinks(core: UiApi) {
  core.link({
    scheme: 'wikilink',
    // Code only once it's known to name a file or folder there; a link as it's written.
    match: (href, kind, where) => Boolean(where.openFile) && (kind === 'code' ? looksLikePath(href) && Boolean(where.file?.(href))
      : href.toLowerCase().startsWith(WIKILINK) || (href !== '' && !/^([a-z][\w+.-]*:|#|\/\/)/i.test(href))),
    render: FileLink,
    async preview(href, { machine, thread, kind, file }) {
      if (kind !== 'code' || !machine || !thread || !atHand(thread)) return null
      const known = file?.(href)
      if (!known || known.folder || known.path.startsWith('/')) return null
      const { path, line } = known
      const snippet = await window.superego.call(machine, 'files.snippet', { thread: thread.id, path, line }) as { start: number; lines: string[] } | null
      if (!snippet) return null
      return <div className="file-snippet">{snippet.lines.map((row, i) => {
        const number = snippet.start + i
        return <div key={number} aria-current={line === number ? 'location' : undefined}><span>{number}</span>{row}</div>
      })}</div>
    },
    open: (href, { openFile, kind }) => kind === 'code' ? openFile!(href, { exact: true }) : openFile!(fileName(href, kind)),
    target: fileName,
  })
  core.link({
    match: /^(https?|mailto):/i,
    render: WebLink,
    // In the browser; beside, in a pane, where something shows web pages.
    open(href, { openUrl, beside }) {
      if (beside && openUrl && /^https?:/i.test(href)) openUrl(href)
      else window.open(href, '_blank', 'noopener,noreferrer')
    },
    target: shortUrl,
  })
  core.link({
    scheme: 'pane',
    // Claimed wherever panes open, a kind not here too: drawn struck through, saying so, not dropped.
    match: (href, kind, where) => kind === 'link' && Boolean(where.openPane) && href.toLowerCase().startsWith(PANE),
    render: PaneLink,
    // Beside the thread, ⌘ or not: there's nowhere else for a pane.
    open: (href, { openPane }) => openPane!(paneOf(href)),
    target: (href) => `${paneOf(href)} pane`,
  })
}

/**
 * A pane a message names (`[the board](pane:lead-board)`): its words after its kind's icon (a pane's, where it has
 * none), in the link colour, opening it beside the thread. A kind the thread hasn't, or one that needs params, is
 * struck through, saying why.
 */
function PaneLink({ href, children, where, open, attributes }: LinkProps) {
  const registry = useRegistry()
  const [problem, setProblem] = useState<string>()
  const kind = paneOf(href)
  const at = where.machine && where.thread ? { machine: where.machine, thread: where.thread } : undefined
  const found = at ? paneToOpen(registry, kind, at) : { problem: 'not in a thread' }
  const why = 'problem' in found ? found.problem : problem
  const Icon = 'pane' in found ? found.pane.icon ?? SquareSplitHorizontalIcon : undefined
  const named = at && paneKind(registry, kind, at)?.title
  const title = typeof named === 'string' ? named : kind
  return (
    <a {...attributes} href="#" className={['md__pane-ref', attributes?.className, why && 'md__file--missing'].filter(Boolean).join(' ')} title={why ? `${title}: ${why}` : title}
      onClick={(e) => { e.preventDefault(); if ('pane' in found) void open(false).then(setProblem) }}>
      {Icon && <Icon aria-hidden />}<span className="md__pane-ref__text">{children}</span>
    </a>
  )
}

/**
 * A file or folder a message names. One that can't be opened says why, and looks it. A file that opens in a kind of
 * its own (an HTML file, as a page in Browser) has a button beside it to open its source in the editor instead.
 */
function FileLink({ href, code, children, where, open, attributes, withPreview }: LinkProps) {
  const { snippets } = useContext(LinkPlace)
  const registry = useRegistry()
  const [problem, setProblem] = useState<string>()
  const name = fileName(href, code ? 'code' : 'link')
  const at = where.machine && where.thread ? { machine: where.machine, thread: where.thread } : undefined
  const known = code ? where.file?.(href) : undefined
  const path = withLine(known?.path ?? name).name
  const editor = at && !known?.folder ? sourceKind(registry, at) : undefined
  const ownKind = editor && where.openFile && fileKind(registry, at!, path) !== editor
  const link = (
    <a {...attributes} href="#" className={['md__file', attributes?.className, code && 'md__file--code', problem && 'md__file--missing'].filter(Boolean).join(' ')} title={problem ? `${name}: ${problem}` : name}
      onClick={(e) => { e.preventDefault(); void open(e.metaKey || e.ctrlKey).then(setProblem) }}>{children}</a>
  )
  const trigger = snippets && known && !known.folder && !known.path.startsWith('/') && !problem && withPreview ? withPreview(link) : link
  if (!ownKind) return trigger
  const source = () => void where.openFile!(code ? href : name, { exact: code, source: true }).then(setProblem)
  return (
    <>
      {trigger}
      <button type="button" className="md__pane-link" aria-label="Open source" title="Open source" onClick={source}>
        <FileTextIcon aria-hidden />
      </button>
    </>
  )
}

/** A web page: opened in the browser, with a button beside it to open it in a pane instead, where something shows them. */
function WebLink({ href, title, children, where, attributes, open }: LinkProps) {
  const inPane = Boolean(where.openUrl) && /^https?:\/\//i.test(href)
  // ⌘-click: beside, as any link's.
  const web = <a {...attributes} href={href} title={title} target="_blank" rel="noreferrer"
    {...inPane ? { onClick: (e) => { if (e.metaKey || e.ctrlKey) { e.preventDefault(); void open(true) } } } : {}}>{children}</a>
  if (!inPane) return web
  return (
    <>
      {web}
      <button type="button" className="md__pane-link" aria-label="Open in a pane" title="Open in a pane" onClick={() => where.openUrl!(href)}>
        <SquareSplitHorizontalIcon aria-hidden />
      </button>
    </>
  )
}

/** A link with no drawing of its own: follows it, and is struck through with why when it couldn't. */
function PlainLink({ href, title, children, open, attributes, withPreview }: LinkProps) {
  const [problem, setProblem] = useState<string>()
  const link = (
    <a {...attributes} href={href} className={[attributes?.className, problem && 'md__file--missing'].filter(Boolean).join(' ') || undefined} title={problem ? `${title ?? href}: ${problem}` : title}
      onClick={(e) => { e.preventDefault(); void open(e.metaKey || e.ctrlKey).then(setProblem) }}>{children}</a>
  )
  if (!withPreview) return link
  return problem ? <>{link}<span role="alert"> {problem}</span></> : withPreview(link)
}

// Mounted only while the card is shown. Keep failures (including a component in the result throwing)
// inside the card: the link is still good. Each destination gets its own instance and result.
class LinkPreview extends Component<{ load: () => ReactNode | Promise<ReactNode> }> {
  override state: { content: ReactNode } = { content: 'Loading…' }
  static getDerivedStateFromError(error: unknown) {
    return { content: <span role="alert">{error instanceof Error ? error.message : String(error)}</span> }
  }
  override componentDidCatch(error: unknown) { console.error('Link preview:', error) }
  override async componentDidMount() {
    try { this.setState({ content: await this.props.load() }) }
    catch (error) {
      console.error('Link preview:', error)
      this.setState(LinkPreview.getDerivedStateFromError(error))
    }
  }
  // Keep the popup :empty even when a component in the result renders null.
  override render() { return this.state.content }
}

/** Follow `href` by its handler: resolves to why it couldn't, if it couldn't. */
export async function follow(handler: LinkHandler, href: string, kind: 'link' | 'code', where: LinkWhere, beside: boolean): Promise<string | undefined> {
  try {
    const said = await handler.open(href, { ...where, beside, kind })
    return typeof said === 'string' ? said : undefined
  } catch (error) { return (error as Error).message }
}

/** A link a handler claimed, drawn its way; in a transcript, kept for ⌃O's list. */
export function Claimed({ handler, href, kind, text, title, attributes, children }: { handler: LinkHandler; href: string; kind: 'link' | 'code'; text: string; title?: string; attributes?: LinkAttributes; children: ReactNode }) {
  const place = useContext(LinkPlace)
  const { collect, snippets: _snippets, ...where } = place
  const open = useMemo(() => (beside: boolean) => follow(handler, href, kind, where, beside), [handler, href, kind, place])
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    if (!collect || !ref.current) return
    return collect({ element: ref.current, text: text || href, href, target: handler.target?.(href, kind) ?? href, open })
  }, [collect, open, text])
  const Render = handler.render ?? PlainLink
  const preview = handler.preview
  const withPreview = preview && ((link: ReactElement<{ title?: string }>) => (
    <HoverCard lazy side="top" card={
      <LinkPreview key={JSON.stringify([where.machine, where.thread?.id, !!where.thread?.copy, href, kind])}
        load={() => preview(href, { ...where, kind })} />
    }>{cloneElement(link, { title: undefined })}</HoverCard>
  ))
  // Drawn apart: a handler's drawing that throws takes only its own link.
  const drawn = (
    <Contained name={whose(handler)} scope={scopeOfEntry(handler)} inline>
      <Render href={href} code={kind === 'code'} where={where} open={open} {...(withPreview ? { withPreview } : {})} {...(title ? { title } : {})} {...(attributes ? { attributes } : {})}>{children}</Render>
    </Contained>
  )
  // A box-less wrapper: its place in the document orders the list.
  return collect ? <span ref={ref} style={{ display: 'contents' }}>{drawn}</span> : drawn
}
