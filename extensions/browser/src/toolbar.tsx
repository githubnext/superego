// A Browser pane's toolbar (ui.tsx's BrowserPage): Back, Forward, Reload or Stop; the address, a field to type one in;
// Select element; the page's size; Open in browser; and the page's load, as a line along its foot.
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { keyLabel, PaneItem, PaneToolbar, useAppSetting, useShortcut, type WebViewHandle } from '@superegotools/app/ui'
import { autoFocusOnOpen, ArrowClockwiseIcon, ArrowLeftIcon, ArrowRightIcon, ArrowsOutLineHorizontalIcon, ArrowSquareOutIcon, CursorClickIcon, DeviceMobileIcon, DeviceTabletIcon, Glyph, GlobeIcon, IconButton, LaptopIcon, Menu, ResizeIcon, ShieldCheckIcon, XIcon } from '@superegotools/ui'
import type { Viewport } from './shared.ts'
import { parseViewport, PRESETS, presetOf, viewportText } from './viewport.ts'
import { PickButton, type usePicking } from './pick.tsx'
import { DEFAULT_SEARCH_ENGINE, destination, SEARCH_ENGINE, type Destination, type SearchEngine } from './address.ts'

/** Pick mode's action, and the event it sends the pane that has the keyboard. */
export const PICK = 'browser.pick'
/** How much of the toolbar the address keeps (px) while its buttons give way, short of room (its min-width too). */
const ADDRESS_KEPT = 120

/** What the toolbar shows of the page, and does to it: its pane's (BrowserPage). */
type ToolbarProps = {
  view: RefObject<WebViewHandle | null>
  /** The pane's frame: the page's view in it takes the keyboard back as the address is left. */
  frame: RefObject<HTMLElement | null>
  /** Whether the page is in a view of its own (the desktop's): Back, Forward and Stop are its. */
  native: boolean
  history: { canGoBack: boolean; canGoForward: boolean } | undefined
  loading: boolean
  /** The load shown (`useShownLoad`), and how far it's come. */
  shown: number | undefined
  progress: number | undefined
  busy: boolean
  src: string | undefined
  /** Where the page is now, as it loads it; and as the address bar says it, and where that is (a forwarded page's machine). */
  current: string | undefined
  address: string
  where: string | undefined
  /** Whether it's a web page's address (else a file's path). */
  web: boolean
  blank: boolean
  agentHas: boolean
  /** The site the agent may use here, where that's known. */
  allowed: string | undefined
  revisionError: string | undefined
  /** Whether the pane has the keyboard and its page doesn't. */
  waiting: boolean
  picking: ReturnType<typeof usePicking>
  pickable: boolean
  framedAway: boolean
  viewport: Viewport | undefined
  scale: number
  begin(): void
  stop(): void
  go(to: Destination): void
  resize(next: Viewport | undefined): void
}

/**
 * The page's toolbar. Short of room, its buttons give way to its ··· (PaneToolbar): Open in browser, then Forward and
 * Back, the size, Select element, Reload; the address keeps its room until they've gone, its hints give theirs first.
 */
export function BrowserToolbar(props: ToolbarProps) {
  const { view, frame, native, history, loading, shown, busy, src, current, address, where, blank, agentHas, picking, viewport, begin, stop } = props
  const [editing, setEditing] = useState(false)
  // The agent's from now: what was being typed in the address bar is left.
  useEffect(() => { if (agentHas) setEditing(false) }, [agentHas])
  const [sizing, setSizing] = useState(false)
  const [engine] = useAppSetting<SearchEngine>(SEARCH_ENGINE)
  const pickKeys = useShortcut(PICK)
  const isWeb = Boolean(current && /^https?:/i.test(current))
  return (
    <PaneToolbar className="browser-toolbar" label="More page actions">
      {native && <PaneItem label="Back" icon={ArrowLeftIcon} priority={30}><IconButton label="Back" variant="ghost" disabled={!history?.canGoBack} onClick={() => { begin(); view.current?.go(-1) }}><ArrowLeftIcon size={14} aria-hidden /></IconButton></PaneItem>}
      {native && <PaneItem label="Forward" icon={ArrowRightIcon} priority={30}><IconButton label="Forward" variant="ghost" disabled={!history?.canGoForward} onClick={() => { begin(); view.current?.go(1) }}><ArrowRightIcon size={14} aria-hidden /></IconButton></PaneItem>}
      {native && loading
        ? <PaneItem label="Stop" icon={XIcon} priority={60}><IconButton label="Stop" variant="ghost" onClick={stop}><XIcon size={14} aria-hidden /></IconButton></PaneItem>
        : <PaneItem label="Reload" icon={ArrowClockwiseIcon} priority={60}><IconButton label="Reload" variant="ghost" disabled={!src} onClick={() => { begin(); view.current?.reload() }}><ArrowClockwiseIcon size={14} aria-hidden /></IconButton></PaneItem>}
      {editing || blank
        ? <AddressField address={address} blank={blank} onLeave={() => setEditing(false)}
            onCancel={() => {
              if (loading) stop()
              setEditing(false)
              // The pane keeps the keyboard, as it was before: Return passes it to the page.
              frame.current?.querySelector<HTMLElement>('.web-view')?.focus({ preventScroll: true })
            }}
            onGo={(text) => {
              const to = destination(text, engine ?? DEFAULT_SEARCH_ENGINE)
              if (!to) return
              setEditing(false)
              props.go(to)
            }} />
        : <Address title={where ? `${address} (${where})` : address} parts={props.web ? urlParts(address) : pathParts(address)} busy={busy} onEdit={agentHas ? undefined : () => setEditing(true)}>
            {where && <span className="browser-where">{where}</span>}
            {props.allowed && <span className="browser-allowed" title={`The agent may use ${props.allowed}`}><ShieldCheckIcon size={13} aria-hidden /><span>Allowed</span></span>}
          </Address>}
      {props.revisionError && <span className="browser-hint" data-keep="0" role="alert" title={props.revisionError}>Won't reload as it changes: {props.revisionError}</span>}
      {picking.picking ? <span className="browser-hint" data-keep="0">↑ parent · esc to cancel</span> : props.waiting && !editing && <ReturnHint />}
      <PaneItem label="Select element" icon={CursorClickIcon} shortcut={PICK} priority={50}>
        <PickButton picking={picking.picking} disabled={!props.pickable} why={props.framedAway ? 'Select element needs the desktop app: this page is framed from another site' : undefined}
          keys={pickKeys} onClick={picking.toggle} />
      </PaneItem>
      {sizing
        ? <SizeField viewport={viewport} onDone={(next) => { setSizing(false); if (next) props.resize(next) }} />
        : <PaneItem label="Page size" icon={ArrowsOutLineHorizontalIcon} priority={40}><SizeMenu viewport={viewport} scale={props.scale} onPick={props.resize} onCustom={() => setSizing(true)} /></PaneItem>}
      {isWeb && <PaneItem label="Open in browser" icon={ArrowSquareOutIcon} priority={20}><a className="superego-button superego-button--ghost superego-icon-button" href={current} target="_blank" rel="noreferrer" aria-label="Open in browser" title="Open in browser"><ArrowSquareOutIcon size={14} aria-hidden /></a></PaneItem>}
      {shown !== undefined && <LoadBar key={shown} loading={loading} progress={props.progress} />}
    </PaneToolbar>
  )
}

const PRESET_ICONS = { small: DeviceMobileIcon, medium: DeviceTabletIcon, large: LaptopIcon }

/** The page's size: an icon and its width (and, scaled to fit, by how much); a menu of the sizes to pick from. */
function SizeMenu({ viewport, scale, onPick, onCustom }: { viewport: Viewport | undefined; scale: number; onPick(viewport: Viewport | undefined): void; onCustom(): void }) {
  const preset = presetOf(viewport)
  const Icon = !viewport ? ArrowsOutLineHorizontalIcon : preset ? PRESET_ICONS[preset.id] : ResizeIcon
  const value = !viewport ? 'full' : preset?.id ?? 'custom'
  const percent = `${Math.round(scale * 100)}%`
  // Custom…: the field to type in takes the menu's place once it's closed, and the focus back.
  const custom = useRef(false)
  return (
    <Menu.Root onOpenChangeComplete={(open) => { if (!open && custom.current) { custom.current = false; onCustom() } }}>
      <Menu.Trigger className="browser-size" aria-label="Page size" title={viewport ? `${viewportText(viewport)}${scale < 1 ? `, at ${percent}` : ''}` : 'Full width'}>
        <Icon size={14} aria-hidden />
        {viewport && <span>{viewportText(viewport)}</span>}
        {viewport && scale < 1 && <span className="browser-size__scale">{percent}</span>}
      </Menu.Trigger>
      <Menu.Popup align="end">
        <Menu.RadioGroup value={value} onValueChange={(next: string) => {
          if (next === 'custom') return
          onPick(next === 'full' ? undefined : { width: PRESETS.find((p) => p.id === next)!.width })
        }}>
          {PRESETS.map((p) => <Menu.RadioItem key={p.id} value={p.id} hint={p.width} closeOnClick>{p.label}</Menu.RadioItem>)}
          <Menu.RadioItem value="full" closeOnClick>Full</Menu.RadioItem>
          {value === 'custom' && <Menu.RadioItem value="custom" hint={viewportText(viewport!)}>Custom</Menu.RadioItem>}
        </Menu.RadioGroup>
        <Menu.Separator />
        <Menu.Item onClick={() => { custom.current = true }}>Custom…</Menu.Item>
      </Menu.Popup>
    </Menu.Root>
  )
}

/** A size typed in, in the menu's place: Return sets it (if it is one), Esc or leaving it leaves the size as it was. */
function SizeField({ viewport, onDone }: { viewport: Viewport | undefined; onDone(viewport: Viewport | undefined): void }) {
  const [text, setText] = useState(viewport ? viewportText(viewport) : '')
  const [invalid, setInvalid] = useState(false)
  // Focused once the menu it came from has let go of the focus (it gives it back as it closes, to the trigger it was).
  const input = useRef<HTMLInputElement>(null)
  const focused = useRef(false)
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      input.current?.focus()
      focused.current = true
    })
    return () => cancelAnimationFrame(frame)
  }, [])
  return (
    <input ref={input} className="browser-address browser-address--editing browser-size-field" aria-label="Page size" placeholder="1024×768"
      spellCheck={false} autoCapitalize="off" autoCorrect="off" value={text} aria-invalid={invalid}
      onChange={(event) => { setText(event.target.value); setInvalid(false) }}
      onFocus={(event) => event.target.select()}
      onBlur={() => { if (focused.current) onDone(undefined) }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter') {
          event.preventDefault()
          const next = parseViewport(text)
          if (next) onDone(next)
          else setInvalid(true)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onDone(undefined)
        }
      }} />
  )
}

/**
 * Where the page is, in a quiet pill: what says little (the scheme, `localhost`, a file's folder) faint, the rest as
 * text. A click makes it a field to type in; `children` follow it, inside (where a forwarded page is from, whether the agent may use its site).
 */
function Address({ title, parts: [quiet, rest], busy, onEdit, children }: { title: string; parts: [string, string]; busy: boolean; onEdit: (() => void) | undefined; children?: ReactNode }) {
  return (
    <button type="button" className="browser-address" data-keep={ADDRESS_KEPT} title={title} aria-label="Address" onClick={onEdit} aria-disabled={!onEdit || undefined}>
      {busy ? <Spinner /> : <GlobeIcon className="browser-address__icon" size={14} aria-hidden />}
      <span className="browser-address__text"><span className="browser-address__quiet">{quiet}</span>{rest}</span>
      {children}
    </button>
  )
}

/** The address bar being typed in: the address selected, Return to go, Esc (back to the pane) or leaving it to leave it as it was. */
function AddressField({ address, blank, onGo, onCancel, onLeave }: { address: string; blank: boolean; onGo(text: string): void; onCancel(): void; onLeave(): void }) {
  const [text, setText] = useState(address)
  const input = useRef<HTMLInputElement>(null)
  // Opened by a click on the address, it's to type in; opened with a blank page, as any field on open (not under a finger).
  useEffect(() => {
    if (blank && !autoFocusOnOpen(input.current)) return
    input.current?.focus({ preventScroll: true })
    input.current?.select()
  }, [])
  return (
    <input ref={input} className="browser-address browser-address--editing" data-keep={ADDRESS_KEPT} aria-label="Address" placeholder="Search or type an address"
      spellCheck={false} autoCapitalize="off" autoCorrect="off" value={text} {...(blank ? { 'data-focus': '' } : {})}
      onChange={(event) => setText(event.target.value)}
      onFocus={(event) => event.target.select()}
      onBlur={() => { if (!blank) onLeave() }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter') {
          event.preventDefault()
          onGo(text)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          if (blank) setText('')
          else onCancel()
        }
      }} />
  )
}

/** The hosts a dev server is at: said quietly, as they say nothing of which page it is. */
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/

/** A URL as the address shows it: the scheme (and a local host) quiet, the rest (another host, the path) as text. */
function urlParts(address: string): [string, string] {
  const match = /^([a-z][\w+.-]*:\/\/)([^/?#]*)(.*)$/i.exec(address)
  if (!match) return ['', address]
  const [, scheme, host, path] = match as unknown as [string, string, string, string]
  return LOCAL.test(host) ? [scheme + host, path] : [scheme, host + path]
}

/** A file's path as the address shows it: its folder quiet, its name as text. A web page's (an HTML file's link out) as a URL. */
const pathParts = (path: string): [string, string] => {
  if (/^[a-z][\w+.-]*:/i.test(path)) return urlParts(path)
  const at = path.lastIndexOf('/') + 1
  return [path.slice(0, at), path.slice(at)]
}

/** How long a load goes unshown: one done sooner shows nothing, so it doesn't flash. */
export const SHOW_AFTER = 100
/** How long a load done shows full before it goes: its line filling, then fading (styles.css). */
export const FINISH = 500

/**
 * The load shown, by its count, while `loading` (from SHOW_AFTER in), and for FINISH once it's done; none otherwise.
 * Loading again as one finishes, the next is shown at once.
 */
export function useShownLoad(loading: boolean) {
  const [shown, setShown] = useState<number>()
  const count = useRef(0)
  const showing = useRef(shown)
  showing.current = shown
  useEffect(() => {
    if (!loading) {
      if (showing.current === undefined) return
      const timer = setTimeout(() => setShown(undefined), FINISH)
      return () => clearTimeout(timer)
    }
    const load = ++count.current
    if (showing.current !== undefined) return setShown(load)
    const timer = setTimeout(() => setShown(load), SHOW_AFTER)
    return () => clearTimeout(timer)
  }, [loading])
  return shown
}

/**
 * A load as a line along the toolbar's foot, in two parts laid over each other: one easing toward 80% from the load's
 * start (an animation of its own, the compositor's), the other at the page's `progress` as it comes. Done, it fills,
 * and fades. Under reduced motion it neither eases nor fades: a short line, the progress over it in steps.
 */
function LoadBar({ loading, progress }: { loading: boolean; progress: number | undefined }) {
  const now = loading ? progress ?? 0 : 1
  return (
    <div className={`browser-load ${loading ? '' : 'is-done'}`} role="progressbar" aria-label="Loading" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(now * 100)}>
      <i className="browser-load__wait" style={{ animationDelay: `-${SHOW_AFTER}ms` }} />
      <i className="browser-load__now" style={{ transform: `scaleX(${now})` }} />
    </div>
  )
}

/** In place of the globe while a page loads: the app's spinner. */
export const Spinner = () => <Glyph shape="working" className="browser-spinner" />

/** The pane has the keyboard, its page doesn't: Return passes it in. */
const ReturnHint = () => <span className="browser-hint" data-keep="0">{keyLabel('enter')} to use the page</span>
