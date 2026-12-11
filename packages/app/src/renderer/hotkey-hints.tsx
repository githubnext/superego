// Hotkey hints: hold the command key (⌘, Ctrl off macOS) a moment, alone, and every control a shortcut reaches shows
// it as a keycap at its top-left corner; let go and they're gone. Another key or a click first cancels it (that was a
// shortcut, or ⌘-click); so does the window losing the keyboard, or any event saying the key's up. "Show shortcuts on
// controls" (⌘K) keeps them up without holding anything, until it's run again or Esc.
//
// What has a shortcut says so itself: `data-shortcut` (and `aria-keyshortcuts`, `shortcutAttributes` from @superegotools/ui),
// its label as `useShortcut` has it from the actions' bindings and the user's keymap. A Tooltip with `keys` (every
// IconButton with one) puts it on its control; so no list here can drift from what the keys do.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { commandKey } from '../shared/shortcuts.ts'

/** How long the command key is held, alone, before the hints show (ms). */
export const HOLD_MS = 500

// ── Whether they show: held (the key, now) or kept (the command), the window's, outside any component.
let held = false
let kept = false
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
const changed = () => { for (const listener of listeners) listener() }
const setHeld = (to: boolean) => { if (held !== to) { held = to; changed() } }

/** Keep the hints up without holding a key, or stop (toggled, unless `to` is given). */
export function toggleHotkeyHints(to = !kept) {
  if (kept === to) return
  kept = to
  changed()
}
/** Whether the hints show, as it changes. */
export const useHotkeyHints = () => useSyncExternalStore(subscribe, () => held || kept)

type KeyPress = Pick<KeyboardEvent, 'key' | 'repeat' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>
const MODIFIERS = new Set(['Meta', 'Control', 'Alt', 'Shift', 'AltGraph', 'OS'])

type Modifiers = Pick<KeyboardEvent, 'metaKey' | 'ctrlKey'>

/**
 * Holding `key` alone for `delay` ms: `onChange(true)` then, `onChange(false)` once it's let go or something else
 * happens. Before then, any other key (another modifier too: a chord on its way) or `interrupt` cancels it. Once
 * shown, a modifier added (⇧ on the way to ⌘⇧P) keeps it; any other key hides it, as its shortcut runs. Held while a
 * pointer's pressed (`pressing`), it's part of a drag (⌘ to drag a thing on the canvas freely): it starts nothing.
 *
 * Whether the key is down is read off every event that says (`sense`: a key, the pointer moving), not only its own
 * keyup: macOS keeps some from the page. ⌘⇥ (the app switcher) takes the ⇥ and, back in this app, the ⌘'s release
 * too. And a hold doesn't outlive the window losing the keyboard (`away`): nor does a press of the key begun before
 * it, which is back down only once it's been seen up.
 */
export function holdWatcher({ key, delay = HOLD_MS, onChange }: { key: string; delay?: number; onChange(held: boolean): void }) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let on = false
  let stale = false
  let pressed = false
  const down = (event: Modifiers) => key === 'Meta' ? event.metaKey : event.ctrlKey
  const stop = () => {
    clearTimeout(timer)
    timer = undefined
    if (on) { on = false; onChange(false) }
  }
  const sense = (event: Modifiers) => {
    if (down(event)) return
    stale = false
    stop()
  }
  return {
    keydown(event: KeyPress) {
      if (event.key !== key) {
        sense(event)
        if (on && MODIFIERS.has(event.key)) return
        return stop()
      }
      if (event.repeat || timer || on || stale || pressed) return
      if (event.altKey || event.shiftKey || (key === 'Meta' ? event.ctrlKey : event.metaKey)) return
      timer = setTimeout(() => { timer = undefined; on = true; onChange(true) }, delay)
    },
    keyup(event: Pick<KeyboardEvent, 'key'> & Modifiers) {
      if (event.key !== key) return sense(event)
      stale = false
      stop()
    },
    /** Any other event that says whether the key is down (the pointer moving, a wheel). */
    sense,
    /** A click. */
    interrupt: stop,
    /** The window losing the keyboard, or going out of sight. */
    away() { stale = true; pressed = false; stop() },
    /** A pointer pressed (the start of a click, or of a drag), or none any more. */
    pressing(down: boolean) { pressed = down },
  }
}

// ── Where each goes: its target's top-left corner, unless another's there.
export type Box = { x: number; y: number; w: number; h: number }
export type Size = { w: number; h: number }
const GAP = 2
const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x + a.w + GAP, b.x + b.w + GAP) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h + GAP, b.y + b.h + GAP) - Math.max(a.y, b.y))

/**
 * Each hint's place, for targets (their visible boxes) and the hints' sizes, inside `bounds`. Top-left corner first,
 * a little over it; taken (a row of small icon buttons), the bottom-left corner, so neighbours alternate; then along
 * the top past what's in the way, while still over the target; else wherever overlaps least. Top to bottom, left to right.
 */
export function placeHints(targets: readonly Box[], sizes: readonly Size[], bounds: Size): { x: number; y: number }[] {
  const order = targets.map((_, i) => i).sort((a, b) => targets[a]!.y - targets[b]!.y || targets[a]!.x - targets[b]!.x)
  const placed: Box[] = []
  const out: { x: number; y: number }[] = new Array(targets.length)
  for (const i of order) {
    const t = targets[i]!, s = sizes[i]!
    const at = (x: number, y: number): Box => ({
      x: Math.round(Math.max(GAP, Math.min(x, bounds.w - s.w - GAP))), y: Math.round(Math.max(GAP, Math.min(y, bounds.h - s.h - GAP))), w: s.w, h: s.h,
    })
    const top = at(t.x - 4, t.y - 5)
    const candidates = [top, at(t.x - 4, t.y + t.h - s.h + 8)]
    for (let along = top, n = 0; n < 4; n++) {
      const hit = placed.find((p) => overlap(p, along) > 0)
      if (!hit) break
      along = at(hit.x + hit.w + GAP, top.y)
      if (along.x > t.x + t.w || along.x === hit.x) break
      candidates.push(along)
    }
    const clash = (c: Box) => placed.reduce((sum, p) => sum + overlap(p, c), 0)
    const best = candidates.find((c) => clash(c) === 0) ?? candidates.reduce((a, b) => clash(b) < clash(a) ? b : a)
    placed.push(best)
    out[i] = { x: best.x, y: best.y }
  }
  return out
}

// ── What's drawn: the controls marked, as far as they can be seen.
type Target = { el: HTMLElement; label: string; id: number }
const ids = new WeakMap<HTMLElement, number>()
let nextId = 0
const idOf = (el: HTMLElement) => ids.get(el) ?? (ids.set(el, ++nextId), nextId)

/** The part of `el` that shows: its box, cut by the window and by what scrolls or clips around it; none if nothing does. */
export function visibleBox(el: HTMLElement): Box | undefined {
  const r = el.getBoundingClientRect()
  let left = Math.max(r.left, 0), top = Math.max(r.top, 0)
  let right = Math.min(r.right, window.innerWidth), bottom = Math.min(r.bottom, window.innerHeight)
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const style = getComputedStyle(p)
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue
    const c = p.getBoundingClientRect()
    left = Math.max(left, c.left); top = Math.max(top, c.top); right = Math.min(right, c.right); bottom = Math.min(bottom, c.bottom)
  }
  return right - left >= 4 && bottom - top >= 4 ? { x: left, y: top, w: right - left, h: bottom - top } : undefined
}

/** The controls marked with a shortcut that can be seen and used now. */
export function hintTargets(root: ParentNode = document): Target[] {
  return [...root.querySelectorAll<HTMLElement>('[data-shortcut]')].flatMap((el) => {
    const label = el.dataset.shortcut
    if (!label || el.closest('[inert], [aria-hidden="true"], .hotkey-hints')) return []
    if (el.matches(':disabled, [aria-disabled="true"]')) return []
    if (el.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false) return []
    return [{ el, label, id: idOf(el) }]
  })
}

/** The window's hotkey hints: listens for the held key always, draws the hints while they show. */
export function HotkeyHints() {
  const shown = useHotkeyHints()
  useEffect(() => {
    const watcher = holdWatcher({ key: commandKey(), onChange: setHeld })
    const down = (event: KeyboardEvent) => {
      watcher.keydown(event)
      if (event.key === 'Escape' && kept) toggleHotkeyHints(false)
    }
    const press = (event: PointerEvent) => { watcher.sense(event); watcher.interrupt(); watcher.pressing(true) }
    const release = (event: PointerEvent) => watcher.pressing(event.type !== 'pointercancel' && event.buttons !== 0)
    const hidden = () => { if (document.visibilityState === 'hidden') watcher.away() }
    // Input caught on its way down (a control stopping it still tells); focus and blur not, being the window's own
    // only (an element's would reach a capturing listener too).
    const capture = { capture: true, passive: true } as const
    const listen: [EventTarget, string, (event: never) => void, AddEventListenerOptions?][] = [
      [window, 'keydown', down, capture], [window, 'keyup', watcher.keyup, capture], [window, 'pointerdown', press, capture],
      [window, 'pointerup', release, capture], [window, 'pointercancel', release, capture],
      [window, 'pointermove', watcher.sense, capture], [window, 'wheel', watcher.sense, capture],
      [window, 'blur', watcher.away], [window, 'focus', watcher.away], [document, 'visibilitychange', hidden],
    ]
    for (const [target, type, listener, options] of listen) target.addEventListener(type, listener as EventListener, options)
    return () => {
      watcher.interrupt()
      for (const [target, type, listener, options] of listen) target.removeEventListener(type, listener as EventListener, options)
    }
  }, [])
  return shown ? <HintLayer /> : null
}

function HintLayer() {
  const layer = useRef<HTMLDivElement>(null)
  const [targets, setTargets] = useState<Target[]>([])
  // Found again as the window changes under them (a pane opened, a row scrolled), once a frame at most.
  useEffect(() => {
    let frame = 0
    const find = () => { frame = 0; setTargets(hintTargets()) }
    const soon = () => { if (!frame) frame = requestAnimationFrame(find) }
    find()
    const observer = new MutationObserver((records) => { if (records.some((r) => !layer.current?.contains(r.target))) soon() })
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-shortcut', 'class', 'style', 'hidden', 'disabled', 'inert'] })
    window.addEventListener('resize', soon)
    window.addEventListener('scroll', soon, true)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', soon)
      window.removeEventListener('scroll', soon, true)
    }
  }, [])
  // Placed before they're painted: measured, then moved.
  useLayoutEffect(() => {
    const hints = [...(layer.current?.children ?? [])] as HTMLElement[]
    const boxes = targets.map((t) => visibleBox(t.el))
    const shown = targets.flatMap((_, i) => boxes[i] ? [i] : [])
    const places = placeHints(shown.map((i) => boxes[i]!), shown.map((i) => ({ w: hints[i]!.offsetWidth, h: hints[i]!.offsetHeight })),
      { w: window.innerWidth, h: window.innerHeight })
    hints.forEach((hint) => hint.classList.remove('is-placed'))
    shown.forEach((i, n) => {
      const hint = hints[i]!
      hint.style.left = `${places[n]!.x}px`
      hint.style.top = `${places[n]!.y}px`
      hint.classList.add('is-placed')
    })
  }, [targets])
  return createPortal(
    // Each hint an overlay of its own (web-view.tsx's OVERLAYS), not the layer: a page in a pane goes to its still only
    // where a hint is over it.
    <div ref={layer} className="hotkey-hints" aria-hidden>
      {targets.map((t) => <kbd key={t.id} className="hotkey-hint" data-superego-overlay>{t.label}</kbd>)}
    </div>,
    document.body,
  )
}
