// browser, UI half: Browser, a page beside the thread, as a browser tab shows it. A web page (`{ url }`: a link the
// thread names, opened beside; a dev server; any site), an HTML file in the thread's folder (`{ path }`), or, opened
// from the pane menu or with ⌘T, a blank page with its address bar to type in. On the desktop each page is a view of
// its own over the pane (the app's WebView): its cookies hold, its redirects through other ports and sites work, its
// history goes back and forward. In a browser it's framed: Back from a link followed goes to the address the pane last
// went to, as the frame tells no other. A file's page reloads whenever the file has changed (looked
// at as the thread moves on). A web page at `localhost` on another machine than this computer loads from that machine's,
// forwarded here by the app (the bridge's `forward`).
//
// A link of the page's to a new window opens in a pane of its own beside it, on the same machine; Open in browser in the
// toolbar takes the page itself to the user's browser. Framed, the browser it's in opens the link's window.
//
// Its address bar: a quiet pill until it's clicked, then a field with the address selected. Return goes where it says (address.ts: a web address, a bare host, an HTML file's
// path, else a search), by pointing the pane there (`pane.update`), so the pane is where it was sent, for the agent and
// the next launch alike; Esc leaves it as it was, and stops a page loading.
//
// While a page loads (LoadBar, toolbar.tsx): a thin line in the accent along the toolbar's foot, easing toward 80% as it waits and
// ahead of that as the page's milestones come, full as it's done, then fading; a spinner in place of the globe on the
// pane's tab and in the address; Reload is Stop. None of it for a load done within SHOW_AFTER, so a quick one doesn't
// flash. A page that doesn't load says why, in its place (the app's WebView).
//
// The page's dialogs (alert, confirm, prompt, asking to stay) are drawn over it as a sheet of the pane's (page-dialog.tsx),
// in place of the native ones: the user answers there, or the agent (browser_dialog).
//
// Select element (⌘⇧C, pick.tsx): the element clicked in the page, in a card at the pane's foot, to add to the thread's
// composer or copy the selector of.
//
// A page the agent opened (the pane's `by`) beyond this computer and its network waits for the user: its address in
// full, and Open page, in the bar under it. It's the agent's to choose and could carry what it read, so loading it
// unasked would send that out. A dev server here or near loads at once. While the agent asks whether it may use that site
// (its browser tools, the thread's question: site-ask.tsx), the bar is that question: allowed, the page loads.
//
// Who has the page (hand.tsx): while the agent drives it (its browser_ tools, daemon.ts) it's framed in the accent, with
// the app's own Take over and Stop over it (WebView's `drivingControls`), and the address can't be edited; a pointer in
// the page shows where it acts. A click or key in the page takes it over too. Otherwise a bar under the page says who
// has it and what the user can do: hand it back (a message to the thread does as well), tell the agent to go on, answer
// what it asks. Minimized, the page lives on in a card over the composer. Its calls show in the transcript as rows with
// stills, and past three in a run as a filmstrip (steps.tsx).
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { askText, call, siteName, Chip, defineAction, defineUiExtension, factsOf, has, hasWebViews, HeaderChip, PaneHeader, PaneItem, PaneNote, PANE_PRIORITY, PaneMessage, useApp, useDispatch, useMinimizedPanes, useNarrow, usePaneMention, useSelection, useTabGlyph, thisComputer, keyLabel, ThreadBadge, ThreadMenuItem, useMachines, useThreads, WebView, type OpenAnswer, type OpenAsk, type PageDialog, type PaneProps, type PermissionAsk, type SlotProps, type WebViewEvent, type WebViewHandle } from '@superegotools/app/ui'
import type { Pane } from '@superegotools/protocol'
import { ArrowsInSimpleIcon, CursorClickIcon, Button, GlobeIcon, IconButton, XIcon } from '@superegotools/ui'
import './styles.css'
import { about, BROWSER, DRIVING, MENTION, mentionTitle, type BrowserParams, type DrivingFact, type Viewport } from './shared.ts'
import { fit, isViewport, viewportText, type Fit } from './viewport.ts'
import { PickedCard, usePicking } from './pick.tsx'
import { readElement, type SentElement } from './element.ts'
import { registerSteps } from './steps.tsx'
import { gateOf, HandBar, minimize, MinimizedPages, usePageControl, useTaking } from './hand.tsx'
import { useBrowserAsks } from './site-ask.tsx'
import { PageDialogSheet } from './page-dialog.tsx'
import { DEFAULT_SEARCH_ENGINE, SEARCH_ENGINE, SEARCH_ENGINES, webAddress, type Destination } from './address.ts'
import { BrowserToolbar, PICK, Spinner, useShownLoad } from './toolbar.tsx'

const params = (pane: Pane) => (pane.params ?? {}) as BrowserParams
/**
 * The page the thread's agent uses where no window shows it, as its facts say; none while a window shows it, or its card
 * does (minimized, hand.tsx), over the composer of the thread shown.
 */
function useUnseen({ machine, thread }: SlotProps['header.chips']) {
  const minimized = useMinimizedPanes(machine.id, thread.id)
  const { selection } = useSelection()
  const shown = selection?.machine === machine.id && selection.thread === thread.id
  const fact = factsOf<Record<string, DrivingFact>>(thread, about)?.[DRIVING]
  return fact?.unseen && !(shown && minimized.includes(fact.pane)) ? fact : undefined
}

/**
 * The thread's header, while its agent uses a page no window shows (none is open there, or none draws its pane): it
 * says so, and where. The user can't take over a page they can't see: showing it (Show, on this computer; its thread
 * opened from the menu bar where no window is open) brings it into a window, with its controls.
 */
function UnseenChip({ machine, thread }: SlotProps['header.chips']) {
  const dispatch = useDispatch()
  const machines = useMachines()
  // Show failing: said in the chip (its words and title) until it's tried again.
  const [failed, setFailed] = useState<string>()
  const fact = useUnseen({ machine, thread })
  if (!fact) return null
  const here = hasWebViews() && machines.find((m) => !m.remote)?.machine?.hostname
  const onThisComputer = Boolean(here && here.toLowerCase() === fact.host.toLowerCase())
  const show = () => {
    setFailed(undefined)
    dispatch('pane.focus', { thread: thread.id, pane: fact.pane }, { machine: machine.id, source: about.name }).catch((error: Error) => {
      console.error('Showing the page the agent uses:', error)
      setFailed(error.message)
    })
  }
  const title = failed ? `Couldn't show the page: ${failed}` : onThisComputer ? 'No window shows the page the agent is using. Show it to watch, or to take over.' : `The agent is using this thread's page in Superego on ${fact.host}, where no window shows it.`
  return (
    <HeaderChip title={title} label="Browser" icon={CursorClickIcon} menu={onThisComputer ? <ThreadMenuItem icon={CursorClickIcon} onClick={show}>Show the page</ThreadMenuItem> : undefined}>
      <span className="browser-unseen-chip"><CursorClickIcon size={13} aria-hidden /><span>{failed ? "Couldn't show the page" : onThisComputer ? 'Using a page out of sight' : `Using a page on ${fact.host}`}</span></span>
    </HeaderChip>
  )
}

/** The thread's row, while its agent uses a page no window shows. */
function UnseenMark({ machine, thread }: SlotProps['thread.badge']) {
  const fact = useUnseen({ machine, thread })
  if (!fact) return null
  return (
    <ThreadBadge label={`The agent is using a page no window shows, on ${fact.host}`}>
      <CursorClickIcon className="browser-unseen-badge" size={12} weight="bold" aria-hidden />
    </ThreadBadge>
  )
}
/** The file a pane shows, by name: its tab's title. */
const fileName = (pane: Pane) => params(pane).path?.split('/').at(-1)

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.pane(BROWSER, {
      title: (pane) => fileName(pane) ?? 'Browser', icon: GlobeIcon, file: (pane) => Boolean(params(pane).path),
      // An HTML file a thread names opens as a page, where this window can show one (`artifactUrl`).
      opens: (path) => /\.html?$/i.test(path) && Boolean(window.superego.artifactUrl),
      component: BrowserPane, urls: true, menu: true,
    })
    registerSteps(superego)
    // A page the agent uses where no window shows it: said in the thread's header (with Show) and on its row.
    superego.slot('header.chips', UnseenChip)
    superego.slot('thread.badge', UnseenMark)
    // Its pages minimized in this window, nearest the composer.
    superego.slot('composer.above', MinimizedPages, { order: 250 })
    // `@browser:` offers the thread's pages; a sent one links to its pane, brought to the front while it's open.
    superego.composer.mention({
      kind: MENTION, title: 'Pages', icon: GlobeIcon,
      list: ({ machine, thread }) => !thread || !has(machine, `ext:${about.name}`) ? []
        : (thread.panes ?? []).filter((p) => p.kind === BROWSER).map((p) => ({ id: p.id, label: mentionTitle(params(p)), detail: 'Browser', keywords: params(p).url ?? params(p).path ?? '' })),
    })
    superego.link({
      match: `${MENTION}:`,
      open(href, { machine, thread }) {
        const id = decodeURIComponent(href.slice(MENTION.length + 1))
        if (!machine || !thread) return 'Open it from its thread'
        if (!thread.panes?.some((p) => p.id === id && p.kind === BROWSER)) return 'That page is closed'
        return superego.dispatch('pane.focus', { thread: thread.id, pane: id }, { machine }).then(() => undefined, (error: Error) => error.message)
      },
      target: () => 'Browser',
    })
    // Whether the agent may use a site, or put files into a page there: the thread's asks.
    superego.asks(useBrowserAsks)
    superego.appSettings({
      id: 'browser', title: 'Browser', order: 62, tab: 'workspace',
      settings: [{
        key: SEARCH_ENGINE, title: 'Search engine', default: DEFAULT_SEARCH_ENGINE, type: 'choice',
        options: Object.entries(SEARCH_ENGINES).map(([value, { label }]) => ({ value, label })),
      }],
    })
    // Pick mode in the Browser pane that has the keyboard (its page's too): the pane hears it, and toggles.
    superego.action(defineAction({
      id: PICK, title: 'Select element', keys: 'mod+shift+c',
      when: () => Boolean(document.activeElement?.closest('.browser-frame')),
      run: () => { document.activeElement?.closest('.browser-frame')?.dispatchEvent(new CustomEvent(PICK)) },
    }))
    // An element picked and sent: a chip under the message (its image shows beside it, as an image sent does).
    superego.composer.sentWith<SentElement>({
      read: (blocks) => {
        const found = blocks.flatMap((block, index) => {
          const element = block.type === 'text' ? readElement(block.text) : undefined
          return element ? [{ element, index }] : []
        })
        return found.length ? { items: found.map((f) => f.element), blocks: found.map((f) => f.index) } : undefined
      },
      component: ({ items }) => <>{items.map((element, index) => (
        <Chip key={index} icon={<CursorClickIcon size={13} aria-hidden />} title={element.selector}>{element.label} · {element.where}</Chip>
      ))}</>,
    })
    // A blank page beside the thread shown, its address bar ready to type in.
    superego.action(defineAction({
      id: 'browser.new', title: 'New browser', keys: 'mod+t',
      when: (c) => Boolean(c.selection && c.threadOf(c.selection)),
      run: async (_p, c) => {
        if (!c.selection) return
        await c.dispatch('pane.open', { thread: c.selection.thread, kind: BROWSER }, { machine: c.selection.machine, source: 'browser' })
      },
    }))
  },
})


/** The page a pane shows: where it loads from here, with whose cookies; or why it can't. */
type Target = { src: string; partition: 'browser' | 'artifact'; revision?: string | undefined } | { message: string } | undefined

/** What a page did that its pane tells of, until it's dismissed: a file it saved, something it was refused. */
type Notice = { text: string; path?: string }

function BrowserPane({ machine, thread, pane }: PaneProps) {
  const { url: given, path, thread: other, viewport: asked } = params(pane)
  usePaneMention({ kind: MENTION, id: pane.id, title: mentionTitle(params(pane)) })
  // Whose folder serves an HTML file: this thread's, or another's on its machine (a lane's worktree, beside its lead).
  const folder = typeof other === 'string' && other ? other : thread.id
  const viewport = isViewport(asked) ? asked : undefined
  const url = given === undefined ? undefined : webAddress(given)
  // Not loaded until the user says so: where it would go.
  const gate = gateOf(pane)
  const forwarded = useForwarded(machine, gate ? undefined : url)
  // Looked at again as the thread whose folder it is moves on: it's the one that rewrites the file.
  const owner = useThreads(machine.id)?.find((t) => t.id === folder)
  const { revision, error: revisionError } = useRevision(machine.id, folder, (owner ?? thread).activeAt, path)
  const artifact = path === undefined ? undefined : window.superego.artifactUrl?.(machine.id, folder, path)
  const target: Target =
    gate ? undefined
    : given !== undefined ? (!url ? { message: `Not a web address: ${given}` } : forwarded?.for !== url ? undefined : forwarded.error ? { message: forwarded.error } : { src: forwarded.at!, partition: 'browser' })
    : path !== undefined ? (artifact ? { src: artifact, partition: 'artifact', revision } : { message: "HTML files aren't shown here." })
    : undefined

  const view = useRef<WebViewHandle>(null)
  const frame = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<{ url: string; loading: boolean; progress?: number; canGoBack: boolean; canGoForward: boolean; ask?: PermissionAsk; open?: OpenAsk; dialog?: PageDialog }>()
  // Sent somewhere from here (Return, Back, Reload): loading from then, until the page says it is, or for STARTING if it
  // never does (where it went was refused, or the pane's still finding it).
  const [starting, setStarting] = useState(0)
  useEffect(() => {
    if (!starting) return
    const timer = setTimeout(() => setStarting(0), STARTING)
    return () => clearTimeout(timer)
  }, [starting])
  const begin = () => setStarting(Date.now())
  const loading = Boolean(starting) || Boolean(state?.loading)
  const shown = useShownLoad(loading)
  const busy = shown !== undefined && loading
  const page = usePageControl({ machine, thread, pane })
  const { control, framed } = page
  useTaking(pane.id, page.kept)
  useTabGlyph(busy ? <Spinner /> : framed ? <CursorClickIcon size={14} className="browser-tab-driven" aria-label="The agent is using this page" /> : null, busy ? 'busy' : String(framed))
  const [notice, setNotice] = useState<Notice>()
  const [keyboard, setKeyboard] = useState<'held' | 'releasable'>()
  const [waiting, setWaiting] = useState(false)
  // Gone somewhere from the address bar: the page has the keyboard once it's there.
  const focusPage = useRef(false)
  const app = useApp()
  const dispatch = useDispatch()
  const blank = given === undefined && path === undefined
  const src = target && 'src' in target ? target.src : undefined
  useEffect(() => {
    if (!src || !focusPage.current) return
    focusPage.current = false
    view.current?.focus()
  }, [src])

  const onEvent = (event: WebViewEvent) => {
    if (event.type === 'keyboard') setKeyboard(!event.active ? undefined : event.canRelease ? 'releasable' : 'held')
    if (event.type === 'state') {
      setState(event.state)
      if (event.state.loading) setStarting(0)
    }
    if (event.type === 'download' && event.state !== 'progressing') {
      setNotice(event.state === 'completed' ? { text: `Saved ${event.name} to Downloads`, path: event.path } : { text: `${event.name} wasn't saved (${event.state})` })
    }
    if (event.type === 'denied') setNotice({ text: `The page asked for ${PERMISSIONS[event.permission] ?? event.permission}: refused here` })
    if (event.type === 'refusedOpen') {
      setNotice({ text: event.why === 'elsewhere' ? `This ${event.scheme} link opens an app on ${machine.label}: open it there` : `The page tried to open a ${event.scheme} link: refused here` })
    }
    if (event.type === 'blocked') setNotice({ text: `macOS doesn't let ${app.name} use the ${event.permission}: allow it in System Settings → Privacy & Security` })
  }

  /**
   * A window the page opens (a `target="_blank"` link): a pane of its own beside the thread, even where one shows that
   * address already (`opened`), at its address on the thread's machine, as this page's is.
   */
  const openWindow = (to: string) => {
    const url = addressOf(to)
    dispatch('pane.open', { thread: thread.id, kind: BROWSER, title: new URL(url).host, params: { url, opened: crypto.randomUUID() } satisfies BrowserParams }, { machine: machine.id, source: 'browser' }).catch((error: Error) => {
      console.error(`Opening ${url} in a pane:`, error)
      setNotice({ text: `Couldn't open ${url}: ${error.message}` })
    })
  }

  /** Where the page is, as the address bar says it: a web page's address (from its machine), or a file's path. */
  const current = state?.url || src
  const addressOf = (at: string) => url && src ? fromMachine(url, src, at) : artifact && path !== undefined ? fileAt(machine.id, folder, at) ?? at : at
  const address = !current ? gate ?? '' : addressOf(current)
  const where = url && src && src !== url && current?.startsWith(new URL(src).origin)
    ? `${machine.label}${new URL(src).port !== new URL(url).port ? `, here at ${new URL(src).host}` : ''}` : undefined

  const go = (to: Destination) => {
    focusPage.current = true
    // Where the pane points already (the page has moved on since, or the user wants it again): loaded there.
    if (!gate && (('url' in to && to.url === url) || ('path' in to && to.path === path))) {
      focusPage.current = false
      if (src) {
        begin()
        view.current?.load(src)
      }
      view.current?.focus()
      return
    }
    begin()
    dispatch('pane.update', { thread: thread.id, pane: pane.id, params: { ...to, ...(viewport ? { viewport } : {}) } }, { machine: machine.id, source: 'browser' }).catch((error: Error) => {
      console.error(`Going to ${JSON.stringify(to)}:`, error)
      focusPage.current = false
      setStarting(0)
      setNotice({ text: error.message })
    })
  }
  // The page's size, kept in the pane's params: it's the pane's, for the agent and the next launch alike.
  const resize = (next: Viewport | undefined) => {
    const { viewport: _was, ...rest } = params(pane)
    dispatch('pane.update', { thread: thread.id, pane: pane.id, params: { ...rest, ...(next ? { viewport: next } : {}) } }, { machine: machine.id, source: 'browser' }).catch((error: Error) => {
      console.error(`Showing the page at ${next ? viewportText(next) : 'full width'}:`, error)
      setNotice({ text: error.message })
    })
  }
  const stage = useRef<HTMLDivElement>(null)
  const fitted = fit(viewport, ...useSize(stage))
  const stop = () => {
    setStarting(0)
    view.current?.stop()
  }
  const native = hasWebViews()
  const narrow = useNarrow()
  const onStop = () => page.stop().catch((error: Error) => {
    console.error('Stopping the agent:', error)
    setNotice({ text: error.message })
  })
  /** The pane keeps the keyboard, its page not in it: Return passes it there. */
  const focusBox = () => frame.current?.querySelector<HTMLElement>('.web-view')?.focus({ preventScroll: true })
  // Selecting an element: in a view of its own, any page; framed, only one of this window's origin (a frame's page of
  // another can't be reached into, nor can an HTML file's, which has no origin).
  const picking = usePicking(view, frame, (text) => setNotice({ text }))
  const framedAway = !native && src !== undefined && (target && 'partition' in target && target.partition === 'artifact' || new URL(src, location.href).origin !== location.origin)
  const pickable = Boolean(src) && !framedAway
  const toggle = useRef(picking.toggle)
  toggle.current = () => { if (pickable) picking.toggle() }
  useEffect(() => {
    const el = frame.current
    const onPick = () => toggle.current()
    el?.addEventListener(PICK, onPick)
    return () => el?.removeEventListener(PICK, onPick)
  }, [])
  // The page gone elsewhere (or loading again) while picking: its picker went with it.
  const pickingNow = picking.picking
  useEffect(() => { if (pickingNow) picking.cancel() }, [current, src])
  return (
    <div ref={frame} className={`browser-frame ${native || !narrow ? 'is-inset' : ''}`} aria-busy={busy}
      onKeyDown={(event) => { if (event.key === 'Escape' && picking.picking && !event.defaultPrevented) { event.preventDefault(); picking.cancel() } }}>
      {(keyboard || native) && <PaneHeader keyboard={Boolean(keyboard)}>
        {keyboard === 'releasable' && <PaneNote>{keyLabel('shift+escape')}<span className="browser-release"> to release</span></PaneNote>}
        {/* Where its page lives on meanwhile: framed, it would be loaded again. */}
        {native && (
          <PaneItem label="Minimize the browser" icon={ArrowsInSimpleIcon} priority={PANE_PRIORITY.maximize} className="browser-minimize">
            <IconButton label="Minimize the browser" variant="ghost" onClick={(event) => {
              // Not the column's too, which takes the focus on a click that leaves it elsewhere (from the header's ···): that brings it back.
              event.stopPropagation()
              minimize({ machine, thread, pane })
            }}><ArrowsInSimpleIcon size={13} aria-hidden /></IconButton>
          </PaneItem>
        )}
      </PaneHeader>}
      <BrowserToolbar view={view} frame={frame} native={native} history={src ? state : undefined} loading={loading} shown={shown}
        progress={state?.loading ? state.progress : undefined} busy={busy} src={src} current={current} address={address} where={where} web={Boolean(url)}
        blank={blank} agentHas={page.kept?.driving?.by === 'agent'} allowed={control.access === 'allowed' ? control.site : undefined} revisionError={revisionError} waiting={waiting} picking={picking} pickable={pickable} framedAway={framedAway}
        viewport={viewport} scale={fitted?.scale ?? 1} begin={begin} stop={stop} go={go} resize={resize} />
      {state?.ask && <Ask ask={state.ask} answer={(allow) => view.current?.answer(allow)} />}
      {state?.open && <OpenBar ask={state.open} answer={(answer) => view.current?.answerOpen(answer)} />}
      {notice && (
        <div className="browser-notice" role="status">
          <span>{notice.text}</span>
          {notice.path && <button type="button" onClick={() => view.current?.reveal(notice.path!)}>Show</button>}
          <button type="button" aria-label="Dismiss" onClick={() => setNotice(undefined)}><XIcon size={11} aria-hidden /></button>
        </div>
      )}
      <div ref={stage} className={`browser-stage ${fitted ? 'is-sized' : ''} ${framed ? 'is-framed' : ''}`}>
        {target && 'src' in target
          ? <div className="browser-page" style={fitted && pageStyle(fitted, viewport!)}>
              <WebView releaseOnShiftEscape ref={view} src={target.src} partition={target.partition} revision={target.revision} title={url ?? path ?? 'Browser'}
                sandbox={target.partition === 'browser' ? 'allow-scripts allow-same-origin allow-forms allow-popups' : 'allow-scripts allow-forms allow-popups'}
                onEvent={onEvent} onOpenWindow={openWindow} onWaiting={setWaiting} sized={Boolean(fitted)}
                drivingControls={control.mode === 'driving' ? { onStop } : undefined} />
            </div>
          : gate ? <div className="browser-gate"><GlobeIcon size={24} aria-hidden /><code className="superego-selectable">{gate}</code></div>
          : !blank && <PaneMessage>{target?.message ?? 'Loading…'}</PaneMessage>}
        {state?.dialog && target && 'src' in target && (
          <PageDialogSheet key={state.dialog.id} dialog={state.dialog} answer={(answer) => view.current?.answerDialog(state.dialog!.id, answer)} />
        )}
      </div>
      {picking.selection && (
        <PickedCard selection={picking.selection} address={addressOf(picking.selection.picked.url)} where={{ machine: machine.id, thread: thread.id }}
          onDone={picking.dismiss} onError={(text) => setNotice({ text })} />
      )}
      {/* Not where there's nothing to have: a blank page, or one framed here, which the agent doesn't use. */}
      {!framed && (gate || control.unknown || control.mode !== 'idle' || (native && !blank)) && (
        <HandBar page={page} gate={gate} status={thread.status} leave={focusBox} take={() => { page.take(); focusBox() }} />
      )}
    </div>
  )
}

/** A page at a size, in its stage: its box there, scaled to fit; without a height of its own, as tall as the stage. */
const pageStyle = (fitted: Fit, viewport: Viewport) => ({
  width: fitted.width, height: viewport.height ?? `${100 / fitted.scale}%`, left: fitted.left, top: fitted.top,
  ...(fitted.scale < 1 ? { transform: `scale(${fitted.scale})` } : {}),
})

/** A box's inner size, as it changes. */
function useSize(ref: RefObject<HTMLElement | null>): [number, number] {
  const [size, setSize] = useState<[number, number]>([0, 0])
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setSize((was) => was[0] === el.clientWidth && was[1] === el.clientHeight ? was : [el.clientWidth, el.clientHeight])
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return size
}

/**
 * Where a web page at `url` on `machine` loads from here: as it is, or (`localhost` on another machine) forwarded here,
 * at the same port when it's free. Undefined while it's being found.
 */
function useForwarded(machine: PaneProps['machine'], url: string | undefined) {
  const [shown, setShown] = useState<{ for: string; at?: string; error?: string }>()
  const { forward } = window.superego
  useEffect(() => {
    if (!url || !forward) return
    let current = true
    forward(machine.id, url).then((at) => { if (current) setShown({ for: url, at }) }, (error: Error) => {
      console.error(`${url} on ${machine.label}:`, error)
      if (current) setShown({ for: url, error: error.message })
    })
    return () => { current = false }
  }, [machine.id, machine.label, url])
  // In a browser nothing is forwarded, so there's no wait in which the page's frame would go, and its history with it.
  return forward ? shown : url ? { for: url, at: url } : undefined
}

/**
 * A page's address as its machine has it: forwarded here from another machine, its address there (the page's own
 * links to its port lead elsewhere when the port moved, so where it is here is said beside it).
 */
function fromMachine(url: string, src: string, current: string) {
  const here = new URL(src).origin
  return src !== url && current.startsWith(here) ? new URL(url).origin + current.slice(here.length) : current
}

/** A page of the thread's folder by its path there, from its address; none for a page elsewhere. */
function fileAt(machine: string, thread: string, current: string) {
  const base = window.superego.artifactUrl?.(machine, thread, '')
  if (!base) return undefined
  const at = new URL(current, location.href).href
  const root = new URL(base, location.href).href
  if (!at.startsWith(root)) return undefined
  try { return at.slice(root.length).split(/[?#]/)[0]!.split('/').map(decodeURIComponent).join('/') } catch { return undefined }
}

/** How long a page sent somewhere has to say it's loading before the pane stops saying so for it. */
const STARTING = 3000

/** What the page asks for, until the user answers: only they can, here. */
function Ask({ ask, answer }: { ask: PermissionAsk; answer(allow: boolean): void }) {
  const text = askText(ask, thisComputer(navigator.platform))
  return (
    <div className="browser-ask" role="group" aria-label={text}>
      <span title={ask.origin}>{text}</span>
      <Button variant="ghost" onClick={() => answer(false)}>Don't allow</Button>
      <Button onClick={() => answer(true)}>Allow</Button>
    </div>
  )
}

/**
 * A link the page asks to open in an app here, until the user answers (only they can, here): once, always for its
 * site, or not. Or why opening it failed.
 */
function OpenBar({ ask, answer }: { ask: OpenAsk; answer(answer: OpenAnswer): void }) {
  const what = ask.app ?? `a ${ask.scheme} link`
  if (ask.error) {
    return (
      <div className="browser-ask" role="alert">
        <span title={ask.url}>Couldn't open {what}: {ask.error}</span>
        <Button variant="ghost" onClick={() => answer('cancel')}>Dismiss</Button>
      </div>
    )
  }
  const text = `${ask.origin ? siteName(ask.origin) : 'The page'} wants to open ${what}`
  return (
    <div className="browser-ask" role="group" aria-label={text}>
      <span title={ask.url}>{text}</span>
      <Button onClick={() => answer('open')}>Open</Button>
      {ask.origin && <Button variant="ghost" onClick={() => answer('always')}>Always for this site</Button>}
      <Button variant="ghost" onClick={() => answer('cancel')}>Cancel</Button>
    </div>
  )
}

/** What a page asks for, as the pane says it. */
const PERMISSIONS: Record<string, string> = {
  media: 'the camera or microphone', geolocation: 'your location', notifications: 'notifications', midi: 'MIDI devices', midiSysex: 'MIDI devices',
  'clipboard-read': 'the clipboard', fullscreen: 'the full screen', 'display-capture': 'the screen', pointerLock: 'the pointer', keyboardLock: 'the keyboard',
  'idle-detection': 'idle detection', 'storage-access': 'its storage elsewhere', 'top-level-storage-access': 'its storage elsewhere', hid: 'HID devices', serial: 'serial ports', usb: 'USB devices',
}

/**
 * The file's version (its time and size), looked at again whenever the thread moves on, as it may have rewritten it:
 * the page reloads when it's changed, and only then.
 */
function useRevision(machine: string, thread: string, activeAt: number, path: string | undefined) {
  const [found, setFound] = useState<{ revision?: string; error?: string }>({})
  useEffect(() => {
    if (path === undefined) return setFound({})
    let current = true
    call<{ files: ({ mtimeMs: number; size: number } | null)[] }>(machine, 'file.stat', { thread, paths: [path] }).then(({ files: [file] }) => {
      if (current) setFound({ revision: file ? `${file.mtimeMs}:${file.size}` : 'none' })
    }, (error: Error) => {
      console.error(`The page ${path}'s version:`, error)
      if (current) setFound({ error: error.message })
    })
    return () => { current = false }
  }, [machine, thread, path, activeAt])
  return found
}
