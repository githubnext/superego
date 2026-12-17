// The board's screen-sized things over the world (frames' labels, the selection, a move's guides, the marquee), each
// placed by translate3d from the view so panning and zooming lays nothing out again; and how big each frame's picture
// is drawn, told to the host as the view moves, for it to read each about that big (sizes.ts).
import { useEffect, useRef, type ReactNode } from 'react'
import { boundsOf, frameHeight, frameTitle, type Arranged, type Item, type Rect } from './model.ts'
import { normRect, type Gesture, type View } from './gestures.ts'
import { drawnPx, nearView, WHOLE } from './sizes.ts'

type Size = { w: number; h: number }
type FrameItem = Extract<Item, { kind: 'frame' }>

/** How often (ms) at most the sizes pictures are drawn at are told, while the view moves. */
const SIZES_EVERY = 150

const screen = (view: View) => (x: number, y: number): [number, number] => [x * view.z + view.x, y * view.z + view.y]

/** Each frame's label over it, wide enough to read and in the board (when it's laid out). */
export function FrameLabels({ frames, liveRects, view, size, selected }: { frames: FrameItem[]; liveRects: Map<string, Rect>; view: View; size: Size; selected: Set<string> }) {
  const toScreen = screen(view)
  const cull = size.w > 0 && size.h > 0
  const labels: ReactNode[] = []
  for (const f of frames) {
    const r = liveRects.get(f.key)!
    const w = r.w * view.z
    if (w < 48) continue
    const [x, y] = toScreen(r.x, r.y)
    if (cull && (x + w < 0 || x > size.w || y < 0 || y - 20 > size.h)) continue
    const state = selected.has(f.key) ? 'is-selected' : f.frame.pick === 'chosen' ? 'is-chosen' : ''
    const text = frameTitle(f.frame)
    labels.push(
      <div key={f.key} className={`sc-label ${state}`} style={{ transform: `translate3d(${x}px, ${y - 20}px, 0)`, width: w }} title={text}>
        <span className="sc-label__text">{text}</span>
        {w > 140 && <span className="sc-label__id">{f.frame.id}</span>}
      </div>
    )
  }
  return <>{labels}</>
}

/** A box round each thing selected (a lone frame's with its resize handle), and one round them all when there are several. */
export function Selection({ selected, liveRects, view, dragging }: { selected: Set<string>; liveRects: Map<string, Rect>; view: View; dragging: boolean }) {
  const toScreen = screen(view)
  const group = selected.size > 1 && !dragging && boundsOf([...selected].map((k) => liveRects.get(k)).filter((r): r is Rect => Boolean(r)))
  const [gx, gy] = group ? toScreen(group.x, group.y) : [0, 0]
  return (
    <>
      {[...selected].map((k) => {
        const r = liveRects.get(k)
        if (!r) return null
        const [x, y] = toScreen(r.x, r.y)
        const solo = selected.size === 1 && k.startsWith('f:')
        return (
          <div key={k} className="sc-sel" style={{ transform: `translate3d(${x}px, ${y}px, 0)`, width: r.w * view.z, height: r.h * view.z }}>
            {solo && !dragging && <div className="sc-sel__handle" data-sc-resize={k} />}
          </div>
        )
      })}
      {group && <div className="sc-group" style={{ transform: `translate3d(${gx - 6}px, ${gy - 6}px, 0)`, width: group.w * view.z + 12, height: group.h * view.z + 12 }} />}
    </>
  )
}

/** What a gesture draws: a move's or a resize's guides (what it's lined up with), a marquee's rectangle. */
export function GestureShapes({ gesture, view }: { gesture: Gesture; view: View }) {
  const toScreen = screen(view)
  if ((gesture.kind === 'move' && gesture.moved) || gesture.kind === 'resize') {
    return <>{gesture.guides.map((g, i) => {
      const [x, y] = toScreen(g.axis === 'x' ? g.at : g.from, g.axis === 'x' ? g.from : g.at)
      const long = (g.to - g.from) * view.z
      return <div key={i} className={`sc-guide is-${g.axis}`} style={g.axis === 'x' ? { transform: `translate3d(${x}px, ${y}px, 0)`, height: long } : { transform: `translate3d(${x}px, ${y}px, 0)`, width: long }} />
    })}</>
  }
  if (gesture.kind === 'marquee') {
    const r = normRect(gesture)
    const [x, y] = toScreen(r.x, r.y)
    return <div className="sc-marquee" style={{ transform: `translate3d(${x}px, ${y}px, 0)`, width: r.w * view.z, height: r.h * view.z }} />
  }
  return null
}

/**
 * Tell `onSizes` how big each frame's picture is drawn (device px; 0 far from the view), at most every SIZES_EVERY ms
 * as the view moves: those shown small beside the board too at least the smallest, the one focused whole.
 */
export function useDrawnSizes(onSizes: ((sizes: Map<string, number>) => void) | undefined, { a, view, size, focus, reading, selected, resizing }: {
  a: Arranged; view: View; size: Size; focus?: string; reading?: string; selected: Set<string>; resizing?: Extract<Gesture, { kind: 'resize' }>
}) {
  const told = useRef(0)
  useEffect(() => {
    if (!onSizes) return
    const tell = () => {
      told.current = performance.now()
      const dpr = window.devicePixelRatio || 1
      // Not laid out (no room yet): what's in view isn't known, and each is read small.
      const laidOut = size.w > 0 && size.h > 0
      const sizes = new Map<string, number>()
      for (const i of a.items) {
        if (i.kind !== 'frame') continue
        const r = resizing?.key === i.key ? { ...i.rect, w: resizing.w, h: frameHeight(i.frame.viewport, resizing.w) } : i.rect
        sizes.set(i.frame.id, !laidOut ? 1 : nearView(r, view, size) ? drawnPx(r, i.frame.viewport, view.z, dpr) : 0)
      }
      // Shown small beside the board too (the prompt's inputs, the note's round) and on prompts near the view (their
      // references, wherever those are): at least the smallest.
      const small = [...selected].flatMap((k) => k.startsWith('f:') ? [k.slice(2)] : [])
      const read = reading ? a.items.find((i) => i.kind === 'card' && i.id === reading)?.round.frames.map((f) => f.id) ?? [] : []
      const refs = a.items.flatMap((i) => i.kind === 'prompt' && (!laidOut || nearView(i.rect, view, size)) ? i.prompt.inputs : [])
      for (const id of [...small, ...read, ...refs]) if (sizes.has(id)) sizes.set(id, Math.max(sizes.get(id)!, 1))
      if (focus && sizes.has(focus)) sizes.set(focus, WHOLE)
      onSizes(sizes)
    }
    const wait = SIZES_EVERY - (performance.now() - told.current)
    if (wait <= 0) { tell(); return }
    const t = setTimeout(tell, wait)
    return () => clearTimeout(t)
  }, [onSizes, a, view, size, focus, reading, selected, resizing])
}
