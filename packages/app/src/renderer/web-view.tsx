// A web page in a pane, as a browser tab shows it. On the desktop it's a page of its own laid over the pane
// (main/web-views.ts): top-level, so its cookies are first-party and a page that refuses frames loads. In a browser
// (Web access) there is none: the page is framed, and the pane says what that can't do.
//
// A view over the window draws above everything in it, the window's own menus and dialogs too. So the pane places it,
// following its box as the pane moves, resizes, scrolls or is hidden (behind a stack, under a maximized pane), and
// whenever anything of the window's is over it (a menu, a popover, a tooltip, a dialog: OVERLAYS), or the pane is
// partly out of view (past its row's edge, or under the thread kept in view as the panes scroll under it), the pane
// shows a still of the page in its place and hides the view until it's clear again. A view can't be cut short: one in a
// smaller View isn't clipped to it, and smaller bounds would lay the page out again at each step of a scroll.
//
// So the view can go at once (the overlay above the page in the same frame), a still of the page is kept on hand under
// it while it's shown: taken as the page comes to rest after changing (loaded, scrolled, typed in: its `settled`) and
// after the view is placed somewhere new. Going still shows that one, a moment old, and takes a fresh one in its place,
// and again each second while it's shown. Before there's any still at all, the view stays until the first is drawn.
//
// A pane's page is kept for the pane, not for the component drawing it (kept-web-views.ts): leaving its thread hides
// it, as it was, and coming back shows it again; it only goes somewhere else when the pane points it there (`src`).
// It's the app's one page for the pane: shown in another window, this one shows a still of it and Show here.
//
// The pane takes the focus as other panes do (⌃Tab, a click on its tab or bar), and keeps it: Return passes it into the
// page, as a click into the page does. The window's shortcuts (⌃Tab, ⌘W) still work from inside it, and take it out.
import { createContext, useCallback, useContext, useEffect, useImperativeHandle, useRef, useState, type FocusEvent as ReactFocusEvent, type KeyboardEvent, type Ref } from 'react'
import { Button } from '@superegotools/ui'
import { CONTROLS_CSS, CONTROLS_HTML, CONTROLS_ROOM, controlAt, sizeControls, type DrivingControl, type DrivingControlsLook } from '../shared/driving-controls.ts'
import { watchTheme } from './appearance.ts'
import { matchesMedia, NARROW } from './media.ts'
import type { BridgeWebView, OpenAnswer, PageDialogAnswer, WebViewEvent, WebViewPartition, WebViewRect, WebViewState } from '../shared/bridge.ts'
import { BRING_FORWARD } from './focus.ts'
import { bringColumnIntoView } from './column-view.ts'
import { holdWebView, type HeldWebView, type PaneRef, type WebViewAsk } from './kept-web-views.ts'

/**
 * What the window draws over its panes: menus, popovers and tooltips (`.superego-layer`), dialogs, the lightbox, the
 * narrow sidebar's scrim and sheet, the pairing gate. An extension's own overlay is one with `data-superego-overlay`.
 */
export const OVERLAYS = '.superego-layer, .superego-dialog__backdrop, .superego-dialog, .lightbox, .app__scrim, .thread-sheet, .pair-gate, [data-superego-overlay]'

/**
 * What a pane does to its page: take it somewhere (where it is already: again), go back and forward, reload it, stop
 * its loading, give it the keyboard, show a file it saved, answer what it asks (its state's `ask`, and `open`), and its dialogs (its
 * state's `dialog`: the user's answer, which takes the page from the agent driving it).
 */
export type WebViewHandle = {
  load(url: string): void; go(by: -1 | 1): void; reload(): void; stop(): void; focus(): void; reveal(path: string): void; answer(allow: boolean): void
  /** The user's answer to the link the page asks to open in an app (its state's `open`). */
  answerOpen(answer: OpenAnswer): void
  answerDialog(id: number, answer: PageDialogAnswer): void
  /** The user takes the page from the agent driving it, or hands it back (its `driving` events say who has it). */
  drive(op: 'take' | 'handBack'): void
  /**
   * Run `fn` in the page, given its window and `args` (JSON), and what it returns (awaited; structured data). Its source
   * alone goes there (a `function` or an arrow, not a method), so it may use nothing from outside it. On the desktop it
   * runs in a world of the app's own beside the page's: the page's DOM, not its scripts' globals. Framed, in the frame's
   * page itself, and only when that's of this window's origin: else it rejects.
   */
  run<A extends unknown[], R>(fn: (window: Window, ...args: A) => R, ...args: A): Promise<Awaited<R>>
  /** A part of the page as it's drawn now (`rect`, in its CSS pixels), as a PNG; none framed, or when nothing's drawn there. */
  capture(rect: { x: number; y: number; width: number; height: number }): Promise<Blob | undefined>
}

/** Where `run` can't reach: a framed page of another origin. */
const UNREACHABLE = "The page is another site's: the window can't reach into it"

/** `fn` called with the page's window and `args`, as a script's source. */
export const scriptOf = (fn: (...args: never[]) => unknown, args: unknown[]) => `(${fn.toString()})(window, ...${JSON.stringify(args)})`

/** A page to show: its address, and whose cookies it keeps (`partition`). */
export type WebViewProps = {
  src: string
  /** Its cookies and storage: kept between launches, or only while the app runs. */
  partition: WebViewPartition
  /** A version of what it shows (a file's): when it changes, the page reloads. None (yet) says nothing. */
  revision?: string | undefined
  /** The page's accessible name. */
  title: string
  /** Framed (in a browser): what the frame may do, as its `sandbox`. */
  sandbox: string
  /**
   * Where the page is now, and what it did. Framed, only its `state` and keyboard focus: a frame's page doesn't say
   * where it went, so its address is the last it was sent to, and Back from a link followed goes there.
   */
  onEvent?(event: WebViewEvent): void
  /**
   * (API ^5.102) The page opens a window at `url`, a web page (a `target="_blank"` link, `window.open`): what to do with
   * it. Unset, it opens in the user's browser. Framed, the browser opens it itself, and this is never called.
   */
  onOpenWindow?(url: string): void
  /** Whether the pane has the keyboard and its page doesn't, as that changes: Return passes it in (a hint can say so). */
  onWaiting?(waiting: boolean): void
  /**
   * The page is laid out at its box's own size (a Browser pane's page at a set width), in the window's CSS pixels,
   * whatever the window's zoom; a CSS transform on the box (scaled to fit) draws it smaller, as it does the box.
   */
  sized?: boolean
  /**
   * (API ^5.104) While the agent drives the page, Take over and Stop float at its foot, on the desktop: over the page
   * itself (the app's own, nothing in the page), and over the still in its place. Take over is the app's to do;
   * `onStop`, stopping the agent, the pane's. Unset, or framed, the pane says who's driving itself.
   */
  drivingControls?: { onStop(): void } | undefined
  /** Shift+Escape returns the keyboard to the box waiting for Return. */
  releaseOnShiftEscape?: boolean
  ref?: Ref<WebViewHandle>
}

/**
 * The pane a WebView is drawn in (set by the window for each pane): on the desktop its page is kept for that pane, not
 * for the component, so the pane drawn again (its thread shown again, Settings closed) shows it as it was. What's drawn
 * in a pane tells what's selected there by it too (pane-target.ts).
 */
export const WebViewPane = createContext<PaneRef | undefined>(undefined)

/** Whether pages show in views of their own here (the desktop), or framed (a browser). */
export const hasWebViews = () => Boolean(window.superego?.webView)

/**
 * A web page in a pane, as a browser tab shows it: on the desktop a view of its own over the pane (its own cookies,
 * framing allowed, back and forward), in a browser an iframe. The window's overlays (`OVERLAYS`) stay above it.
 *
 * ```tsx
 * <WebView src="http://localhost:5173" partition="browser" title="Browser" sandbox="allow-scripts allow-forms" />
 * ```
 */
export function WebView(props: WebViewProps) {
  return hasWebViews() ? <NativeWebView {...props} /> : <FramedWebView {...props} />
}

/** Return, pressed on the pane's own box (not a link or button in it): `enter` passes the keyboard into the page. */
const onReturn = (enter: () => void) => (event: KeyboardEvent<HTMLElement>) => {
  if (event.target !== event.currentTarget || event.key !== 'Enter' || event.nativeEvent.isComposing) return
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
  event.preventDefault()
  enter()
}

/** Tell `onWaiting` whether the pane is waiting for Return, as that changes. */
function useWaiting(waiting: boolean, onWaiting: WebViewProps['onWaiting']) {
  const listener = useRef(onWaiting)
  listener.current = onWaiting
  useEffect(() => { listener.current?.(waiting) }, [waiting])
  useEffect(() => () => listener.current?.(false), [])
}

/**
 * Where a framed page has been sent from here, as its history: a frame of another origin tells nothing of its own, and
 * the window's (`history.back()`) is shared by every frame in it, and the window's page. `load` counts the loads, each in
 * a frame of its own; `away` is the page having gone on since, to where can't be known.
 */
type FramedVisits = { src: string; partition: WebViewPartition; sandbox: string; urls: string[]; at: number; load: number; away: boolean }

/** Where it is loaded again: the address it was last sent to. */
const again = (v: FramedVisits): FramedVisits => ({ ...v, load: v.load + 1, away: false })
/** Sent to `url` (where it is already: again): what was forward of here goes. */
const visit = (v: FramedVisits, url: string) => again(!v.away && v.urls[v.at] === url ? v : { ...v, urls: [...v.urls.slice(0, v.at + 1), url], at: v.at + 1 })
/** Back from where the page went on to is where it was sent; from there, and forward, the addresses it was sent to. */
const step = (v: FramedVisits, by: -1 | 1) => by < 0 && v.away ? again(v) : v.urls[v.at + by] === undefined ? v : again({ ...v, at: v.at + by })

function FramedWebView({ src, partition, title, sandbox, revision, onEvent, onWaiting, releaseOnShiftEscape, ref }: WebViewProps) {
  const start = (load: number): FramedVisits => ({ src, partition, sandbox, urls: [src], at: 0, load, away: false })
  const [visits, setVisits] = useState(() => start(0))
  // Pointed elsewhere: there next. Under another sandbox its history starts over, so no address loads with more than it had.
  if (visits.partition !== partition || visits.sandbox !== sandbox) setVisits(start(visits.load + 1))
  else if (visits.src !== src) setVisits({ ...visit(visits, src), src })
  const { load: key, away } = visits
  const url = visits.urls[visits.at]!
  // What it shows changed: loaded again.
  const shown = useRef(revision)
  useEffect(() => {
    if (revision === undefined || shown.current === revision) return
    if (shown.current !== undefined) setVisits(again)
    shown.current = revision
  }, [revision])
  const frame = useRef<HTMLIFrameElement>(null)
  // The box itself has the focus (the page has it once the frame does).
  const [held, setHeld] = useState(false)
  useWaiting(held, onWaiting)
  // Loading from when it's put there until its frame says it loaded. The same frame loading once more is the page going
  // on by itself (a link in it).
  const listener = useRef(onEvent)
  listener.current = onEvent
  const loaded = useRef<number>(undefined)
  const tell = (loading: boolean) => listener.current?.({ type: 'state', state: { url, title: '', loading, canGoBack: away || visits.at > 0, canGoForward: visits.at < visits.urls.length - 1 } })
  useEffect(() => { tell(loaded.current !== key) }, [visits])
  const onLoad = () => {
    if (loaded.current === key) return setVisits((v) => ({ ...v, urls: v.urls.slice(0, v.at + 1), away: true }))
    loaded.current = key
    tell(false)
  }
  // Entering a cross-origin frame blurs this window before activeElement settles. While
  // inside, only the child hears a window switch, so recheck just that frame until we leave.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let active = false
    let canRelease = false
    let child: Document | null = null
    const release = (event: globalThis.KeyboardEvent) => {
      if (document.activeElement !== frame.current) return
      if (event.key !== 'Escape' || !event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return
      event.preventDefault()
      event.stopImmediatePropagation()
      frame.current?.parentElement?.focus({ preventScroll: true })
    }
    const sync = () => {
      clearTimeout(timer)
      const inside = document.activeElement === frame.current
      const next = inside && !document.hidden && document.hasFocus()
      // contentDocument is null across origins and in opaque sandboxes. Never ask those pages to forward keys.
      const doc = releaseOnShiftEscape ? frame.current?.contentDocument ?? null : null
      if (doc !== child) {
        child?.removeEventListener('keydown', release, true)
        doc?.addEventListener('keydown', release, true)
      }
      // Keys in a nested frame never reach this document, even on the same origin.
      const releasable = next && doc !== null && !doc.activeElement?.matches('iframe, frame')
      if (next !== active || releasable !== canRelease) {
        active = next
        canRelease = releasable
        listener.current?.({ type: 'keyboard', active, canRelease })
      }
      child = doc
      if (inside && !document.hidden) timer = setTimeout(sync, 200)
    }
    const changed = () => {
      clearTimeout(timer)
      timer = setTimeout(sync, 0)
    }
    const element = frame.current
    element?.addEventListener('load', sync)
    sync()
    window.addEventListener('focus', changed)
    window.addEventListener('blur', changed)
    document.addEventListener('visibilitychange', changed)
    return () => {
      clearTimeout(timer)
      element?.removeEventListener('load', sync)
      child?.removeEventListener('keydown', release, true)
      window.removeEventListener('focus', changed)
      window.removeEventListener('blur', changed)
      document.removeEventListener('visibilitychange', changed)
      if (active) listener.current?.({ type: 'keyboard', active: false })
    }
  }, [key, releaseOnShiftEscape])
  // Its loading can't be stopped, its document being another origin's: the pane stops waiting for it.
  useImperativeHandle(ref, () => ({
    load: (to) => setVisits((v) => visit(v, to)), go: (by) => setVisits((v) => step(v, by)), reload: () => setVisits(again), stop: () => tell(false), focus: () => frame.current?.focus(), reveal: () => {}, answer: () => {}, answerOpen: () => {}, answerDialog: () => {}, drive: () => {},
    // A framed page of this origin is reached directly; another's (or one sandboxed to no origin) throws on its document.
    run: async (fn, ...args) => {
      const page = frame.current?.contentWindow
      try { if (!page?.document) throw new Error(UNREACHABLE) } catch { throw new Error(UNREACHABLE) }
      return await fn(page as Window & typeof globalThis, ...args) as never
    },
    capture: async () => undefined,
  }), [visits])
  return (
    <div className="web-view web-view--framed" tabIndex={-1} data-focus onKeyDown={onReturn(() => frame.current?.focus())}
      onFocus={(event) => setHeld(event.target === event.currentTarget)} onBlur={(event) => { if (event.target === event.currentTarget) setHeld(false) }}>
      <iframe ref={frame} key={key} src={url} title={title} sandbox={sandbox} onLoad={onLoad} />
      {partition === 'browser' && (
        <p className="web-view__framed">
          Framed here, where many sites refuse to show or to sign in. <a href={url} target="_blank" rel="noreferrer">Open in a new tab</a>
        </p>
      )}
    </div>
  )
}

export type Still = { url: string; width: number }

function NativeWebView({ src, partition, revision, onEvent, onOpenWindow, onWaiting, releaseOnShiftEscape, sized = false, drivingControls, ref }: WebViewProps) {
  const host = useRef<HTMLDivElement>(null)
  const held = useRef<HeldWebView>(undefined)
  const view = () => held.current?.view
  const placer = useRef<Placer>(undefined)
  const [still, setStill] = useState<Still>()
  const [error, setError] = useState<WebViewState['error']>()
  // The pane's page is another window's now: a still of it here, and Show here.
  const [elsewhere, setElsewhere] = useState(false)
  // The agent has it: its controls, here under the page, and over it as the main process draws them.
  const [driven, setDriven] = useState(false)
  const controls = useRef<HTMLDivElement>(null)
  const controlFocused = useRef<DrivingControl>(undefined)
  // Taken away with the keyboard in them, no blur is heard: the pane has it then, once React is done, unless it went
  // elsewhere or the pane goes too.
  const controlsRef = useCallback((el: HTMLDivElement) => {
    controls.current = el
    return () => {
      controls.current = null
      controlFocused.current = undefined
      if (el.contains(document.activeElement)) queueMicrotask(() => { if (document.activeElement === document.body) host.current?.focus({ preventScroll: true }) })
    }
  }, [])
  const stopAgent = useRef(drivingControls?.onStop)
  stopAgent.current = drivingControls?.onStop
  const press = (control: DrivingControl | undefined) => {
    if (control === 'take') view()?.drive('take')
    if (control === 'stop') stopAgent.current?.()
  }
  const listener = useRef(onEvent)
  listener.current = onEvent
  const opener = useRef(onOpenWindow)
  opener.current = onOpenWindow
  // The box has the window's focus (the pane's), and the page has the keyboard: the pane waits for Return while it has
  // the one and not the other.
  const [hasFocus, setHasFocus] = useState(false)
  const [inPage, setInPage] = useState(false)
  useWaiting(hasFocus && !inPage, onWaiting)
  // The pane it's in: its page is kept for it (kept-web-views.ts), so drawing it anew shows the page as it was.
  const pane = useContext(WebViewPane)
  const paneKey = pane && JSON.stringify([pane.machine, pane.thread, pane.pane])
  const ask: WebViewAsk = { src, partition, revision }
  const asked = useRef(ask)
  asked.current = ask
  const sizedRef = useRef(sized)
  sizedRef.current = sized

  useEffect(() => {
    const el = host.current!
    // Kept, it tells its last state at once: whether it failed is kept for the placer, made once there's a view to place.
    let failed = false
    const holding = holdWebView(pane, asked.current, (event) => {
      if (event.type === 'openWindow') {
        if (opener.current) opener.current(event.url)
        else window.open(event.url, '_blank', 'noopener,noreferrer')
        return
      }
      if (event.type === 'settled') placer.current?.settled()
      // The agent is to act in it: its pane brought forward (from behind a stack, a maximized pane) and into view, as
      // the pane's focus would, without taking the focus. Only a pane drawn here (in the thread shown) hears it.
      if (event.type === 'reveal') {
        const column = el.closest<HTMLElement>('[data-column]')
        column?.dispatchEvent(new Event(BRING_FORWARD, { bubbles: true }))
        requestAnimationFrame(() => column ? bringColumnIntoView(column) : el.scrollIntoView({ inline: 'nearest', block: 'nearest' }))
      }
      if (event.type === 'elsewhere') setElsewhere(event.elsewhere)
      if (event.type === 'stopAgent') stopAgent.current?.()
      if (event.type === 'controlsFailed') placer.current?.keepStill(true)
      if (event.type === 'driving') {
        const agent = event.driving?.by === 'agent'
        setDriven(agent)
        if (!agent) placer.current?.keepStill(false)
      }
      if (event.type === 'state') {
        failed = Boolean(event.state.error)
        setError(event.state.error)
        placer.current?.block(failed)
      }
      if (event.type === 'release') {
        setInPage(false)
        el.focus({ preventScroll: true })
      }
      // The page has the keyboard (Return, a click into it). Clicked, the pane takes the focus as well, as it would for a
      // frame in it. The window's page doesn't have the keyboard then (the view does), so it doesn't hear its own focus
      // move: it's told, as a frame's would.
      if (event.type === 'focus') {
        if (el.closest('[inert]')) return
        setInPage(true)
        if (document.activeElement !== el) {
          el.focus({ preventScroll: true })
          if (document.activeElement === el) el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
        }
      }
      listener.current?.(event)
    })
    held.current = holding
    // The window's page has the keyboard again (a click on it, a shortcut from the page): the page hasn't.
    const regained = (event: Event) => { if (event.target === window) setInPage(false) }
    window.addEventListener('focus', regained, true)
    const placing = placeView(el, holding.view, setStill, () => sizedRef.current, decodeStill, releaseOnShiftEscape, (rect) => controls.current ? lookOf(controls.current, el, rect, controlFocused.current) : undefined)
    placing.block(failed)
    placer.current = placing
    return () => {
      window.removeEventListener('focus', regained, true)
      placing.stop()
      placer.current = undefined
      listener.current?.({ type: 'keyboard', active: false })
      holding.release()
      held.current = undefined
    }
    // The pane by its key: a new object for the same pane is the same pane.
  }, [paneKey, partition, releaseOnShiftEscape])
  useEffect(() => { held.current?.ask(asked.current) }, [src, revision])
  useImperativeHandle(ref, () => ({
    load: (url) => view()?.load(url), go: (by) => view()?.go(by), reload: () => view()?.reload('user'), stop: () => view()?.stop(), focus: () => enterRef.current(),
    reveal: (path) => view()?.reveal(path), answer: (allow) => view()?.answer(allow), answerOpen: (answer) => view()?.answerOpen(answer), answerDialog: (id, answer) => view()?.answerDialog(id, answer), drive: (op) => view()?.drive(op),
    run: async (fn, ...args) => {
      const page = view()
      if (!page) throw new Error('The page is gone')
      return await page.run(scriptOf(fn, args)) as never
    },
    capture: async (rect) => {
      const bytes = await view()?.capture(rect)
      return bytes ? new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' }) : undefined
    },
  }), [])

  // Return gives the page the keyboard; the focus moving on to something else in the window takes it back. The window
  // losing the focus (to the page itself, or another app) isn't that.
  const enter = () => {
    host.current?.focus({ preventScroll: true })
    setInPage(true)
    view()?.focus(true)
  }
  const setControlFocus = (control: DrivingControl | undefined) => {
    controlFocused.current = control
    placer.current?.refresh()
  }
  const enterRef = useRef(enter)
  enterRef.current = enter
  const blur = (event: ReactFocusEvent) => {
    setHasFocus(false)
    if (!event.relatedTarget) return
    setInPage(false)
    view()?.focus(false)
  }
  return (
    <div ref={host} className="web-view" tabIndex={-1} data-focus onFocus={() => setHasFocus(true)} onBlur={blur} onKeyDown={onReturn(enter)}>
      {still && !error && <img className="web-view__still" src={still.url} style={{ width: still.width }} alt="" draggable={false} />}
      {error && <div className="pane-empty web-view__error">{error.url ? <code>{error.url}</code> : null} didn't load: {error.description}</div>}
      {driven && drivingControls && !elsewhere && (
        <>
          <style href="driving-controls" precedence="default">{CONTROLS_CSS}</style>
          <div ref={controlsRef} className="driving-controls web-view__controls" role="group" aria-label="Agent’s use of the page"
            dangerouslySetInnerHTML={{ __html: CONTROLS_HTML }}
            onClick={(event) => {
              const control = controlAt(event.target)
              // The page is the pane's again: so is the keyboard.
              if (control === 'take') host.current?.focus({ preventScroll: true })
              press(control)
            }}
            // Not the box's own focus, which waits for Return.
            onFocus={(event) => { event.stopPropagation(); setControlFocus(event.target.matches(':focus-visible') ? controlAt(event.target) : undefined) }}
            onBlur={(event) => { event.stopPropagation(); setControlFocus(undefined) }} />
        </>
      )}
      {elsewhere && !error && (
        <div className="web-view__elsewhere" role="group" aria-label="Shown in another window">
          <p>Shown in another window</p>
          <Button variant="primary" onClick={() => view()?.claim()}>Show here</Button>
        </div>
      )}
    </div>
  )
}

/** How the main process draws `el` (the controls) over the page at `rect` in `host`, `el` itself sized for it. */
function lookOf(el: HTMLElement, host: HTMLElement, rect: WebViewRect, focus: DrivingControl | undefined): DrivingControlsLook {
  const size = { narrow: matchesMedia(NARROW), tight: rect.width < CONTROLS_ROOM }
  sizeControls(el, size)
  // Not scaled with a page drawn smaller to fit.
  const scale = String(host.offsetWidth ? host.offsetWidth / rect.width : 1)
  if (el.style.getPropertyValue('--driving-scale') !== scale) el.style.setProperty('--driving-scale', scale)
  const style = getComputedStyle(el)
  return { accent: style.backgroundColor, text: style.color, ...size, ...(focus ? { focus } : {}) }
}

export type Placer = {
  stop(): void
  block(blocked: boolean): void
  /** Show a still of it for now, wherever it is: the window's own controls are over that. */
  keepStill(on: boolean): void
  /** Look again where it is and how its controls look. */
  refresh(): void
  /** The page has come to rest after changing: a still of it, to have on hand. */
  settled(): void
}

/** How a view is shown: not at all (its pane is hidden), itself, or as a still while it can't be. */
type Mode = 'none' | 'live' | 'still'

/** A still's bytes, decoded to show: its address (an object URL, revoked once it's replaced) and width in device pixels. */
export type DecodeStill = (bytes: Uint8Array) => Promise<{ url: string; width: number }>

const decodeStill: DecodeStill = async (bytes) => {
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }))
  const image = new Image()
  image.src = url
  try { await image.decode() } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
  return { url, width: image.naturalWidth }
}

/** How long after a view is placed somewhere new (shown, moved, resized) a still of it is taken, once it's drawn there. */
const PLACED_MS = 500

/**
 * Keep `view` over `host`: placed at its box, shown while nothing is over it and it's whole in view, else as a still
 * (`setStill`) in its place. Checked each frame while anything moves (a resize, a scroll, the window's page changing,
 * an animation), until it's been still a while. A still is kept under it while it's shown, so it can go at once.
 */
export function placeView(host: HTMLElement, view: BridgeWebView, setStill: (still: Still | undefined) => void, sized: () => boolean, decode = decodeStill, releaseOnShiftEscape = false, controls?: (rect: WebViewRect) => DrivingControlsLook | undefined): Placer {
  let mode: Mode = 'none'
  let placed = ''
  let blocked = false
  let keptStill = false
  let frame = 0
  let quiet = 0
  let stopped = false
  /** Where it was last placed (none: not at all), and whether over the window there or out of sight. */
  let lastRect: WebViewRect | null = null
  let shown = false
  let still: Still | undefined
  /** A still being taken, and whether another was asked for meanwhile (taken once it's done). */
  let taking = false
  let again = false
  let placing: ReturnType<typeof setTimeout> | undefined

  const place = (rect: WebViewRect | null, show: boolean) => {
    view.place(rect && releaseOnShiftEscape ? { ...rect, releaseOnShiftEscape } : rect, show)
    shown = Boolean(rect) && show
  }
  const swapStill = (next: Still | undefined) => {
    if (still) URL.revokeObjectURL(still.url)
    still = next
    setStill(next)
  }
  /** A still of the page as it is now, sized for where it's placed; none while nothing's drawn. */
  async function capture(): Promise<Still | undefined> {
    const rect = lastRect
    if (!rect) return undefined
    try {
      const bytes = await view.snapshot()
      if (!bytes) return undefined
      const { url, width } = await decode(bytes)
      return { url, width: width / devicePixelRatio * (rect.layout ? rect.layout.width / rect.width : 1) }
    } catch (error) {
      console.error('A still of the page:', error)
      return undefined
    }
  }
  /** A fresh still in place of the last; then, if it's to be a still and the view is still shown, the view hidden. */
  async function take() {
    if (taking) { again = true; return }
    taking = true
    try {
      for (let tries = 10; !stopped;) {
        again = false
        const next = await capture()
        if (stopped) { if (next) URL.revokeObjectURL(next.url); break }
        if (next) swapStill(next)
        // Nothing drawn yet (it's only just been placed), and no still to show for it: again in a moment.
        else if (mode === 'still' && !still && --tries > 0) {
          await new Promise((resolve) => setTimeout(resolve, 100))
          continue
        }
        // Drawn before the view goes, so nothing blinks.
        if (mode === 'still' && shown) requestAnimationFrame(() => requestAnimationFrame(() => { if (!stopped && mode === 'still' && shown) place(lastRect, false) }))
        if (!again) break
      }
    } finally { taking = false }
  }

  function check(): boolean {
    const at = blocked ? null : placeOf(host, sized())
    const look = at && controls?.(at.rect)
    const rect = at ? { ...at.rect, ...(look ? { controls: look } : {}) } : null
    const next: Mode = !at ? 'none' : at.whole && !keptStill && !covered(host, at.rect) && !document.documentElement.classList.contains('is-resizing-columns') ? 'live' : 'still'
    const key = `${JSON.stringify(rect)} ${devicePixelRatio}`
    if (key === placed && next === mode) return false
    const was = mode
    placed = key
    mode = next
    if (rect) lastRect = rect
    clearTimeout(placing)
    if (next === 'live') {
      place(rect, true)
      // Drawn there in a moment: a still of it as it is there, on hand.
      placing = setTimeout(() => { if (mode === 'live') void take() }, PLACED_MS)
    } else if (next === 'none') {
      place(null, false)
    } else if (still || !shown) {
      // A still to show (a moment old, if it's just been covered): the view goes at once, and a fresh still replaces it.
      // Over, it keeps its place (and its size, for the still), out of sight.
      place(rect, false)
      if (was !== 'still') void take()
    } else if (was === 'live') {
      // No still yet: the page stays until one is drawn.
      void take()
    }
    return true
  }

  /** Check each frame until nothing's changed for half a second (`QUIET` frames): something moves (resize, scroll, a transition or an animation). */
  const QUIET = 30
  const wake = () => {
    quiet = 0
    if (!frame && !stopped) frame = requestAnimationFrame(tick)
  }
  /**
   * The window's page changed: checked once, in the next frame, and on from there only if the view moved. What then
   * moves by itself starts a transition or an animation, which wakes it. Each frame for half a second after every
   * change would be every frame while threads work, for as long as a web view is open (they change the page all the time).
   */
  const glance = () => {
    if (frame || stopped) return
    quiet = QUIET - 1
    frame = requestAnimationFrame(tick)
  }
  const tick = () => {
    frame = 0
    if (stopped) return
    quiet = check() ? 0 : quiet + 1
    if (quiet < QUIET) frame = requestAnimationFrame(tick)
  }
  const resize = new ResizeObserver(wake)
  resize.observe(host)
  const mutations = new MutationObserver((records) => {
    if (affectsPlacement(records, host)) glance()
  })
  mutations.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'inert', 'hidden', 'open', 'data-open', 'data-closed'] })
  // Column/sidebar drags toggle `is-resizing-columns` on `<html>`: switch between live and still right away.
  const rootClasses = new MutationObserver(() => check())
  rootClasses.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  const unwatchTheme = watchTheme(wake)
  const events = ['scroll', 'resize', 'transitionrun', 'animationstart', 'visibilitychange'] as const
  for (const name of events) window.addEventListener(name, wake, true)
  // A still is the page as it was: kept up to date while it's shown.
  const refresh = setInterval(() => { if (mode === 'still') void take() }, 1000)
  wake()

  return {
    stop() {
      stopped = true
      cancelAnimationFrame(frame)
      clearInterval(refresh)
      clearTimeout(placing)
      resize.disconnect()
      mutations.disconnect()
      rootClasses.disconnect()
      unwatchTheme()
      for (const name of events) window.removeEventListener(name, wake, true)
      swapStill(undefined)
    },
    block(next) {
      if (blocked === next) return
      blocked = next
      wake()
    },
    keepStill(on) {
      keptStill = on
      wake()
    },
    refresh: wake,
    settled() { if (mode === 'live') void take() },
  }
}

type Box = { left: number; top: number; right: number; bottom: number }

/** Whether `el` scrolls (its content passing under what sticks in it), as against only cutting it off. */
const scrolls = (style: CSSStyleDeclaration) => /auto|scroll/.test(style.overflowX) || /auto|scroll/.test(style.overflowY)

/**
 * `clip` short of `over`, something stuck at one of its edges (the thread kept in view at a row's start): what's left of
 * it beside that. Over it elsewhere (in its middle, or not across it), it can't be cut that way: none of it.
 */
function trim(clip: Box, over: Box): Box | null {
  if (over.right <= clip.left || over.left >= clip.right || over.bottom <= clip.top || over.top >= clip.bottom) return clip
  const across = over.top <= clip.top + 0.5 && over.bottom >= clip.bottom - 0.5
  const down = over.left <= clip.left + 0.5 && over.right >= clip.right - 0.5
  if (across && over.left <= clip.left + 0.5) return { ...clip, left: over.right }
  if (across && over.right >= clip.right - 0.5) return { ...clip, right: over.left }
  if (down && over.top <= clip.top + 0.5) return { ...clip, top: over.bottom }
  if (down && over.bottom >= clip.bottom - 0.5) return { ...clip, bottom: over.top }
  return null
}

/**
 * Where `host` is in the window, and whether all of it is in view; null when none of it is: hidden (behind a stack, under
 * a maximized pane, closed), scrolled out of view, or under what stands still in a row while the rest scrolls (the
 * thread kept in view, `position: sticky`). A view draws above the window's page, so nothing of the page can cut it short:
 * what does (a scroller's edge, what sticks in it) is found here.
 */
export function placeOf(host: HTMLElement, sized = false): { rect: WebViewRect; whole: boolean } | null {
  if (host.closest('[inert]') || !host.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return null
  const box = host.getBoundingClientRect()
  if (box.width < 1 || box.height < 1) return null
  // What's in view of it: its box, cut by each ancestor that clips, and by what sticks over it in each that scrolls.
  let seen: Box | null = { left: Math.max(box.left, 0), top: Math.max(box.top, 0), right: Math.min(box.right, innerWidth), bottom: Math.min(box.bottom, innerHeight) }
  for (let el = host.parentElement; seen && el && el !== document.body; el = el.parentElement) {
    const style = getComputedStyle(el)
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue
    const r = el.getBoundingClientRect()
    seen = { left: Math.max(seen.left, r.left), top: Math.max(seen.top, r.top), right: Math.min(seen.right, r.right), bottom: Math.min(seen.bottom, r.bottom) }
    if (!scrolls(style)) continue
    for (const child of el.children) {
      if (!seen) break
      const stuck = getComputedStyle(child)
      // Hidden, it covers nothing: the thread kept in view, under a maximized pane.
      if (child.contains(host) || stuck.position !== 'sticky' || stuck.visibility === 'hidden') continue
      // Stuck at an edge, it covers up to the scroller's edge there: the room between (the scroller's padding) is
      // drawn over too (wide, the room before the thread kept in view: see app.css).
      const o = child.getBoundingClientRect()
      seen = trim(seen, {
        left: stuck.left === 'auto' ? o.left : Math.min(o.left, r.left), right: stuck.right === 'auto' ? o.right : Math.max(o.right, r.right),
        top: stuck.top === 'auto' ? o.top : Math.min(o.top, r.top), bottom: stuck.bottom === 'auto' ? o.bottom : Math.max(o.bottom, r.bottom),
      })
    }
  }
  if (!seen || seen.right - seen.left < 1 || seen.bottom - seen.top < 1) return null
  const whole = seen.left <= box.left + 0.5 && seen.top <= box.top + 0.5 && seen.right >= box.right - 0.5 && seen.bottom >= box.bottom - 0.5
  // Its corners, as its box draws them (its own border-radius, one for all four: all a view can have), drawn smaller
  // with it by a CSS transform.
  const radius = (parseFloat(getComputedStyle(host).borderTopLeftRadius) || 0) * (host.offsetWidth ? box.width / host.offsetWidth : 1)
  return { rect: { x: box.left, y: box.top, width: box.width, height: box.height, ...(radius ? { radius } : {}), ...(sized ? { layout: { width: host.offsetWidth, height: host.offsetHeight } } : {}) }, whole }
}

/** Whether a mutation record is inside a thread's transcript (where streaming tokens mutate DOM constantly without moving panes or overlays). */
function isTranscriptMutation(record: MutationRecord, host: HTMLElement): boolean {
  const target = record.target instanceof Element ? record.target : record.target.parentElement
  if (!target) return false
  const transcript = target.closest('.transcript')
  if (!transcript || transcript.contains(host)) return false
  // Still react if an overlay was somehow mounted/removed inside the transcript.
  if (record.type === 'childList') {
    for (const node of record.addedNodes) if (node instanceof Element && (node.matches(OVERLAYS) || node.querySelector(OVERLAYS))) return false
    for (const node of record.removedNodes) if (node instanceof Element && (node.matches(OVERLAYS) || node.querySelector(OVERLAYS))) return false
  }
  return true
}

/** Whether any mutation in `records` can affect `host`'s placement or whether an overlay covers it. */
export function affectsPlacement(records: readonly MutationRecord[], host: HTMLElement): boolean {
  for (const record of records) {
    if (!isTranscriptMutation(record, host)) return true
  }
  return false
}

/** Whether anything the window draws over its panes is over `rect` (one the pane itself is in, a dialog's, isn't). */
export function covered(host: HTMLElement, rect: WebViewRect): boolean {
  for (const el of document.querySelectorAll<HTMLElement>(OVERLAYS)) {
    if (el.contains(host)) continue
    const r = el.getBoundingClientRect()
    if (r.right <= rect.x || r.left >= rect.x + rect.width || r.bottom <= rect.y || r.top >= rect.y + rect.height || !r.width || !r.height) continue
    if (el.checkVisibility({ visibilityProperty: true })) return true
  }
  return false
}
