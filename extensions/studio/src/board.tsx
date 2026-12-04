// The free canvas: frames as images on a plain board (a label above each, nothing on them), pan and zoom, select (click,
// shift-click, a marquee), move, resize, pins and marks on frames, curves of what was made from what, a prompt bar that
// takes the selected frames as its inputs, and a focused view of one frame. React only: the Studio pane and the lab
// mount it, each giving it the canvas and what to do with each change.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { pending, type Canvas, type Frame, type Mark, type Pos, type Shape, type Viewport } from './shared.ts'
import {
  arrange, boundsOf, edgesOf, frameHeight, frameTitle, intersects, keyOf, type Arranged, type Heights, type Item, type Rect,
} from './model.ts'

export type View = { x: number; y: number; z: number }
export type Tool = 'select' | 'hand' | 'comment' | 'ellipse' | 'pen'

export type PromptOptions = { n: number; size: Viewport; quality: 'low' | 'medium' | 'high' }
export type PromptAsk = { prompt: string; inputs: string[]; options: PromptOptions; centre: { x: number; y: number } }

export type BoardProps = {
  canvas: Canvas
  /** A frame's picture, once it has one. */
  srcOf(frame: Frame): string | undefined
  /** Why a frame's picture couldn't be had, when it couldn't. */
  problemOf?(frame: Frame): string | undefined
  /** Items put by hand (by item key). */
  onPlace(positions: Map<string, Pos>): void
  onMark(frame: string, shape: Shape, text?: string): Promise<string | undefined> | void
  onEditMark(mark: string, change: { text?: string; shape?: Shape }): void
  onUnmark(mark: string): void
  /** Take frames off the canvas. */
  onRemove?(frames: string[]): void
  /** Generate from a prompt and the selected frames. Without it, no prompt bar. */
  onPrompt?(ask: PromptAsk): void
  /** Send the pending marks (the head's button). */
  onSend?(): void
  markdown(text: string): ReactNode
  /** Where the view starts, and where it's kept. */
  view?: View
  onView?(view: View): void
  /** Over the top right. */
  extra?: ReactNode
  /** A picker of one of a few options (the prompt's count, shape, quality): the host's own, else a pill with a menu. */
  Choice?: ChoiceComponent
}

export type ChoiceOption<T> = { value: T; label: string; short?: string; hint?: string; icon?: ReactNode }
export type ChoiceProps<T> = { label: string; value: T; options: ChoiceOption<T>[]; onChange(value: T): void }
export type ChoiceComponent = <T extends string | number>(props: ChoiceProps<T>) => ReactNode

/** Room kept around what's fitted into view, and at the foot for the prompt bar. */
const FIT_PAD = 80
const FIT_FOOT = 60
const MIN_Z = 0.04
const MAX_Z = 4
const clampZ = (z: number) => Math.min(MAX_Z, Math.max(MIN_Z, z))
const r3 = (n: number) => Math.round(n * 1000) / 1000

const SIZES: { label: string; size: Viewport }[] = [
  { label: 'Square', size: { width: 1024, height: 1024 } },
  { label: 'Landscape', size: { width: 1536, height: 1024 } },
  { label: 'Portrait', size: { width: 1024, height: 1536 } },
]

type Gesture =
  | { kind: 'pan'; sx: number; sy: number; view: View }
  | { kind: 'marquee'; x0: number; y0: number; x1: number; y1: number; base: Set<string> }
  | { kind: 'move'; sx: number; sy: number; dx: number; dy: number; keys: string[]; moved: boolean }
  | { kind: 'resize'; key: string; sx: number; start: Rect; w: number }
  | { kind: 'ellipse'; x0: number; y0: number; x1: number; y1: number }
  | { kind: 'pen'; points: [number, number][] }

/** Heights of cards and brief notes, measured as they render. */
function useHeights(): [Heights, (key: string) => (el: HTMLElement | null) => void] {
  const [heights, setHeights] = useState<Heights>({})
  const observers = useRef(new Map<string, ResizeObserver>())
  useEffect(() => () => { for (const o of observers.current.values()) o.disconnect() }, [])
  const measure = useCallback((key: string) => (el: HTMLElement | null) => {
    observers.current.get(key)?.disconnect()
    observers.current.delete(key)
    if (!el || typeof ResizeObserver === 'undefined') return
    const o = new ResizeObserver(() => {
      const h = el.offsetHeight
      setHeights((all) => all[key] === h ? all : { ...all, [key]: h })
    })
    o.observe(el)
    observers.current.set(key, o)
  }, [])
  return [heights, measure]
}

export function Board(props: BoardProps) {
  const { canvas, srcOf } = props
  const [heights, measure] = useHeights()
  const a = useMemo(() => arrange(canvas, heights), [canvas, heights])

  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    read()
    const o = new ResizeObserver(read)
    o.observe(el)
    return () => o.disconnect()
  }, [])

  const [view, setViewState] = useState<View>(() => props.view ?? { x: 60, y: 80, z: 0.6 })
  const setView = useCallback((next: View | ((v: View) => View)) => setViewState((v) => {
    const n = typeof next === 'function' ? next(v) : next
    return { ...n, z: clampZ(n.z) }
  }), [])
  // While the view moves, the world is one layer (smooth); once it rests, it's drawn again at the zoom (sharp).
  const [moving, setMoving] = useState(false)
  const rest = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => {
    setMoving(true)
    clearTimeout(rest.current)
    rest.current = setTimeout(() => setMoving(false), 160)
  }, [view])
  // Kept once it's been moved (by the user, or fitted): the view it starts at is no one's choice.
  const onView = props.onView
  const start = useRef(view)
  useEffect(() => {
    if (view === start.current) return
    const t = setTimeout(() => onView?.(view), 250)
    return () => clearTimeout(t)
  }, [view, onView])

  // A box with no room past the padding (not laid out yet, or squeezed to nothing) has nothing to fit things into.
  const roomy = size.w > FIT_PAD * 2 && size.h > FIT_PAD * 2 + FIT_FOOT
  const fitTo = useCallback((r: Rect, most = 1) => {
    if (!r.w || !roomy) return
    const z = clampZ(Math.min((size.w - FIT_PAD * 2) / r.w, (size.h - FIT_PAD * 2 - FIT_FOOT) / Math.max(r.h, 1), most))
    setView({ z, x: (size.w - r.w * z) / 2 - r.x * z, y: (size.h - FIT_FOOT - r.h * z) / 2 - r.y * z })
  }, [size, roomy, setView])
  const fit = useCallback(() => fitTo(a.bounds), [fitTo, a.bounds])

  // The canvas first seen with room to show it is fitted into view, unless the view kept from last time shows some of
  // it. After that, frames that turn up (a prompt's, the agent's) are brought into view.
  const seen = useRef<Set<string> | undefined>(undefined)
  useEffect(() => {
    if (!roomy || !a.items.length) return
    const keys = a.items.filter((i) => i.kind === 'frame').map((i) => i.key)
    if (!seen.current) {
      seen.current = new Set(keys)
      const shows = (r: Rect) => r.x * view.z + view.x < size.w && (r.x + r.w) * view.z + view.x > 0
        && r.y * view.z + view.y < size.h && (r.y + r.h) * view.z + view.y > 0
      if (!props.view || !a.items.some((i) => shows(i.rect))) fit()
      return
    }
    const fresh = keys.filter((k) => !seen.current!.has(k))
    for (const k of fresh) seen.current.add(k)
    if (!fresh.length) return
    const r = boundsOf(fresh.map((k) => a.byKey.get(k)!.rect))
    const [x, y] = [r.x * view.z + view.x, r.y * view.z + view.y]
    const inView = x > 60 && y > 50 && x + r.w * view.z < size.w - 20 && y + r.h * view.z < size.h - 150
    if (inView) return
    if (r.w * view.z > size.w - 160 || r.h * view.z > size.h - 260) fitTo(r)
    else setView((v) => ({ ...v, x: size.w / 2 - (r.x + r.w / 2) * v.z, y: (size.h - 120) / 2 - (r.y + r.h / 2) * v.z }))
  }, [a, size, roomy])

  const [tool, setTool] = useState<Tool>('select')
  const [space, setSpace] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [markSel, setMarkSel] = useState<string | undefined>()
  const [gesture, setGesture] = useState<Gesture | undefined>()
  const [pinDraft, setPinDraft] = useState<{ frame: string; x: number; y: number } | undefined>()
  const [openPin, setOpenPin] = useState<string | undefined>()
  const [focus, setFocus] = useState<string | undefined>()
  const [toast, setToast] = useState<string | undefined>()
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(undefined), 3000); return () => clearTimeout(t) }, [toast])

  // Selection of things that went away goes too.
  useEffect(() => {
    setSelected((s) => { const kept = new Set([...s].filter((k) => a.byKey.has(k))); return kept.size === s.size ? s : kept })
  }, [a])

  const panning = tool === 'hand' || space
  const toWorld = (cx: number, cy: number): [number, number] => {
    const r = box.current!.getBoundingClientRect()
    return [(cx - r.left - view.x) / view.z, (cy - r.top - view.y) / view.z]
  }
  const toScreen = (x: number, y: number): [number, number] => [x * view.z + view.x, y * view.z + view.y]

  // Wheel: pan; pinch or ⌘/⌃: zoom about the pointer.
  useEffect(() => {
    const el = box.current
    if (!el) return
    const wheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('[data-sc-scroll]')) return
      e.preventDefault()
      const r = el.getBoundingClientRect()
      const px = e.clientX - r.left
      const py = e.clientY - r.top
      if (e.ctrlKey || e.metaKey) {
        setView((v) => {
          const z = clampZ(v.z * Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.004)))
          return { z, x: px - (px - v.x) * (z / v.z), y: py - (py - v.y) * (z / v.z) }
        })
      } else setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }))
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [setView])

  const zoomBy = (f: number) => setView((v) => {
    const z = clampZ(v.z * f)
    const cx = size.w / 2, cy = size.h / 2
    return { z, x: cx - (cx - v.x) * (z / v.z), y: cy - (cy - v.y) * (z / v.z) }
  })

  /** The frame under a world point, else the nearest within reach. */
  const frameAt = (x: number, y: number, reach = 240): Item | undefined => {
    let best: Item | undefined
    let bestD = reach / view.z
    for (const i of a.items) {
      if (i.kind !== 'frame') continue
      const r = i.rect
      const d = Math.hypot(Math.max(r.x - x, 0, x - (r.x + r.w)), Math.max(r.y - y, 0, y - (r.y + r.h)))
      if (d === 0) return i
      if (d < bestD) { bestD = d; best = i }
    }
    return best
  }

  const frac = (r: Rect, x: number, y: number): [number, number] => [r3((x - r.x) / r.w), r3((y - r.y) / r.h)]

  function down(e: React.PointerEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement
    if (target.closest('[data-sc-stop]')) return
    e.preventDefault()
    box.current?.focus({ preventScroll: true })
    setOpenPin(undefined)
    const [wx, wy] = toWorld(e.clientX, e.clientY)
    const el = e.currentTarget
    const capture = () => { try { el.setPointerCapture(e.pointerId) } catch { /* a synthetic pointer */ } }
    if (e.button === 1 || panning) { capture(); setGesture({ kind: 'pan', sx: e.clientX, sy: e.clientY, view }); return }
    if (e.button !== 0) return
    const handle = target.closest<HTMLElement>('[data-sc-resize]')?.dataset.scResize
    if (handle) {
      const item = a.byKey.get(handle)
      if (item) { capture(); setGesture({ kind: 'resize', key: handle, sx: e.clientX, start: item.rect, w: item.rect.w }) }
      return
    }
    if (tool === 'comment') {
      const f = frameAt(wx, wy)
      if (!f) { setToast('Pins go on a frame or beside one.'); return }
      const [fx, fy] = frac(f.rect, wx, wy)
      setPinDraft({ frame: f.id, x: fx, y: fy })
      return
    }
    if (tool === 'ellipse') { capture(); setGesture({ kind: 'ellipse', x0: wx, y0: wy, x1: wx, y1: wy }); return }
    if (tool === 'pen') { capture(); setGesture({ kind: 'pen', points: [[wx, wy]] }); return }
    // Select.
    const markId = target.closest<HTMLElement>('[data-sc-mark]')?.dataset.scMark
    if (markId) { setMarkSel(markId); setSelected(new Set()); return }
    setMarkSel(undefined)
    const key = target.closest<HTMLElement>('[data-sc-item]')?.dataset.scItem
    if (!key) {
      capture()
      const base = e.shiftKey || e.metaKey ? new Set(selected) : new Set<string>()
      if (!e.shiftKey && !e.metaKey) setSelected(base)
      setGesture({ kind: 'marquee', x0: wx, y0: wy, x1: wx, y1: wy, base })
      return
    }
    let next = selected
    if (e.shiftKey || e.metaKey) {
      next = new Set(selected)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      setSelected(next)
      if (!next.has(key)) return
    } else if (!selected.has(key)) {
      next = new Set([key])
      setSelected(next)
    }
    capture()
    setGesture({ kind: 'move', sx: e.clientX, sy: e.clientY, dx: 0, dy: 0, keys: [...next], moved: false })
  }

  function move(e: React.PointerEvent<HTMLDivElement>) {
    const g = gesture
    if (!g) return
    if (g.kind === 'pan') { setView({ ...g.view, x: g.view.x + e.clientX - g.sx, y: g.view.y + e.clientY - g.sy }); return }
    if (g.kind === 'move') {
      const dx = (e.clientX - g.sx) / view.z, dy = (e.clientY - g.sy) / view.z
      setGesture({ ...g, dx, dy, moved: g.moved || Math.hypot(e.clientX - g.sx, e.clientY - g.sy) > 3 })
      return
    }
    if (g.kind === 'resize') { setGesture({ ...g, w: Math.max(60, g.start.w + (e.clientX - g.sx) / view.z) }); return }
    const [wx, wy] = toWorld(e.clientX, e.clientY)
    if (g.kind === 'marquee') {
      const next = { ...g, x1: wx, y1: wy }
      setGesture(next)
      const r = norm(next)
      const hit = new Set(g.base)
      for (const i of a.items) if (intersects(i.rect, r)) hit.add(i.key)
      setSelected(hit)
      return
    }
    if (g.kind === 'ellipse') { setGesture({ ...g, x1: wx, y1: wy }); return }
    const last = g.points.at(-1)!
    if (Math.hypot(wx - last[0], wy - last[1]) * view.z > 2) setGesture({ ...g, points: [...g.points, [wx, wy]] })
  }

  function up() {
    const g = gesture
    setGesture(undefined)
    if (!g) return
    if (g.kind === 'move' && g.moved) {
      const want = new Map<string, Pos>()
      for (const key of g.keys) {
        const r = a.byKey.get(key)?.rect
        if (r) want.set(key, { x: Math.round(r.x + g.dx), y: Math.round(r.y + g.dy), w: Math.round(r.w) })
      }
      props.onPlace(want)
    }
    if (g.kind === 'resize') {
      props.onPlace(new Map([[g.key, { x: Math.round(g.start.x), y: Math.round(g.start.y), w: Math.round(g.w) }]]))
    }
    if (g.kind === 'ellipse') {
      const r = norm(g)
      if (r.w * view.z < 6 || r.h * view.z < 6) return
      const f = frameAt(r.x + r.w / 2, r.y + r.h / 2)
      if (!f) { setToast('Marks go on frames.'); return }
      const [fx, fy] = frac(f.rect, r.x, r.y)
      void Promise.resolve(props.onMark(f.id, { kind: 'ellipse', x: fx, y: fy, w: r3(r.w / f.rect.w), h: r3(r.h / f.rect.h) })).then((id) => { if (id) { setMarkSel(id); setOpenPin(id) } })
    }
    if (g.kind === 'pen') {
      if (g.points.length < 2) return
      const f = frameAt(g.points[0]![0], g.points[0]![1])
      if (!f) { setToast('Marks go on frames.'); return }
      void Promise.resolve(props.onMark(f.id, { kind: 'pen', points: g.points.map(([x, y]) => frac(f.rect, x, y)) })).then((id) => { if (id) { setMarkSel(id); setOpenPin(id) } })
    }
  }

  const frames = a.items.filter((i): i is Extract<Item, { kind: 'frame' }> => i.kind === 'frame')
  const selectedFrames = frames.filter((f) => selected.has(f.key))

  function key(e: React.KeyboardEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest('textarea, input, select')) return
    if (e.key === ' ') { setSpace(true); e.preventDefault(); return }
    const mod = e.metaKey || e.ctrlKey
    if (mod && e.key === 'a') { setSelected(new Set(a.items.map((i) => i.key))); e.preventDefault(); return }
    if (mod || e.altKey) return
    const tools: Record<string, Tool> = { v: 'select', h: 'hand', c: 'comment', o: 'ellipse', p: 'pen' }
    const t = tools[e.key.toLowerCase()]
    if (t && !e.shiftKey) { setTool(t); e.preventDefault(); return }
    if (e.key === 'Escape') { setTool('select'); setSelected(new Set()); setMarkSel(undefined); setPinDraft(undefined); return }
    if (e.key === '!' || (e.shiftKey && e.key === '1')) { fit(); e.preventDefault(); return }
    if (e.key === '@' || (e.shiftKey && e.key === '2')) {
      const rs = [...selected].map((k) => a.byKey.get(k)?.rect).filter((r): r is Rect => Boolean(r))
      if (rs.length) fitTo(boundsOf(rs), 2)
      e.preventDefault()
      return
    }
    if (e.key === '/' && props.onPrompt) { document.querySelector<HTMLTextAreaElement>('.sc-prompt textarea')?.focus(); e.preventDefault(); return }
    if (e.key === 'Enter' && selectedFrames.length === 1) { setFocus(selectedFrames[0]!.id); e.preventDefault(); return }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault()
      if (markSel) {
        const m = canvas.marks.find((m) => m.id === markSel)
        if (m?.status === 'pending') { props.onUnmark(m.id); setMarkSel(undefined) }
        return
      }
      if (selectedFrames.length && props.onRemove) { props.onRemove(selectedFrames.map((f) => f.id)); setSelected(new Set()) }
      return
    }
    const nudge: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
    const n = nudge[e.key]
    if (n && selected.size) {
      const step = e.shiftKey ? 10 : 1
      const want = new Map<string, Pos>()
      for (const k of selected) {
        const r = a.byKey.get(k)?.rect
        if (r) want.set(k, { x: Math.round(r.x + n[0] * step), y: Math.round(r.y + n[1] * step), w: Math.round(r.w) })
      }
      props.onPlace(want)
      e.preventDefault()
    }
  }

  /** An item's rect as it's drawn now: moved or resized mid-gesture. */
  const live = (i: Item): Rect => {
    const g = gesture
    if (g?.kind === 'move' && g.moved && g.keys.includes(i.key)) return { ...i.rect, x: i.rect.x + g.dx, y: i.rect.y + g.dy }
    if (g?.kind === 'resize' && g.key === i.key) {
      const h = i.kind === 'frame' ? frameHeight(i.frame.viewport, g.w) : i.rect.h
      return { ...i.rect, w: g.w, h }
    }
    return i.rect
  }
  const liveRects = new Map(a.items.map((i) => [i.key, live(i)]))
  const rectOfFrame = (id: string) => liveRects.get(keyOf.frame(id))
  const dragging = gesture?.kind === 'move' && gesture.moved

  const waiting = pending(canvas)
  const number = new Map(waiting.map((m, i) => [m.id, i + 1]))
  const pins = canvas.marks.filter((m) => m.shape.kind === 'note')
  const ink = canvas.marks.filter((m) => m.shape.kind !== 'note')
  const hot = new Set(selectedFrames.map((f) => f.id))

  // Drawn from where things are now (mid-drag too), leaving room above each frame for its label at this zoom.
  const edges = edgesOf(canvas, rectOfFrame, 26 / view.z)

  const focusFrame = focus ? frames.find((f) => f.id === focus) : undefined

  return (
    <div ref={box} tabIndex={0}
      className={`sc is-${panning ? 'hand' : tool}${gesture?.kind === 'pan' ? ' is-panning' : ''}${dragging ? ' is-dragging' : ''}`}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => setGesture(undefined)}
      onDoubleClick={(e) => {
        const key = (e.target as HTMLElement).closest<HTMLElement>('[data-sc-item]')?.dataset.scItem
        if (key?.startsWith('f:')) setFocus(key.slice(2))
      }}
      onKeyDown={key} onKeyUp={(e) => { if (e.key === ' ') setSpace(false) }}>

      <div className={`sc__world${moving ? ' is-moving' : ''}`} style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}>
        <svg className="sc__edges" aria-hidden>
          {edges.map((e, i) => {
            const cls = e.ids.some((id) => hot.has(id)) ? 'is-hot' : ''
            return e.dot ? <circle key={i} cx={e.dot[0]} cy={e.dot[1]} r={3.5 / view.z} className={`sc-dot ${cls}`} />
              : <path key={i} d={e.d} className={cls} vectorEffect="non-scaling-stroke" />
          })}
        </svg>
        {a.heads.map((h) => (
          <div key={h.round.id} className="sc-head" style={{ left: h.x, top: h.y }}>
            <b>{h.round.n ? `Round ${h.round.n}` : 'Brief'}</b><span>{h.round.kind}</span>
          </div>
        ))}
        {a.items.map((i) => {
          const r = liveRects.get(i.key)!
          const style = { left: r.x, top: r.y, width: r.w, ...(i.kind === 'frame' ? { height: r.h } : {}) }
          if (i.kind === 'ask') return (
            <div key={i.key} className="sc-sticky" style={style} ref={measure(i.key)} data-sc-item={i.key}>{i.ask}</div>
          )
          if (i.kind === 'card') return (
            <article key={i.key} className="sc-card superego-selectable" style={style} ref={measure(i.key)} data-sc-item={i.key}>
              <div className="sc-card__who">✦ Agent</div>
              {props.markdown(i.card.text)}
            </article>
          )
          return <FrameView key={i.key} item={i} style={style} src={srcOf(i.frame)} problem={props.problemOf?.(i.frame)} />
        })}
        <svg className="sc__ink" aria-hidden>
          {ink.map((m) => {
            const r = rectOfFrame(m.frame)
            return r ? <InkMark key={m.id} shape={m.shape} r={r} className={`${markSel === m.id ? 'is-selected' : ''} is-${m.status}`} id={m.id} /> : null
          })}
          {gesture?.kind === 'ellipse' && (() => { const r = norm(gesture); return <ellipse className="is-draft" cx={r.x + r.w / 2} cy={r.y + r.h / 2} rx={r.w / 2} ry={r.h / 2} vectorEffect="non-scaling-stroke" /> })()}
          {gesture?.kind === 'pen' && <path className="is-draft" d={smooth(gesture.points)} vectorEffect="non-scaling-stroke" />}
        </svg>
      </div>

      {/* Screen-sized things over the world: labels, selection, pins, the marquee. */}
      <div className="sc__over">
        {(() => {
          const labels: { key: string; x: number; y: number; w: number; text: string; sub?: string; state: string }[] = []
          for (const f of frames) {
            const r = liveRects.get(f.key)!
            const [x, y] = toScreen(r.x, r.y)
            const w = r.w * view.z
            if (w < 48) continue
            const state = selected.has(f.key) ? 'is-selected' : f.frame.pick === 'chosen' ? 'is-chosen' : ''
            labels.push({ key: f.key, x, y, w, text: frameTitle(f.frame), sub: f.frame.id, state })
          }
          return labels.map((l) => (
            <div key={l.key} className={`sc-label ${l.state}`} style={{ left: l.x, top: l.y - 20, width: l.w }} title={l.text}>
              <span className="sc-label__text">{l.text}</span>
              {l.w > 140 && <span className="sc-label__id">{l.sub}</span>}
            </div>
          ))
        })()}
        {[...selected].map((k) => {
          const r = liveRects.get(k)
          if (!r) return null
          const [x, y] = toScreen(r.x, r.y)
          const solo = selected.size === 1 && k.startsWith('f:')
          return (
            <div key={k} className="sc-sel" style={{ left: x, top: y, width: r.w * view.z, height: r.h * view.z }}>
              {solo && !dragging && <div className="sc-sel__handle" data-sc-resize={k} />}
            </div>
          )
        })}
        {selected.size > 1 && !dragging && (() => {
          const b = boundsOf([...selected].map((k) => liveRects.get(k)).filter((r): r is Rect => Boolean(r)))
          const [x, y] = toScreen(b.x, b.y)
          return <div className="sc-group" style={{ left: x - 6, top: y - 6, width: b.w * view.z + 12, height: b.h * view.z + 12 }} />
        })()}
        {gesture?.kind === 'marquee' && (() => {
          const r = norm(gesture)
          const [x, y] = toScreen(r.x, r.y)
          return <div className="sc-marquee" style={{ left: x, top: y, width: r.w * view.z, height: r.h * view.z }} />
        })()}
        {canvas.marks.map((m) => {
          const r = rectOfFrame(m.frame)
          if (!r) return null
          const [ax, ay] = anchorOf(m.shape, r)
          const [x, y] = toScreen(ax, ay)
          return (
            <Pin key={m.id} mark={m} x={x} y={y} n={number.get(m.id)} open={openPin === m.id} selected={markSel === m.id}
              onOpen={() => { setOpenPin(m.id); setMarkSel(m.id) }} onClose={() => setOpenPin(undefined)}
              onSave={(text) => {
                // A note is its words; a circle or a stroke stays without them.
                if (text.trim() || m.shape.kind !== 'note') props.onEditMark(m.id, { text: text.trim() })
                else props.onUnmark(m.id)
              }}
              onDelete={() => { props.onUnmark(m.id); setOpenPin(undefined); setMarkSel(undefined) }} />
          )
        })}
        {pinDraft && (() => {
          const r = rectOfFrame(pinDraft.frame)
          if (!r) return null
          const [x, y] = toScreen(r.x + pinDraft.x * r.w, r.y + pinDraft.y * r.h)
          return (
            <div className="sc-pin is-draft" style={{ left: x, top: y }} data-sc-stop>
              <span className="sc-pin__dot">{waiting.length + 1}</span>
              <PinField initial="" placeholder="Say what should change…" onDone={(text) => {
                setPinDraft(undefined)
                if (text?.trim()) void Promise.resolve(props.onMark(pinDraft.frame, { kind: 'note', x: pinDraft.x, y: pinDraft.y }, text.trim()))
              }} />
            </div>
          )
        })()}
      </div>

      {!a.items.length && <div className="sc__empty">{props.onPrompt ? 'Describe an image below to start, or let the agent put frames here.' : 'The agent puts the brief and each round here.'}</div>}

      <div className="sc__head" data-sc-stop>
        <b>{canvas.title || 'Canvas'}</b>
        {props.onSend && (
          <button type="button" className={`sc-btn${waiting.length ? ' is-primary' : ''}`} disabled={!waiting.length} onClick={props.onSend}>
            {waiting.length ? `Send ${waiting.length} note${waiting.length === 1 ? '' : 's'}` : 'No notes to send'}
          </button>
        )}
        {props.extra}
      </div>

      <div className="sc__tools" role="toolbar" aria-label="Tools" data-sc-stop>
        {TOOLS.map((t) => (
          <button key={t.id} type="button" className={tool === t.id ? 'is-on' : ''} aria-pressed={tool === t.id}
            title={`${t.label} (${t.key})`} aria-label={t.label} onClick={() => setTool(t.id)}>{t.icon}</button>
        ))}
      </div>

      <div className="sc__zoom" data-sc-stop>
        <button type="button" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.25)}>−</button>
        <button type="button" className="sc__pct" title="Fit (⇧1)" onClick={fit}>{Math.round(view.z * 100)}%</button>
        <button type="button" aria-label="Zoom in" onClick={() => zoomBy(1.25)}>+</button>
      </div>

      {props.onPrompt && (
        <PromptBar inputs={selectedFrames.map((f) => f.frame)} srcOf={srcOf} Choice={props.Choice}
          onDrop={(id) => setSelected((s) => { const n = new Set(s); n.delete(keyOf.frame(id)); return n })}
          onSubmit={(prompt, options) => {
            const [cx, cy] = toWorld(box.current!.getBoundingClientRect().left + size.w / 2, box.current!.getBoundingClientRect().top + size.h / 2 - 40)
            props.onPrompt!({ prompt, inputs: selectedFrames.map((f) => f.id), options, centre: { x: cx, y: cy } })
          }} />
      )}

      {toast && <div className="sc__toast" role="status">{toast}</div>}

      {focusFrame && (
        <Focus frames={frames.map((f) => f.frame)} at={focusFrame.frame} srcOf={srcOf} onGo={setFocus} onClose={() => { setFocus(undefined); box.current?.focus() }}
          onUse={(id) => { setSelected(new Set([keyOf.frame(id)])); setFocus(undefined); setTimeout(() => document.querySelector<HTMLTextAreaElement>('.sc-prompt textarea')?.focus()) }}
          canPrompt={Boolean(props.onPrompt)} />
      )}
    </div>
  )
}

const norm = (g: { x0: number; y0: number; x1: number; y1: number }): Rect =>
  ({ x: Math.min(g.x0, g.x1), y: Math.min(g.y0, g.y1), w: Math.abs(g.x1 - g.x0), h: Math.abs(g.y1 - g.y0) })


function anchorOf(shape: Shape, r: Rect): [number, number] {
  // A circle's pin sits on its rim, up and to the right; a stroke's where it ended.
  if (shape.kind === 'ellipse') return [r.x + (shape.x + shape.w * (0.5 + 0.5 * Math.SQRT1_2)) * r.w, r.y + (shape.y + shape.h * (0.5 - 0.5 * Math.SQRT1_2)) * r.h]
  if (shape.kind === 'pen') { const p = shape.points.at(-1) ?? [0, 0]; return [r.x + p[0] * r.w, r.y + p[1] * r.h] }
  return [r.x + shape.x * r.w, r.y + shape.y * r.h]
}

/** A stroke through its points, smoothed: quadratic curves through the midpoints, after thinning points too close. */
function smooth(points: [number, number][]): string {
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

// ── Pieces ──────────────────────────────────────────────────────────────────────────────────────────────────────────

function FrameView({ item, style, src, problem }: { item: Extract<Item, { kind: 'frame' }>; style: React.CSSProperties; src?: string; problem?: string }) {
  const f = item.frame
  const making = f.kind === 'image' ? 'Generating…' : 'Capturing…'
  const none = f.capturing ? making
    : f.error ? <>Couldn't {f.kind === 'image' ? 'make' : 'capture'} it: {f.error}</>
    : problem ? <>Couldn't load its picture: {problem}</>
    : 'No picture yet'
  return (
    <figure className={`sc-frame${f.pick ? ` is-${f.pick}` : ''}${f.capturing ? ' is-making' : ''}`} style={style} data-sc-item={item.key}>
      {src && !f.capturing ? <img src={src} alt={frameTitle(f)} draggable={false} />
        : <div className={`sc-frame__none${f.error || problem ? ' is-error superego-selectable' : ''}`} role={f.error || problem ? 'alert' : undefined}>{none}</div>}
    </figure>
  )
}

function InkMark({ shape, r, className, id }: { shape: Shape; r: Rect; className: string; id: string }) {
  if (shape.kind === 'ellipse') {
    const x = r.x + shape.x * r.w, y = r.y + shape.y * r.h, w = shape.w * r.w, h = shape.h * r.h
    return <ellipse className={className} data-sc-mark={id} cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} vectorEffect="non-scaling-stroke" />
  }
  if (shape.kind === 'pen') {
    return <path className={className} data-sc-mark={id} d={smooth(shape.points.map(([px, py]) => [r.x + px * r.w, r.y + py * r.h]))} vectorEffect="non-scaling-stroke" />
  }
  return null
}

function Pin({ mark, x, y, n, open, selected, onOpen, onClose, onSave, onDelete }: {
  mark: Mark; x: number; y: number; n?: number; open: boolean; selected: boolean
  onOpen(): void; onClose(): void; onSave(text: string): void; onDelete(): void
}) {
  const editable = mark.status === 'pending'
  return (
    <div className={`sc-pin is-${mark.status}${selected ? ' is-selected' : ''}`} style={{ left: x, top: y }} data-sc-stop>
      <button type="button" className="sc-pin__dot" onClick={() => open ? onClose() : onOpen()} title={mark.text}>
        {n ?? (mark.status === 'resolved' ? '✓' : '•')}
      </button>
      {open && (
        <div className="sc-thread" onPointerDown={(e) => e.stopPropagation()}>
          <div className="sc-thread__head">
            <span>{mark.status === 'pending' ? `Note ${n}, not sent yet` : mark.status === 'sent' ? 'Sent to the agent' : 'Resolved'}</span>
            <button type="button" className="sc-x" aria-label="Close" onClick={onClose}>×</button>
          </div>
          {editable ? <PinField initial={mark.text ?? ''} placeholder={mark.shape.kind === 'note' ? 'Say what should change…' : 'What about this?'} onDone={(t) => { if (t !== undefined && t !== (mark.text ?? '')) onSave(t); onClose() }} />
            : <p className="sc-thread__text superego-selectable">{mark.text}</p>}
          {mark.note && <p className="sc-thread__reply superego-selectable"><b>Agent</b> {mark.note}</p>}
          {editable && <div className="sc-thread__foot"><button type="button" className="sc-btn is-quiet" onPointerDown={(e) => e.preventDefault()} onClick={onDelete}>Delete</button></div>}
        </div>
      )}
    </div>
  )
}

function PinField({ initial, placeholder, onDone }: { initial: string; placeholder?: string; onDone(text: string | undefined): void }) {
  const done = useRef(false)
  const finish = (v: string | undefined) => { if (done.current) return; done.current = true; onDone(v) }
  return (
    <textarea className="sc-field" autoFocus defaultValue={initial} placeholder={placeholder} rows={3}
      onBlur={(e) => finish(e.currentTarget.value)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') finish(undefined)
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finish(e.currentTarget.value) }
      }} />
  )
}

function PromptBar({ inputs, srcOf, onDrop, onSubmit, Choice = PillChoice }: {
  inputs: Frame[]; srcOf(f: Frame): string | undefined; onDrop(id: string): void; onSubmit(prompt: string, options: PromptOptions): void
  Choice?: ChoiceComponent
}) {
  const [text, setText] = useState('')
  const [n, setN] = useState(1)
  const [size, setSize] = useState(0)
  const [quality, setQuality] = useState<PromptOptions['quality']>('low')
  const usable = inputs.filter((f) => !f.capturing)
  const submit = () => {
    if (!text.trim()) return
    onSubmit(text.trim(), { n, size: SIZES[size]!.size, quality })
    setText('')
  }
  return (
    <div className="sc-prompt" data-sc-stop onPointerDown={(e) => e.stopPropagation()}>
      {usable.length > 0 && (
        <div className="sc-prompt__inputs">
          {usable.map((f) => (
            <span key={f.id} className="sc-chip" title={frameTitle(f)}>
              {srcOf(f) ? <img src={srcOf(f)} alt="" /> : null}
              <span>{f.id}</span>
              <button type="button" aria-label={`Leave ${f.id} out`} onClick={() => onDrop(f.id)}>×</button>
            </span>
          ))}
        </div>
      )}
      <textarea rows={1} value={text} onChange={(e) => setText(e.target.value)}
        placeholder={usable.length ? `Describe a change to ${usable.length === 1 ? 'it' : `these ${usable.length}`}…` : 'Describe a new image…'}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit() }
          if (e.key === 'Escape') (e.currentTarget as HTMLTextAreaElement).blur()
        }} />
      <div className="sc-prompt__row">
        <Choice label="How many" value={n} onChange={(v) => setN(Number(v))}
          options={[1, 2, 3, 4].map((k) => ({ value: k, label: `${k} image${k > 1 ? 's' : ''}`, short: `×${k}` }))} />
        <Choice label="Shape" value={size} onChange={(v) => setSize(Number(v))}
          options={SIZES.map((s, i) => ({ value: i, label: s.label, icon: <Aspect size={s.size} /> }))} />
        <Choice label="Quality" value={quality} onChange={(v) => setQuality(v as PromptOptions['quality'])}
          options={[{ value: 'low' as const, label: 'Draft', hint: 'fast' }, { value: 'medium' as const, label: 'Good' }, { value: 'high' as const, label: 'Best', hint: 'slow' }]} />
        <span className="sc-prompt__hint">{usable.length ? 'From the selection' : 'Select images to use them'}</span>
        <button type="button" className="sc-send" disabled={!text.trim()} onClick={submit} aria-label="Generate">↑</button>
      </div>
    </div>
  )
}

/** A pill showing the choice; pressed, a menu above it. */
export function PillChoice<T extends string | number>({ label, value, options, onChange }: ChoiceProps<T>) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    window.addEventListener('pointerdown', away, true)
    return () => window.removeEventListener('pointerdown', away, true)
  }, [open])
  const now = options.find((o) => o.value === value)
  return (
    <span className="sc-choice" ref={ref}>
      <button type="button" className={`sc-pill${open ? ' is-open' : ''}`} aria-label={label} aria-haspopup="listbox" aria-expanded={open}
        title={label} onClick={() => setOpen(!open)}
        onKeyDown={(e) => { if (e.key === 'Escape') { setOpen(false); e.stopPropagation() } }}>
        {now?.icon}<span>{now?.short ?? now?.label}</span>
        <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden><path d="M1.5 3l2.5 2.5L6.5 3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <span className="sc-menu" role="listbox" aria-label={label}>
          <span className="sc-menu__label">{label}</span>
          {options.map((o) => (
            <button key={String(o.value)} type="button" role="option" aria-selected={o.value === value}
              className={o.value === value ? 'is-on' : ''} onClick={() => { onChange(o.value); setOpen(false) }}>
              <span className="sc-menu__check">{o.value === value ? '✓' : ''}</span>
              {o.icon}<span>{o.label}</span>{o.hint && <em>{o.hint}</em>}
            </button>
          ))}
        </span>
      )}
    </span>
  )
}

/** A shape's glyph: a little box of its aspect. */
function Aspect({ size }: { size: Viewport }) {
  const k = 11 / Math.max(size.width, size.height)
  const w = size.width * k, h = size.height * k
  return <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden className="sc-aspect"><rect x={(14 - w) / 2} y={(14 - h) / 2} width={w} height={h} rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" /></svg>
}

function Focus({ frames, at, srcOf, onGo, onClose, onUse, canPrompt }: {
  frames: Frame[]; at: Frame; srcOf(f: Frame): string | undefined; onGo(id: string): void; onClose(): void; onUse(id: string): void; canPrompt: boolean
}) {
  const i = frames.findIndex((f) => f.id === at.id)
  const go = (d: number) => { const f = frames[(i + d + frames.length) % frames.length]; if (f) onGo(f.id) }
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { ref.current?.focus() }, [])
  const src = srcOf(at)
  const [fit, setFit] = useState<'fit' | 'width'>('fit')
  return (
    <div className="sc-focus" ref={ref} tabIndex={-1} data-sc-stop onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') onClose()
        if (e.key === 'ArrowLeft') go(-1)
        if (e.key === 'ArrowRight') go(1)
      }}>
      <div className="sc-focus__bar">
        <button type="button" className="sc-btn is-quiet" onClick={onClose}>← Back</button>
        <div className="sc-focus__title">
          <button type="button" aria-label="Previous" onClick={() => go(-1)}>‹</button>
          <b>{frameTitle(at)}</b><span>{i + 1} of {frames.length}</span>
          <button type="button" aria-label="Next" onClick={() => go(1)}>›</button>
        </div>
        <div className="sc-focus__right">
          <span className="sc-focus__size">{at.viewport.width} × {at.viewport.height}</span>
          <span className="sc-seg">
            <button type="button" className={fit === 'fit' ? 'is-on' : ''} onClick={() => setFit('fit')}>Fit</button>
            <button type="button" className={fit === 'width' ? 'is-on' : ''} onClick={() => setFit('width')}>Width</button>
          </span>
        </div>
      </div>
      <div className={`sc-focus__stage is-${fit}`} data-sc-scroll>
        {src ? <img src={src} alt={frameTitle(at)} /> : <div className="sc-frame__none">No picture yet</div>}
      </div>
      <div className="sc-focus__about">
        <span className="sc-focus__id">{at.id}</span>
        {at.prompt ? <span className="superego-selectable">“{at.prompt}”{at.inputs?.length ? <> from {at.inputs.join(', ')}</> : null}{at.model ? <em> · {at.model}</em> : null}</span>
          : <span className="superego-selectable">{at.url}</span>}
        {canPrompt && <button type="button" className="sc-btn" onClick={() => onUse(at.id)}>Use in a prompt</button>}
      </div>
    </div>
  )
}

// ── Icons ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const svg = (d: ReactNode) => <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">{d}</svg>
const TOOLS: { id: Tool; label: string; key: string; icon: ReactNode }[] = [
  { id: 'select', label: 'Select', key: 'V', icon: svg(<path d="M3.5 2.5l9 4.2-3.9 1.2-1.6 3.8z" fill="currentColor" />) },
  { id: 'hand', label: 'Hand', key: 'H', icon: svg(<path d="M5 8V4a1 1 0 012 0v3m0-4a1 1 0 012 0v4m0-3a1 1 0 012 0v5c0 2.5-1.5 4-4 4-1.8 0-2.7-.8-3.6-2.2L2.6 9.4a1 1 0 011.6-1.2L5 9" />) },
  { id: 'comment', label: 'Pin a note', key: 'C', icon: svg(<path d="M8 13.5c3.3 0 5.5-2.2 5.5-5S11.3 3.5 8 3.5 2.5 5.7 2.5 8.5c0 1.2.4 2.2 1.1 3l-.6 2.2 2.4-.8c.8.4 1.7.6 2.6.6z" />) },
  { id: 'ellipse', label: 'Circle', key: 'O', icon: svg(<ellipse cx="8" cy="8" rx="5.5" ry="4.5" />) },
  { id: 'pen', label: 'Pen', key: 'P', icon: svg(<path d="M3 13c2-1 2.5-4 4.5-6s4-2.5 5.5-4M3 13l1-3" />) },
]

export const helpText = 'V select · H hand (or hold space) · C pin a note · O circle · P pen · drag the background to select · ⇧1 fit · ⇧2 zoom to selection · Enter or double-click to focus · / prompt · Delete removes'

export type { Arranged }
