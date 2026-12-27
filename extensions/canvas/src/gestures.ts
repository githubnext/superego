// Pointer and gesture state machine for the canvas board: explicit interaction modes (idle, pan, pinch, marquee, move,
// resize, ellipse, pen, pin), pure geometry/snap transitions, and the hook that drives pointer events on the board.
import { useRef, useState, type RefObject } from 'react'
import { boundsOf, intersects, placeByHand, type Arranged, type Heights, type Item, type Rect } from './model.ts'
import { GRID, snapMove, snapResize, type Guide } from './snap.ts'
import type { Canvas, Pos, Shape } from './shared.ts'

export type View = { x: number; y: number; z: number }
export type Tool = 'select' | 'hand' | 'comment' | 'ellipse' | 'pen'

export const MIN_Z = 0.02
export const MAX_Z = 4
export const clampZ = (z: number) => Math.min(MAX_Z, Math.max(MIN_Z, z))
export const r3 = (n: number) => Math.round(n * 1000) / 1000

/** A Mac's ⌃-click is a right-click: the context menu's, not a press on the board. */
export const MAC = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform || navigator.userAgent)
/** Held while dragging or resizing, it goes where it's put, unsnapped: the command key (⌘, Ctrl off macOS). */
export const FREE_KEY = MAC ? 'Meta' : 'Control'
export const FREE_LABEL = MAC ? '⌘' : 'Ctrl'
export const freeHeld = (e: { metaKey: boolean; ctrlKey: boolean }) => MAC ? e.metaKey : e.ctrlKey

/** How far a press goes before it's a drag rather than a tap: a finger wobbles more than a mouse. */
export const SLOP = { mouse: 3, touch: 8 }
/** Two taps this close in time (ms) and place (px) are a double tap. */
export const DOUBLE_TAP = { ms: 350, px: 30 }

export type Point = { x: number; y: number }
export type TapRecord = { key: string; at: number; x: number; y: number }

export type Gesture =
  | { kind: 'idle' }
  /** The view dragged by one pointer (`id`), from where it was last (`lx`, `ly`). A finger's on the empty board (`tap`) clears the selection if it's lifted without moving. */
  | { kind: 'pan'; id: number; sx: number; sy: number; lx: number; ly: number; moved: boolean; tap?: boolean }
  /** Two fingers: the view zoomed by how far apart they are and moved with the point between them (in the board's box). */
  | { kind: 'pinch'; mx: number; my: number; dist: number }
  | { kind: 'marquee'; x0: number; y0: number; x1: number; y1: number; base: Set<string> }
  /**
   * Items moved, once the press has gone past its slop; `before` is the selection the press changed, back if it's
   * cancelled. `dx`, `dy` as snapped, with the `guides` of what it's lined up with; `cx`, `cy`: where the pointer was last.
   */
  | { kind: 'move'; sx: number; sy: number; cx: number; cy: number; dx: number; dy: number; guides: Guide[]; keys: string[]; moved: boolean; tap: string; slop: number; touch: boolean; before: Set<string> }
  | { kind: 'resize'; key: string; sx: number; cx: number; start: Rect; w: number; guides: Guide[] }
  | { kind: 'ellipse'; x0: number; y0: number; x1: number; y1: number }
  | { kind: 'pen'; points: [number, number][] }
  /** A finger with the comment tool: a pin where it's lifted, unless it moved (then it pans). */
  | { kind: 'pin'; id: number; sx: number; sy: number; on: string; x: number; y: number }

export const IDLE: Gesture = { kind: 'idle' }

/** Two fingers moved: the view zoomed about where they were by how much further apart they are, and moved with them. */
export function pinchView(v: View, from: { mx: number; my: number; dist: number }, to: { mx: number; my: number; dist: number }): View {
  const z = clampZ(v.z * (from.dist > 0 ? to.dist / from.dist : 1))
  const k = z / v.z
  return { z, x: to.mx - (from.mx - v.x) * k, y: to.my - (from.my - v.y) * k }
}

/** The first two pointers down: the point between them in the board's box, and how far apart they are. */
export function pointerPair(pointers: ReadonlyMap<number, Point>, boxRect: { left: number; top: number }) {
  const [p, q] = [...pointers.values()] as [Point, Point]
  return { mx: (p.x + q.x) / 2 - boxRect.left, my: (p.y + q.y) / 2 - boxRect.top, dist: Math.hypot(p.x - q.x, p.y - q.y) }
}

/** Next gesture when one pointer leaves during a pinch: two+ still pinch, one pans on, none returns to idle. */
export function afterPinchGesture(pointers: ReadonlyMap<number, Point>, boxRect: { left: number; top: number }): Gesture {
  const left = [...pointers]
  if (left.length >= 2) return { kind: 'pinch', ...pointerPair(pointers, boxRect) }
  const [id, p] = left[0] ?? []
  return p && id !== undefined ? { kind: 'pan', id, sx: p.x, sy: p.y, lx: p.x, ly: p.y, moved: true } : IDLE
}

/** Two consecutive finger taps on the same key, close enough in time and place, count as a double tap. */
export function detectDoubleTap(prev: TapRecord | undefined, now: TapRecord): { twice: boolean; next: TapRecord | undefined } {
  const twice = Boolean(prev && prev.key === now.key && now.at - prev.at <= DOUBLE_TAP.ms && Math.hypot(now.x - prev.x, now.y - prev.y) <= DOUBLE_TAP.px)
  return { twice, next: twice ? undefined : now }
}

export const normRect = (g: { x0: number; y0: number; x1: number; y1: number }): Rect =>
  ({ x: Math.min(g.x0, g.x1), y: Math.min(g.y0, g.y1), w: Math.abs(g.x1 - g.x0), h: Math.abs(g.y1 - g.y0) })

export const fracOf = (r: Rect, x: number, y: number): [number, number] => [r3((x - r.x) / r.w), r3((y - r.y) / r.h)]

/** The frame under a world point, else the nearest within reach. */
export function frameAt(items: Item[], z: number, x: number, y: number, reach = 240): Item | undefined {
  let best: Item | undefined
  let bestD = reach / z
  for (const i of items) {
    if (i.kind !== 'frame') continue
    const r = i.rect
    const d = Math.hypot(Math.max(r.x - x, 0, x - (r.x + r.w)), Math.max(r.y - y, 0, y - (r.y + r.h)))
    if (d === 0) return i
    if (d < bestD) { bestD = d; best = i }
  }
  return best
}

export function anchorOf(shape: Shape, r: Rect): [number, number] {
  // A circle's pin sits on its rim, up and to the right; a stroke's where it ended.
  if (shape.kind === 'ellipse') return [r.x + (shape.x + shape.w * (0.5 + 0.5 * Math.SQRT1_2)) * r.w, r.y + (shape.y + shape.h * (0.5 - 0.5 * Math.SQRT1_2)) * r.h]
  if (shape.kind === 'pen') { const p = shape.points.at(-1) ?? [0, 0]; return [r.x + p[0] * r.w, r.y + p[1] * r.h] }
  return [r.x + shape.x * r.w, r.y + shape.y * r.h]
}

/** A stroke through its points, smoothed: quadratic curves through the midpoints, after thinning points too close. */
export function smoothPath(points: [number, number][]): string {
  const pts: [number, number][] = []
  for (const p of points) {
    const last = pts.at(-1)
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1.5) pts.push(p)
  }
  if (pts.length < 3) return pts.length ? `M${pts.map((p) => p.join(',')).join(' L')}` : ''
  let d = `M${pts[0]![0]},${pts[0]![1]}`
  for (let i = 1; i < pts.length - 1; i++) {
    const [x, y] = pts[i]!, [nx, ny] = pts[i + 1]!
    d += ` Q${x},${y} ${(x + nx) / 2},${(y + ny) / 2}`
  }
  const end = pts.at(-1)!
  return `${d} L${end[0]},${end[1]}`
}

/**
 * A move or a resize with the pointer at `cx`, `cy`: snapped, unless `free` (the command key held), to the grid and
 * lined up with what's near it in view.
 */
export function shapeGesture<G extends Extract<Gesture, { kind: 'move' | 'resize' }>>(
  g: G, cx: number, cy: number, free: boolean,
  ctx: { a: Arranged; view: View; size: { w: number; h: number }; snap: boolean },
): G {
  const { a, view, size, snap } = ctx
  const near = (skip: (key: string) => boolean) => {
    const seen = { x: -view.x / view.z, y: -view.y / view.z, w: size.w / view.z, h: size.h / view.z }
    // (Not laid out yet, what's in view isn't known: all of it.)
    return a.items.filter((i) => !skip(i.key) && (!size.w || intersects(i.rect, seen))).map((i) => i.rect)
  }
  const on = snap && !free
  if (g.kind === 'resize') {
    const w = Math.max(60, g.start.w + (cx - g.sx) / view.z)
    const item = a.byKey.get(g.key)
    const ratio = item?.kind === 'frame' ? item.frame.viewport.height / Math.max(item.frame.viewport.width, 1) : undefined
    const s = on ? snapResize(g.start, w, near((k) => k === g.key), { z: view.z, grid: GRID, ratio, least: 60 }) : { w, guides: [] }
    return { ...g, cx, w: s.w, guides: s.guides }
  }
  const moved = g.moved || Math.hypot(cx - g.sx, cy - g.sy) > g.slop
  let dx = (cx - g.sx) / view.z, dy = (cy - g.sy) / view.z
  let guides: Guide[] = []
  const rects = g.keys.flatMap((k) => a.byKey.get(k)?.rect ?? [])
  if (on && moved && rects.length) {
    const b = boundsOf(rects)
    const keys = new Set(g.keys)
    const s = snapMove({ ...b, x: b.x + dx, y: b.y + dy }, near((k) => keys.has(k)), { z: view.z, grid: GRID })
    dx += s.dx
    dy += s.dy
    guides = s.guides
  }
  return { ...g, cx, cy, dx, dy, guides, moved }
}

type BoardGesturesContext = {
  box: RefObject<HTMLDivElement | null>
  canvas: Canvas
  a: Arranged
  heights: Heights
  view: View
  size: { w: number; h: number }
  tool: Tool
  panning: boolean
  snap: boolean
  selected: Set<string>
  ours(e: React.SyntheticEvent): boolean
  toWorld(cx: number, cy: number): [number, number]
  setView(next: View | ((v: View) => View)): void
  setSelected(next: Set<string>): void
  setMarkSel(id: string | undefined): void
  setPinDraft(draft: { on: string; x: number; y: number } | undefined): void
  setOpenPin(id: string | undefined): void
  setFocus(id: string | undefined): void
  setToast(message: string | undefined): void
  openNote(id: string): void
  place(want: Map<string, Pos>): void
  onMark(on: string, shape: Shape): Promise<string | undefined> | void
}

/**
 * Owns the active board gesture and pointer tracking: every pointer event transitions through one explicit `Gesture`
 * state machine (`idle` | `pan` | `pinch` | `marquee` | `move` | `resize` | `ellipse` | `pen` | `pin`).
 */
export function useBoardGestures(ctx: BoardGesturesContext) {
  // The gesture under way, and the pointers down on the board: read as events come, before React draws again.
  const [gesture, setGestureState] = useState<Gesture>(IDLE)
  const live = useRef<Gesture>(IDLE)
  const setGesture = (next: Gesture) => { live.current = next; setGestureState(next) }
  // A Pencil owns the stroke, even if a palm landed first. Picking a tool again lets a finger draw again.
  const pencil = useRef(false)
  const pointers = useRef(new Map<number, Point>())
  /** The last pointer's kind (a finger's double tap is the board's own), and the last tap of a finger on an item. */
  const lastPointer = useRef('mouse')
  const lastTap = useRef<TapRecord | undefined>(undefined)

  const boxRect = () => ctx.box.current!.getBoundingClientRect()

  /** The gesture under way dropped, leaving nothing behind: no mark, no move, the selection as it was before it. */
  function abandon() {
    const g = live.current
    if (g.kind === 'marquee') ctx.setSelected(g.base)
    if (g.kind === 'move') ctx.setSelected(g.before)
    setGesture(IDLE)
  }

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement
    if (!ctx.ours(e) || target.closest('[data-sc-stop]')) return
    e.preventDefault()
    // A right-click (a Mac's ⌃-click) is the item's menu's alone: no marquee, no move, no pan.
    if (e.button !== 0 && e.button !== 1) return
    if (MAC && e.button === 0 && e.ctrlKey && e.pointerType === 'mouse') return
    const touch = e.pointerType === 'touch'
    const pen = e.pointerType === 'pen'
    if (pointers.current.size && lastPointer.current === 'pen') return
    if (pen) {
      pencil.current = true
      if (pointers.current.size) { pointers.current.clear(); abandon() }
    }
    ctx.box.current?.focus({ preventScroll: true })
    ctx.setOpenPin(undefined)
    lastPointer.current = e.pointerType
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* a synthetic pointer, or one already gone: its events come to the board anyway */ }
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    // A second pointer: whatever the first began is dropped, and the two pinch and pan the view.
    if (pointers.current.size >= 2) { abandon(); setGesture({ kind: 'pinch', ...pointerPair(pointers.current, boxRect()) }); return }
    const [wx, wy] = ctx.toWorld(e.clientX, e.clientY)
    const pan = (tap?: boolean): Gesture => ({ kind: 'pan', id: e.pointerId, sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY, moved: false, tap })
    if (e.button === 1 || ctx.panning || (touch && pencil.current)) { setGesture(pan()); return }
    const handle = target.closest<HTMLElement>('[data-sc-resize]')?.dataset.scResize
    if (handle && !pen) {
      const item = ctx.a.byKey.get(handle)
      if (item) setGesture({ kind: 'resize', key: handle, sx: e.clientX, cx: e.clientX, start: item.rect, w: item.rect.w, guides: [] })
      return
    }
    if (ctx.tool === 'comment') {
      if (target.closest('[data-sc-item^="p:"]')) { ctx.setToast('Pins go on a frame or a note, or beside a frame.'); return }
      // On one of the agent's notes: a pin about it. Else on the frame under it or nearest.
      const noteKey = target.closest<HTMLElement>('[data-sc-item^="c:"]')?.dataset.scItem
      const f = noteKey ? ctx.a.byKey.get(noteKey) : frameAt(ctx.a.items, ctx.view.z, wx, wy)
      if (!f) { if (touch) setGesture(pan()); else ctx.setToast('Pins go on a frame or a note, or beside a frame.'); return }
      const [fx, fy] = fracOf(f.rect, wx, wy)
      // A finger's pin waits for it to lift: it may be the start of a pan, or of a pinch.
      if (touch || pen) setGesture({ kind: 'pin', id: e.pointerId, sx: e.clientX, sy: e.clientY, on: f.id, x: fx, y: fy })
      else ctx.setPinDraft({ on: f.id, x: fx, y: fy })
      return
    }
    if (ctx.tool === 'ellipse') { setGesture({ kind: 'ellipse', x0: wx, y0: wy, x1: wx, y1: wy }); return }
    if (ctx.tool === 'pen' || pen) { setGesture({ kind: 'pen', points: [[wx, wy]] }); return }
    // Select.
    const markId = target.closest<HTMLElement>('[data-sc-mark]')?.dataset.scMark
    if (markId) { ctx.setMarkSel(markId); ctx.setSelected(new Set()); return }
    ctx.setMarkSel(undefined)
    const key = target.closest<HTMLElement>('[data-sc-item]')?.dataset.scItem
    if (!key) {
      // A finger on the empty board pans it (as on any phone's map); a mouse draws a marquee.
      if (touch) { setGesture(pan(true)); return }
      const base = e.shiftKey || e.metaKey ? new Set(ctx.selected) : new Set<string>()
      if (!e.shiftKey && !e.metaKey) ctx.setSelected(base)
      setGesture({ kind: 'marquee', x0: wx, y0: wy, x1: wx, y1: wy, base })
      return
    }
    let next = ctx.selected
    if (e.shiftKey || e.metaKey) {
      next = new Set(ctx.selected)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      ctx.setSelected(next)
      if (!next.has(key)) return
    } else if (!ctx.selected.has(key)) {
      next = new Set([key])
      ctx.setSelected(next)
    }
    setGesture({ kind: 'move', sx: e.clientX, sy: e.clientY, cx: e.clientX, cy: e.clientY, dx: 0, dy: 0, guides: [], keys: [...next], moved: false, tap: key, slop: touch ? SLOP.touch : SLOP.mouse, touch, before: ctx.selected })
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const at = pointers.current.get(e.pointerId)
    if (!at) return
    at.x = e.clientX
    at.y = e.clientY
    const g = live.current
    switch (g.kind) {
      case 'idle': return
      case 'pinch': {
        const now = pointerPair(pointers.current, boxRect())
        ctx.setView((v) => pinchView(v, g, now))
        setGesture({ ...g, ...now })
        return
      }
      case 'pin': {
        if (Math.hypot(e.clientX - g.sx, e.clientY - g.sy) <= SLOP.touch) return
        ctx.setView((v) => ({ ...v, x: v.x + e.clientX - g.sx, y: v.y + e.clientY - g.sy }))
        setGesture({ kind: 'pan', id: g.id, sx: g.sx, sy: g.sy, lx: e.clientX, ly: e.clientY, moved: true })
        return
      }
      case 'pan': {
        if (e.pointerId !== g.id) return
        const dx = e.clientX - g.lx, dy = e.clientY - g.ly
        ctx.setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }))
        setGesture({ ...g, lx: e.clientX, ly: e.clientY, moved: g.moved || Math.hypot(e.clientX - g.sx, e.clientY - g.sy) > SLOP.touch })
        return
      }
      case 'move':
      case 'resize':
        setGesture(shapeGesture(g, e.clientX, e.clientY, freeHeld(e), ctx))
        return
      case 'marquee': {
        const [wx, wy] = ctx.toWorld(e.clientX, e.clientY)
        const next = { ...g, x1: wx, y1: wy }
        setGesture(next)
        const r = normRect(next)
        const hit = new Set(g.base)
        for (const i of ctx.a.items) if (intersects(i.rect, r)) hit.add(i.key)
        ctx.setSelected(hit)
        return
      }
      case 'ellipse': {
        const [wx, wy] = ctx.toWorld(e.clientX, e.clientY)
        setGesture({ ...g, x1: wx, y1: wy })
        return
      }
      case 'pen': {
        const [wx, wy] = ctx.toWorld(e.clientX, e.clientY)
        const last = g.points.at(-1)!
        if (Math.hypot(wx - last[0], wy - last[1]) * ctx.view.z > 2) setGesture({ ...g, points: [...g.points, [wx, wy]] })
        return
      }
    }
  }

  /** A pointer gone without being lifted (the browser took it, or its capture was lost): what it was doing is dropped. */
  function onPointerLost(e: React.PointerEvent<HTMLDivElement>) {
    if (!pointers.current.delete(e.pointerId)) return
    if (live.current.kind === 'pinch') setGesture(afterPinchGesture(pointers.current, boxRect()))
    else if (!pointers.current.size) abandon()
  }

  function onPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (!pointers.current.delete(e.pointerId)) return
    const g = live.current
    if (g.kind === 'pinch') { setGesture(afterPinchGesture(pointers.current, boxRect())); return }
    if (pointers.current.size) return
    setGesture(IDLE)
    switch (g.kind) {
      case 'idle':
      case 'marquee':
        return
      case 'pan':
        if (g.tap && !g.moved) ctx.setSelected(new Set())
        return
      case 'pin':
        ctx.setPinDraft({ on: g.on, x: g.x, y: g.y })
        return
      case 'move':
        if (g.moved) {
          const want = new Map<string, Pos>()
          for (const key of g.keys) {
            const r = ctx.a.byKey.get(key)?.rect
            if (r) want.set(key, { x: Math.round(r.x + g.dx), y: Math.round(r.y + g.dy), w: Math.round(r.w) })
          }
          ctx.place(placeByHand(ctx.canvas, ctx.heights, want))
          return
        }
        // A note pressed and let go where it was: read it.
        if (g.tap.startsWith('c:')) { ctx.openNote(g.tap.slice(2)); return }
        // A frame tapped twice by a finger: focused (a mouse's double click is the browser's dblclick).
        if (g.touch && g.tap.startsWith('f:')) {
          const tap = detectDoubleTap(lastTap.current, { key: g.tap, at: Date.now(), x: e.clientX, y: e.clientY })
          lastTap.current = tap.next
          if (tap.twice) ctx.setFocus(g.tap.slice(2))
        }
        return
      case 'resize':
        ctx.place(placeByHand(ctx.canvas, ctx.heights, new Map([[g.key, { x: Math.round(g.start.x), y: Math.round(g.start.y), w: Math.round(g.w) }]])))
        return
      case 'ellipse': {
        const r = normRect(g)
        if (r.w * ctx.view.z < 6 || r.h * ctx.view.z < 6) return
        const f = frameAt(ctx.a.items, ctx.view.z, r.x + r.w / 2, r.y + r.h / 2)
        if (!f) { ctx.setToast('Marks go on frames.'); return }
        const [fx, fy] = fracOf(f.rect, r.x, r.y)
        void Promise.resolve(ctx.onMark(f.id, { kind: 'ellipse', x: fx, y: fy, w: r3(r.w / f.rect.w), h: r3(r.h / f.rect.h) })).then((id) => { if (id) { ctx.setMarkSel(id); ctx.setOpenPin(id) } })
        return
      }
      case 'pen': {
        if (g.points.length < 2) return
        const f = frameAt(ctx.a.items, ctx.view.z, g.points[0]![0], g.points[0]![1])
        if (!f) { ctx.setToast('Marks go on frames.'); return }
        void Promise.resolve(ctx.onMark(f.id, { kind: 'pen', points: g.points.map(([x, y]) => fracOf(f.rect, x, y)) })).then((id) => { if (id) { ctx.setMarkSel(id); ctx.setOpenPin(id) } })
        return
      }
    }
  }

  /** The command key pressed or let go mid-drag: what's dragged snaps again, or goes free, where the pointer is. */
  function onFreeKey(e: React.KeyboardEvent<HTMLDivElement>) {
    const g = live.current
    if (e.key !== FREE_KEY || (g.kind !== 'move' && g.kind !== 'resize')) return false
    setGesture(shapeGesture(g, g.cx, g.kind === 'move' ? g.cy : 0, e.type === 'keydown', ctx))
    return true
  }

  return { gesture, lastPointer, allowFinger: () => { pencil.current = false }, reset: () => setGesture(IDLE), onPointerDown, onPointerMove, onPointerUp, onPointerLost, onFreeKey }
}
