// The free canvas: frames as images on a plain board (a label above each, nothing on them), pan and zoom, select (click,
// shift-click, a marquee), move, resize, pins and marks on frames, curves of what was made from what, a prompt bar that
// takes the selected frames as its inputs, a focused view of one frame, and each item's right-click menu. React only:
// the Canvas pane and the lab mount it, each giving it the canvas and what to do with each change.
import { Fragment, memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { keyLabel } from '@superegotools/app/ui'
import { ContextMenu, Menu, shortcutAttributes } from '@superegotools/ui'
import {
  pending, plural, type Canvas, type Frame, type ImageModelEntry, type Mark, type Pos, type Shape,
} from './shared.ts'
import { edgesOf, type Edge, type Kept } from './edges.ts'
import {
  arrange, BOARD_SCALE, boundsOf, frameHeight, frameTitle, isCapturing, isRunning, keyOf, placeByHand, placeItems, placedAt, type Arranged, type Head, type Heights, type Item, type PromptChange, type Rect,
} from './model.ts'
import {
  besidePin, boardScaled, Focus, frameNavigation, FrameView, InkMark, NoteReader, NoteView, Pin, PinField, PromptBar, PromptView,
  type ChoiceComponent, type ChoiceProps, type GenerateMode, type ModelChoiceComponent, type ModelChoiceProps, type PromptOptions, type SendComponent,
} from './board-pieces.tsx'
import {
  anchorOf, clampZ, FREE_LABEL, normRect, pinchView, r3, smoothPath, useBoardGestures, type Gesture, type Tool, type View,
} from './gestures.ts'
import { FrameLabels, GestureShapes, Selection, useDrawnSizes } from './overlay.tsx'
import { gridLevels } from './snap.ts'
import { wheelOwner, type WheelGesture } from './wheel.ts'

export { pinchView, type ChoiceProps, type GenerateMode, type ModelChoiceProps, type View }

export type PromptAsk = { prompt: string; inputs: string[]; options: PromptOptions; centre: { x: number; y: number } }
export type PagesAsk = { prompt: string; inputs: string[]; n: number }

export type BoardProps = {
  reveal?: { frame: string; done(): void }
  canvas: Canvas
  /** A frame's picture, once it has one. */
  srcOf(frame: Frame): string | undefined
  /**
   * How big each frame's picture is drawn now (by frame id): device pixels along its longest edge, 0 where it's away from
   * the view (sizes.ts), WHOLE where it's focused; told as the view moves (a few times a second at most) and when it rests.
   */
  onSizes?(sizes: Map<string, number>): void
  /** Why a frame's picture couldn't be had, when it couldn't. */
  problemOf?(frame: Frame): string | undefined
  /**
   * Items put by hand (by item key): false if they couldn't be. Drawn there at once, while the canvas has them where they
   * were, until it has them there too (or it's false).
   */
  onPlace(positions: Map<string, Pos>): Promise<boolean> | void
  /** Mark a frame, or pin one of the agent's notes (`on`: its id; `quote`: the words of it picked in the drawer). */
  onMark(on: string, shape: Shape, text?: string, quote?: string): Promise<string | undefined> | void
  onEditMark(mark: string, change: { text?: string; shape?: Shape }): void
  onUnmark(mark: string): void
  /** Take frames and prompts off the canvas (by id). */
  onRemove?(ids: string[]): void
  /** A prompt on the board changed (its words, references, settings), run (a change made first), or copied without its images. */
  onEditPrompt?(prompt: string, change: PromptChange): void
  onRunPrompt?(prompt: string, change?: PromptChange): Promise<unknown> | void
  onDuplicatePrompt?(prompt: string): void
  /**
   * Pictures put on the board: dropped (`at` the world point they were dropped on), or pasted (`centre`, the view's
   * middle). Every file dropped or pasted, images or not: the host says what won't do.
   */
  onAddImages?(files: File[], place: DropPlace): void
  /** Make images from a prompt and the selected frames. */
  onPrompt?(ask: PromptAsk): void
  /** Ask the agent for a round of pages from a prompt and the selected frames. */
  onAsk?(ask: PagesAsk): void
  /** What "Generate more" makes, as the user last switched it on this canvas (else as its frames suggest), and where a switch goes. */
  mode?: GenerateMode
  onMode?(mode: GenerateMode): void
  /**
   * The image models set up, in order, then any the canvas's prompts have that aren't (`listed` false): what a prompt
   * picks from, and what each takes. Unknown yet, no model is picked, and every option's offered.
   */
  imageModels?: ImageModelEntry[]
  /** The image model a prompt makes images with when it doesn't say (Settings' default). */
  imageModel?: string
  /** Why a model's images can't be made here (no key for its provider, say), when they can't. */
  imagesBlocked?(model: string | undefined): ReactNode
  /**
   * Open Send for the pending marks, and the frames given (ids) to go with them if the user likes (the head's button, or
   * an item's right-click); `null`: close it.
   */
  onSend?(selection: string[] | null): void
  /** Under the Send button while it's open: what goes with the marks, and sending them. */
  sendPanel?: ReactNode
  /** Markdown drawn: a note on the board (`note`: compact), or read in full in the drawer (`read`). */
  markdown(text: string, as: 'note' | 'read'): ReactNode
  /** Where the view starts, and where it's kept. */
  view?: View
  onView?(view: View): void
  /** Over the top right. */
  extra?: ReactNode
  /**
   * Whether what's dragged or resized snaps (to the grid, and lined up with what's near it), and whether the board
   * shows the grid: the host's to keep, else the board's own (both on). A change goes to `onSnap`, `onGrid`.
   */
  snap?: boolean
  onSnap?(on: boolean): void
  grid?: boolean
  onGrid?(on: boolean): void
  /** An item's right-click menu, its items there only when the host does them: text put on the clipboard, said in `said`. */
  onCopy?(text: string, said: string): void
  /** A frame's picture on the clipboard, or saved to a file. */
  onCopyImage?(frame: Frame): void
  onSaveImage?(frame: Frame): void
  /** A page frame captured again, or opened in a Browser pane. */
  onRecapture?(frame: string): void
  onOpenUrl?(url: string): void
  /** A picker of one of a few options (the prompt's count, shape, quality): the host's own, else a pill with a menu. */
  Choice?: ChoiceComponent
  /** The picker of a prompt's image model: the host's own (one that searches a long list), else a Choice of them. */
  ModelChoice?: ModelChoiceComponent
  /** The prompt's send button: the host's own (its composer's arrow), else a plain one. */
  Send?: SendComponent
}

/** Room kept around what's fitted into view, and at the foot for the prompt bar. */
const FIT_PAD = 80
const FIT_FOOT = 60
/** Narrower, a board is a phone's: what's over it hugs its edges (see styles.css), and fitting keeps clear of that instead. */
const NARROW = 600
/** The reading drawer's width, and the narrowest board it opens beside (narrower, the note covers the board). */
const DRAWER_W = 480
const DRAWER_MIN = 800

/** Where pictures put on the board go: dropped `at` a world point, or pasted in the view's `centre`. */
export type DropPlace = { at: { x: number; y: number } } | { centre: { x: number; y: number } }

/** Whether a key or a paste is a field's: typed into it, not the board's. */
const inField = (e: React.SyntheticEvent) => Boolean((e.target as HTMLElement).closest('textarea, input, select, [contenteditable]:not([contenteditable="false"])'))

/** An item of the right-click menu. */
type Entry = { label: string; hint?: string; run(): void }

const when = (on: unknown, entry: Entry): Entry[] => on ? [entry] : []

type MenuContext = {
  props: BoardProps
  a: Arranged
  references: string[]
  openNote(id: string): void
  fitTo(r: Rect, most?: number): void
  clearSelection(): void
}

/**
 * What an item's right-click menu offers, in groups: its frame actions take `ids`, the frame itself, or the frames
 * selected when it's one of them. An item's there only when the host does it.
 */
function menuOf(item: Item, ids: string[], { props, a, references, openNote, fitTo, clearSelection }: MenuContext): Entry[][] {
  const { onCopy, onCopyImage, onSaveImage, onRecapture, onOpenUrl, onSend, onRemove, onRunPrompt, onEditPrompt, onDuplicatePrompt } = props
  switch (item.kind) {
    case 'prompt': {
      const p = item.prompt
      const refs = references.join()
      return [
        [
          ...when(onRunPrompt && (p.text || p.variants?.length) && !isRunning(p) && !props.imagesBlocked?.(p.model), { label: p.made ? 'Run again' : 'Run', run: () => void onRunPrompt!(p.id) }),
          ...when(onEditPrompt && refs && refs !== p.inputs.join(), { label: `Use ${plural(references.length, 'selected image')}`, run: () => onEditPrompt!(p.id, { inputs: references }) }),
          ...when(onDuplicatePrompt, { label: 'Duplicate', run: () => onDuplicatePrompt!(p.id) }),
        ],
        [
          ...when(onCopy && p.text, { label: 'Copy prompt', run: () => onCopy!(p.text, 'Copied the prompt') }),
          ...when(onCopy, { label: 'Copy reference', run: () => onCopy!(p.id, `Copied ${p.id}`) }),
        ],
        when(onRemove, { label: 'Delete prompt', hint: keyLabel('backspace'), run: () => { onRemove!([p.id]); clearSelection() } }),
      ].filter((g) => g.length)
    }
    case 'ask':
      return [when(onCopy, { label: 'Copy text', run: () => onCopy!(item.ask, 'Copied the brief') })].filter((g) => g.length)
    case 'card':
      return [[
        { label: 'Read full note', run: () => openNote(item.id) },
        ...when(onCopy, { label: 'Copy markdown', run: () => onCopy!(item.card.text, 'Copied the note') }),
      ]]
    case 'frame': {
      const f = item.frame
      const page = f.kind !== 'image'
      const refs = ids.join(', ')
      return [
        [
          ...when(onSend, { label: 'Send to thread', run: () => onSend!(ids) }),
          ...when(page && f.url && onOpenUrl, { label: 'Open in Browser', run: () => onOpenUrl!(f.url) }),
          ...when(page && onRecapture, { label: 'Recapture', run: () => onRecapture!(f.id) }),
          { label: 'Zoom to fit', hint: keyLabel('shift+2'), run: () => {
            const rs = ids.map((id) => a.byKey.get(keyOf.frame(id))?.rect).filter((r): r is Rect => Boolean(r))
            if (rs.length) fitTo(boundsOf(rs), 2)
          } },
        ],
        [
          ...when(onCopy, { label: 'Copy reference', run: () => onCopy!(refs, `Copied ${refs}`) }),
          ...when(f.prompt && onCopy, { label: 'Copy prompt', run: () => onCopy!(f.prompt!, 'Copied the prompt') }),
          ...when(page && f.url && onCopy, { label: 'Copy URL', run: () => onCopy!(f.url, 'Copied the URL') }),
          ...when(f.snapshot && onCopyImage, { label: 'Copy image', run: () => onCopyImage!(f) }),
          ...when(f.snapshot && onSaveImage, { label: 'Save image…', run: () => onSaveImage!(f) }),
        ],
        when(onRemove, { label: 'Remove', hint: keyLabel('backspace'), run: () => { onRemove!(ids); clearSelection() } }),
      ].filter((g) => g.length)
    }
  }
}

const TOOL_KEYS: Record<string, Tool> = { v: 'select', h: 'hand', c: 'comment', o: 'ellipse', p: 'pen' }
const NUDGE_KEYS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }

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
      // Drawn BOARD_SCALE times its CSS size: its height in the world.
      const h = el.offsetHeight * BOARD_SCALE
      setHeights((all) => all[key] === h ? all : { ...all, [key]: h })
    })
    o.observe(el)
    observers.current.set(key, o)
  }, [])
  return [heights, measure]
}

/**
 * The canvas with what's been put by hand drawn where it was put, and `place` to put things. The canvas given has them
 * where they were until the daemon's change comes back: drawn from it alone, a frame let go jumps back for a frame or
 * more, then on. One is kept here until the canvas has it there, or the place has settled and the canvas changed since
 * (someone else moved it after); one that couldn't be placed goes back at once.
 */
function usePlacing(given: Canvas, onPlace: BoardProps['onPlace']) {
  const [placing, setPlacing] = useState<ReadonlyMap<string, { pos: Pos; settled: boolean }>>(new Map())
  const canvas = useMemo(() => placing.size ? placeItems(given, new Map([...placing].map(([k, p]) => [k, p.pos]))) : given, [given, placing])
  useEffect(() => {
    setPlacing((all) => {
      if (!all.size) return all
      const at = placedAt(given)
      const same = (a: Pos | undefined, b: Pos) => a?.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h
      const left = new Map([...all].filter(([k, p]) => at.has(k) && !p.settled && !same(at.get(k), p.pos)))
      return left.size === all.size ? all : left
    })
  }, [given])
  const place = useCallback((want: Map<string, Pos>) => {
    setPlacing((all) => new Map([...all, ...[...want].map(([k, pos]) => [k, { pos, settled: false }] as const)]))
    // Settled: those this place still holds are the canvas's again at its next change; refused, at once.
    const done = (ok: boolean) => setPlacing((all) => {
      const mine = [...want].filter(([k, pos]) => all.get(k)?.pos === pos).map(([k]) => k)
      if (!mine.length) return all
      const next = new Map(all)
      for (const k of mine) { if (ok) next.set(k, { ...next.get(k)!, settled: true }); else next.delete(k) }
      return next
    })
    void Promise.resolve(onPlace(want)).then((ok) => done(ok !== false), () => done(false))
  }, [onPlace])
  return { canvas, place }
}

export function Board(props: BoardProps) {
  const { srcOf } = props
  const { canvas, place } = usePlacing(props.canvas, props.onPlace)
  const [heights, measure] = useHeights()
  const a = useMemo(() => arrange(canvas, heights), [canvas, heights])

  const box = useRef<HTMLDivElement>(null)
  const [parked, setParked] = useState<DockEdge>('bottom')
  const [review, setReview] = useState<{ id: string; overview: View }>()
  const currentReview = useRef(review)
  currentReview.current = review
  const [size, setSize] = useState({ w: 0, h: 0, foot: 0 })
  // Keep the parked edge while the keyboard is up. A side needs 112 above, six 44px targets, 8 padding and 20 below.
  const room = size.h - size.foot
  const side = parked === 'left' || parked === 'right'
  const edge = size.h && side && room < 404 ? 'top' : parked
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const prompt = el.querySelector<HTMLElement>('.sc-gen')
    const read = () => {
      const foot = prompt?.offsetHeight ?? 0
      el.style.setProperty('--sc-foot', `${foot}px`)
      setSize({ w: el.clientWidth, h: el.clientHeight, foot })
    }
    read()
    const o = new ResizeObserver(read)
    if (prompt) o.observe(prompt)
    o.observe(el)
    return () => o.disconnect()
  }, [Boolean(props.onAsk || props.onPrompt)])

  // The note read in full: in a drawer at the board's right, or over all of it when the board is too narrow for both.
  const [reading, setReading] = useState<string | undefined>()
  const [view, setViewState] = useState<View>(() => props.view ?? { x: 60, y: 80, z: 0.25 })
  const viewRef = useRef(view)
  viewRef.current = view
  const setView = useCallback((next: View | ((v: View) => View)) => setViewState((v) => {
    const n = typeof next === 'function' ? next(v) : next
    return { ...n, z: clampZ(n.z) }
  }), [])
  // Kept once it's been moved (by the user, or fitted): the view it starts at is no one's choice.
  const onView = props.onView
  const start = useRef(view)
  const overview = review?.overview ?? view
  useEffect(() => {
    if (overview === start.current) return
    const t = setTimeout(() => onView?.(overview), 250)
    return () => clearTimeout(t)
  }, [overview, onView])

  // Fit between the navigation and the prompt, leaving room on whichever edge holds the touch tools.
  const clear = useCallback((): Rect => {
    const touch = window.matchMedia?.('(any-pointer: coarse)').matches
    if (!touch && !review && size.w >= NARROW) return { x: FIT_PAD, y: FIT_PAD, w: size.w - FIT_PAD * 2, h: size.h - FIT_PAD * 2 - FIT_FOOT }
    const x = !touch || edge === 'left' ? 76 : 16
    const y = (touch || review ? 136 : 112) + (review && size.w < NARROW ? 54 : 0) + (touch && edge === 'top' ? 64 : 0)
    const right = touch && edge === 'right' ? 76 : 16
    const bottom = size.foot + (touch && edge === 'bottom' ? 88 : 24)
    return { x, y, w: size.w - x - right, h: size.h - y - bottom }
  }, [size, edge, review])
  const roomy = useMemo(() => { const c = clear(); return c.w > 40 && c.h > 40 }, [clear])
  const fitTo = useCallback((r: Rect, most = 1) => {
    const c = clear()
    if (!r.w || c.w <= 40 || c.h <= 40) return
    const z = clampZ(Math.min(c.w / r.w, c.h / Math.max(r.h, 1), most))
    setView({ z, x: c.x + (c.w - r.w * z) / 2 - r.x * z, y: c.y + (c.h - r.h * z) / 2 - r.y * z })
  }, [clear, setView])
  const fit = useCallback(() => fitTo(a.bounds), [fitTo, a.bounds])

  const notes = useMemo(() => a.items.filter((i): i is Extract<Item, { kind: 'card' }> => i.kind === 'card'), [a])
  const readingAs: 'drawer' | 'sheet' | undefined = reading ? (size.w >= DRAWER_MIN ? 'drawer' : 'sheet') : undefined
  const readingCard = reading ? notes.find((n) => n.id === reading) : undefined
  /** Bring a box into the room left of the drawer, unless it's in it already; zoomed out to fit, never in. */
  const showBeside = useCallback((r: Rect) => {
    const room = { w: size.w - (size.w >= DRAWER_MIN ? DRAWER_W + 12 : 0), h: size.h - FIT_FOOT }
    if (room.w <= FIT_PAD) return
    setView((v) => {
      const [x, y] = [r.x * v.z + v.x, r.y * v.z + v.y]
      if (x >= 60 && y >= 50 && x + r.w * v.z <= room.w - 20 && y + r.h * v.z <= room.h - 120) return v
      const z = clampZ(Math.min(v.z, (room.w - 100) / r.w, (room.h - 180) / Math.max(r.h, 1)))
      return { z, x: (room.w - r.w * z) / 2 - r.x * z + 20, y: (room.h - 60 - r.h * z) / 2 - r.y * z }
    })
  }, [size, setView])
  /** Read a note: the drawer opens on it, the board slid so the note and its round's frames sit beside it. */
  const openNote = (id: string) => {
    const note = notes.find((n) => n.id === id)
    if (!note) return
    setReading(id)
    setSelected(new Set([note.key]))
    showBeside(boundsOf(a.items.filter((i) => i.round.id === note.round.id).map((i) => i.rect)))
  }

  // The canvas first seen with room to show it is fitted into view, unless the view kept from last time shows some of
  // it. After that, frames that turn up (a prompt's, the agent's) are brought into view.
  const seen = useRef<Set<string> | undefined>(undefined)
  useEffect(() => {
    if (!roomy || !a.items.length) return
    const keys = a.items.filter((i) => i.kind === 'frame' || i.kind === 'prompt').map((i) => i.key)
    if (!seen.current) {
      seen.current = new Set(keys)
      const shows = (r: Rect) => r.x * view.z + view.x < size.w && (r.x + r.w) * view.z + view.x > 0
        && r.y * view.z + view.y < size.h && (r.y + r.h) * view.z + view.y > 0
      if (!props.view || !a.items.some((i) => shows(i.rect))) fit()
      return
    }
    const fresh = keys.filter((k) => !seen.current!.has(k))
    for (const k of fresh) seen.current.add(k)
    if (!fresh.length || review) return
    const r = boundsOf(fresh.map((k) => a.byKey.get(k)!.rect))
    const [x, y] = [r.x * view.z + view.x, r.y * view.z + view.y]
    const inView = x > 60 && y > 50 && x + r.w * view.z < size.w - 20 && y + r.h * view.z < size.h - 150
    if (inView) return
    if (r.w * view.z > size.w - 160 || r.h * view.z > size.h - 260) fitTo(r)
    else setView((v) => ({ ...v, x: size.w / 2 - (r.x + r.w / 2) * v.z, y: (size.h - 120) / 2 - (r.y + r.h / 2) * v.z }))
  }, [a, size, roomy])

  const [tool, chooseTool] = useState<Tool>('select')
  const [ownSnap, setOwnSnap] = useState(true)
  const [ownGrid, setOwnGrid] = useState(true)
  const snap = props.snap ?? ownSnap
  const grid = props.grid ?? ownGrid
  const setSnap = (on: boolean) => { setOwnSnap(on); props.onSnap?.(on) }
  const setGrid = (on: boolean) => { setOwnGrid(on); props.onGrid?.(on) }
  const [space, setSpace] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [markSel, setMarkSel] = useState<string | undefined>()
  const [pinDraft, setPinDraft] = useState<{ on: string; x: number; y: number } | undefined>()
  const [openPin, setOpenPin] = useState<string | undefined>()
  const [focus, setFocus] = useState<string | undefined>()
  const [toast, setToast] = useState<string | undefined>()
  // After the initial overview fit. Leave selection, annotations and prompt inputs alone.
  const reveal = props.reveal
  useEffect(() => {
    if (!reveal || !roomy) return
    const item = a.byKey.get(keyOf.frame(reveal.frame))
    if (!item) {
      const message = `No frame ${reveal.frame} on this canvas.`
      console.warn(message)
      setToast(message)
    } else {
      setFocus(undefined)
      setReading(undefined)
      if (review) { setReview(undefined); return }
      fitTo(item.rect, 2)
    }
    reveal.done()
  }, [reveal, roomy, a, review, fitTo])
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(undefined), 3000); return () => clearTimeout(t) }, [toast])
  // Files dragged over the board: a drop zone over it. Entered and left once for each element they pass over, so counted.
  const [dropping, setDropping] = useState(false)
  const dragDepth = useRef(0)

  // Selection of things that went away goes too.
  useEffect(() => {
    setSelected((s) => { const kept = new Set([...s].filter((k) => a.byKey.has(k))); return kept.size === s.size ? s : kept })
  }, [a])

  const panning = tool === 'hand' || space
  // The tools' keys go to the board: focus a field or a pin's note dropped (closed, Escape, sent) comes back to it.
  const homeIfDropped = useCallback(() => setTimeout(() => {
    const at = document.activeElement
    if (!at || at === document.body) box.current?.focus({ preventScroll: true })
  }), [])
  const toWorld = (cx: number, cy: number): [number, number] => {
    const r = box.current!.getBoundingClientRect()
    return [(cx - r.left - view.x) / view.z, (cy - r.top - view.y) / view.z]
  }
  const toScreen = (x: number, y: number): [number, number] => [x * view.z + view.x, y * view.z + view.y]

  // Wheel: pan; pinch or ⌘/⌃: zoom about the pointer. Unless the gesture is a field's or a pane's (wheel.ts).
  useEffect(() => {
    const el = box.current
    if (!el) return
    let last: WheelGesture | undefined
    const wheel = (e: WheelEvent) => {
      const now = performance.now()
      last = { owner: wheelOwner(e, el, last, now), at: now }
      if (last.owner !== 'board') return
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
    // Caught on the way down, so nothing over the board takes a gesture that's the board's.
    el.addEventListener('wheel', wheel, { passive: false, capture: true })
    // Safari's own pinch (gesturestart/change) zooms the whole page: on the board, two fingers are the board's.
    const gesture = (e: Event) => e.preventDefault()
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) el.addEventListener(type, gesture, { passive: false })
    return () => {
      el.removeEventListener('wheel', wheel, { capture: true })
      for (const type of ['gesturestart', 'gesturechange', 'gestureend']) el.removeEventListener(type, gesture)
    }
  }, [setView])

  const zoomBy = (f: number) => setView((v) => {
    const z = clampZ(v.z * f)
    const cx = size.w / 2, cy = size.h / 2
    return { z, x: cx - (cx - v.x) * (z / v.z), y: cy - (cy - v.y) * (z / v.z) }
  })

  /** Whether an event is the board's own: one from a menu it opened (portalled out of it) still comes to it through React. */
  const ours = (e: React.SyntheticEvent) => Boolean(box.current?.contains(e.target as Node))

  const {
    gesture, lastPointer, allowFinger, reset: resetGesture,
    onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerLost: lost, onFreeKey: freeKey,
  } = useBoardGestures({
    box, canvas, a, heights, view, size, tool, panning, snap, selected, ours, toWorld,
    setView, setSelected, setMarkSel, setPinDraft, setOpenPin, setFocus, setToast, openNote, place,
    // A saved stroke can return after the user has stepped away. Don't select or open it then.
    onMark: async (on, shape) => {
      const id = await props.onMark(on, shape)
      return currentReview.current === review ? id ?? undefined : undefined
    },
  })

  function setTool(next: Tool) {
    // Re-tap the active tool to draw by finger again after using the Pencil.
    if (next === tool || next === 'select') allowFinger()
    chooseTool(next)
  }

  /** Whether a drag carries files (not words or a link from the page), for a board that takes them. */
  const carriesFiles = (e: React.DragEvent) => Boolean(props.onAddImages) && Array.from(e.dataTransfer?.types ?? []).includes('Files')
  const drag = {
    onDragEnter(e: React.DragEvent<HTMLDivElement>) {
      if (!carriesFiles(e)) return
      e.preventDefault()
      dragDepth.current++
      setDropping(true)
    },
    onDragOver(e: React.DragEvent<HTMLDivElement>) {
      if (!carriesFiles(e)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
    },
    onDragLeave(e: React.DragEvent<HTMLDivElement>) {
      if (!carriesFiles(e)) return
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (!dragDepth.current) setDropping(false)
    },
    onDrop(e: React.DragEvent<HTMLDivElement>) {
      if (!carriesFiles(e)) return
      e.preventDefault()
      dragDepth.current = 0
      setDropping(false)
      const files = Array.from(e.dataTransfer.files)
      if (!files.length) return
      const [x, y] = toWorld(e.clientX, e.clientY)
      box.current?.focus({ preventScroll: true })
      props.onAddImages!(files, { at: { x: r3(x), y: r3(y) } })
    },
  }

  /** ⌘V on the board (not in a field): the pictures on the clipboard, in the middle of the view. */
  function paste(e: React.ClipboardEvent<HTMLDivElement>) {
    if (!props.onAddImages || !ours(e) || inField(e)) return
    const data = e.clipboardData
    const files = data.files?.length ? Array.from(data.files)
      : Array.from(data.items ?? []).flatMap((item) => item.kind === 'file' ? item.getAsFile() ?? [] : [])
    if (!files.length) return
    e.preventDefault()
    const r = box.current!.getBoundingClientRect()
    const [x, y] = toWorld(r.left + size.w / 2, r.top + size.h / 2 - 40)
    props.onAddImages(files, { centre: { x: r3(x), y: r3(y) } })
  }

  const frames = useMemo(() => a.items.filter((i): i is Extract<Item, { kind: 'frame' }> => i.kind === 'frame'), [a])
  const ordered = useMemo(() => frames.map((f) => f.frame), [frames])
  const reviewing = review && frames.length > 1 ? frames.find((f) => f.id === review.id) : undefined
  function reviewFrame(id?: string) {
    resetGesture()
    setSelected(new Set())
    setMarkSel(undefined)
    setOpenPin(undefined)
    setPinDraft(undefined)
    if (!id) setView(overview)
    setReview(id ? { id, overview } : undefined)
  }
  const step = reviewing && frameNavigation(ordered, reviewing.frame, reviewFrame)
  // Only fit on a step, not as the user pans or annotates the frame.
  useLayoutEffect(() => {
    if (reviewing) fitTo(reviewing.rect, 2)
    else if (review) reviewFrame()
  }, [reviewing?.id])
  const selectedFrames = useMemo(() => frames.filter((f) => selected.has(f.key)), [frames, selected])
  const selectedFrameObjects = useMemo(() => selectedFrames.map((f) => f.frame), [selectedFrames])
  // "Generate more…" with no mode the user picked on this canvas: images where the selection is images, or, with none
  // selected, where most of the canvas's frames are; pages otherwise.
  const guessMode = useMemo<GenerateMode>(() => {
    const imageCount = (list: typeof frames) => list.filter((f) => f.frame.kind === 'image').length
    return selectedFrames.length
      ? imageCount(selectedFrames) === selectedFrames.length ? 'images' : 'pages'
      : frames.length && imageCount(frames) * 2 > frames.length ? 'images' : 'pages'
  }, [frames, selectedFrames])
  const selectedPrompts = useMemo(() => a.items.filter((i) => i.kind === 'prompt' && selected.has(i.key)).map((i) => i.id), [a, selected])
  /** The selected frames a prompt can be made from: those with a picture. */
  const references = useMemo(() => selectedFrames.filter((f) => f.frame.snapshot && !isCapturing(f.frame)).map((f) => f.id), [selectedFrames])
  const frameById = useMemo(() => new Map(frames.map((f) => [f.id, f.frame])), [frames])
  const promptField = (id: string) => box.current?.querySelector<HTMLTextAreaElement>(`[data-sc-item="${keyOf.prompt(id)}"] textarea`)

  function key(e: React.KeyboardEvent<HTMLDivElement>) {
    if (!ours(e) || inField(e) || freeKey(e)) return
    if (e.key === ' ') { setSpace(true); e.preventDefault(); return }
    const mod = e.metaKey || e.ctrlKey
    if (mod && e.key === 'a') { setSelected(new Set(reviewing ? [reviewing.key] : a.items.map((i) => i.key))); e.preventDefault(); return }
    if (mod || e.altKey) return

    const lower = e.key.toLowerCase()
    if (!e.shiftKey) {
      const t = TOOL_KEYS[lower]
      if (t) { setTool(t); e.preventDefault(); return }
      if (lower === 's') { setSnap(!snap); e.preventDefault(); return }
      if (lower === 'g') { setGrid(!grid); e.preventDefault(); return }
    }
    if (e.key === 'Escape') {
      if (reading || review || selected.size || markSel || pinDraft || tool !== 'select') {
        e.preventDefault()
        e.stopPropagation()
      }
      if (reading) { setReading(undefined); return }
      if (review) { reviewFrame(); return }
      setTool('select'); setSelected(new Set()); setMarkSel(undefined); setPinDraft(undefined)
      return
    }
    if (e.key === '!' || (e.shiftKey && e.key === '1')) { fit(); e.preventDefault(); return }
    if (e.key === '@' || (e.shiftKey && e.key === '2')) {
      const rs = [...selected].map((k) => a.byKey.get(k)?.rect).filter((r): r is Rect => Boolean(r))
      if (rs.length) fitTo(boundsOf(rs), 2)
      e.preventDefault()
      return
    }
    if (e.key === '/' && (props.onPrompt || props.onAsk)) { document.querySelector<HTMLTextAreaElement>('.sc-prompt textarea')?.focus(); e.preventDefault(); return }
    if (e.key === 'Enter') {
      if (selectedFrames.length === 1) { setFocus(selectedFrames[0]!.id); e.preventDefault(); return }
      const solo = selected.size === 1 ? [...selected][0]! : ''
      if (solo.startsWith('c:')) { openNote(solo.slice(2)); e.preventDefault(); return }
      if (solo.startsWith('p:')) { promptField(solo.slice(2))?.focus(); e.preventDefault(); return }
      return
    }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault()
      if (markSel) {
        const m = canvas.marks.find((m) => m.id === markSel)
        if (m?.status === 'pending') { props.onUnmark(m.id); setMarkSel(undefined) }
        return
      }
      const ids = [...selectedFrames.map((f) => f.id), ...selectedPrompts]
      if (ids.length && props.onRemove) { props.onRemove(ids); setSelected(new Set()) }
      return
    }
    const n = NUDGE_KEYS[e.key]
    if (n && selected.size) {
      const step = e.shiftKey ? 10 : 1
      const want = new Map<string, Pos>()
      for (const k of selected) {
        const r = a.byKey.get(k)?.rect
        if (r) want.set(k, { x: Math.round(r.x + n[0] * step), y: Math.round(r.y + n[1] * step), w: Math.round(r.w) })
      }
      place(placeByHand(canvas, heights, want))
      e.preventDefault()
    }
  }

  const menuCtx: MenuContext = { props, a, references, openNote, fitTo, clearSelection: () => setSelected(new Set()) }
  // The item right-clicked (or long-pressed), and the frames its frame actions take.
  const [menuAt, setMenuAt] = useState<{ key: string; ids: string[] } | undefined>()
  const menuItem = menuAt && a.byKey.get(menuAt.key)
  const menu = menuItem ? menuOf(menuItem, menuAt.ids, menuCtx) : []
  /**
   * The menu opening on an item: it's selected, unless it's one of those selected already (they stay so, as in Finder
   * or Figma). Anywhere else on the board (a round's head, a mark), there's no menu.
   */
  function opening(open: boolean, details: { event: Event; cancel(): void }) {
    if (!open) return
    const key = (details.event.target as Element | null)?.closest?.<HTMLElement>('[data-sc-item]')?.dataset.scItem
    const item = key ? a.byKey.get(key) : undefined
    const kept = Boolean(key && selected.has(key))
    const ids = item?.kind !== 'frame' ? [] : kept ? selectedFrames.map((f) => f.id) : [item.id]
    if (!key || !item || !menuOf(item, ids, menuCtx).length) { details.cancel(); return }
    // A finger's long press began a move: it's the menu's now.
    resetGesture()
    setMarkSel(undefined)
    if (!kept) setSelected(new Set([key]))
    setMenuAt({ key, ids })
  }

  const shaping = gesture.kind === 'move' || gesture.kind === 'resize' ? gesture : undefined
  const liveRects = useMemo(() => {
    const map = new Map<string, Rect>()
    const moveKeys = shaping?.kind === 'move' && shaping.moved ? new Set(shaping.keys) : undefined
    for (const i of a.items) {
      if (moveKeys?.has(i.key)) {
        const g = shaping as Extract<Gesture, { kind: 'move' }>
        map.set(i.key, { ...i.rect, x: i.rect.x + g.dx, y: i.rect.y + g.dy })
      } else if (shaping?.kind === 'resize' && shaping.key === i.key) {
        const h = i.kind === 'frame' ? frameHeight(i.frame.viewport, shaping.w) : i.rect.h
        map.set(i.key, { ...i.rect, w: shaping.w, h })
      } else {
        map.set(i.key, i.rect)
      }
    }
    return map
  }, [a, shaping])
  /** What a mark is on: a frame, or one of the agent's notes. */
  const rectOfTarget = (id: string) => liveRects.get(keyOf.frame(id)) ?? liveRects.get(keyOf.card(id))
  const dragging = gesture.kind === 'move' && gesture.moved

  const waiting = useMemo(() => pending(canvas), [canvas])
  const number = useMemo(() => new Map(waiting.map((m, i) => [m.id, i + 1])), [waiting])
  const ink = useMemo(() => canvas.marks.filter((m) => m.shape.kind !== 'note'), [canvas.marks])
  const hot = useMemo(() => new Set([...selectedFrames.map((f) => f.id), ...selectedPrompts]), [selectedFrames, selectedPrompts])

  // Drawn from where things are now (mid-move too), clear of the notes, the brief and the heads, the same at any zoom (a
  // line into a frame's top is covered over its label's room). Each line kept as it was drawn last unless what it joins
  // moved or something's now in its way: while something's moved or resized, the rest stay put; let go, a line takes a
  // much shorter way where one opened.
  const routes = useRef<Kept>(new Map())
  const { edges, topCuts } = useMemo(() => {
    const out = edgesOf(canvas, (id) => liveRects.get(keyOf.frame(id)) ?? liveRects.get(keyOf.prompt(id)), [
      ...a.items.filter((i) => i.kind === 'card' || i.kind === 'ask').map((i) => liveRects.get(i.key)!), ...a.heads,
    ], { routes: routes.current, moving: Boolean(shaping) })
    // Collect (x, y) where any line enters or leaves a frame's top (through its 60-unit label room), so a tiny
    // background sliver can cover the line behind the label at any zoom without a giant SVG <mask>.
    const cuts: { x: number; y: number }[] = []
    if (out.length) {
      const seen = new Set<string>()
      for (const r of routes.current.values()) {
        for (const l of r.drawn ?? r.lines) {
          for (const pt of [l.pts[0], l.pts[l.pts.length - 1]]) {
            if (!pt) continue
            for (const f of frames) {
              const fr = liveRects.get(f.key)!
              if (pt[0] >= fr.x && pt[0] <= fr.x + fr.w && Math.abs(pt[1] - (fr.y - 60)) < 1) {
                const k = `${pt[0]},${fr.y}`
                if (!seen.has(k)) { seen.add(k); cuts.push({ x: pt[0], y: fr.y }) }
                break
              }
            }
          }
        }
      }
    }
    return { edges: out, topCuts: cuts }
  }, [canvas, a, shaping, liveRects, frames])

  const inkDraft = gesture.kind === 'ellipse' || gesture.kind === 'pen' ? gesture : undefined

  const propsRef = useRef(props)
  propsRef.current = props
  const onRemovePrompt = useCallback((id: string) => { propsRef.current.onRemove?.([id]); setSelected(new Set()) }, [])
  const onCopyPrompt = useCallback((text: string) => { propsRef.current.onCopy?.(text, 'Copied the prompt') }, [])
  const onDropInput = useCallback((id: string) => setSelected((s) => { const n = new Set(s); n.delete(keyOf.frame(id)); return n }), [])
  const promptModes = useMemo<GenerateMode[]>(() => [...(props.onAsk ? ['pages' as const] : []), ...(props.onPrompt ? ['images' as const] : [])], [Boolean(props.onAsk), Boolean(props.onPrompt)])
  const selectedIdsRef = useRef<string[]>([])
  selectedIdsRef.current = selectedFrames.map((f) => f.id)
  const onPromptPages = useCallback((prompt: string, n: number) => propsRef.current.onAsk?.({ prompt, inputs: selectedIdsRef.current, n }), [])
  const sizeRef = useRef(size)
  sizeRef.current = size
  const onPromptImages = useCallback((prompt: string, options: PromptOptions) => {
    const r = box.current!.getBoundingClientRect()
    const v = viewRef.current
    const cx = (r.left + sizeRef.current.w / 2 - r.left - v.x) / v.z
    const cy = (r.top + sizeRef.current.h / 2 - 40 - r.top - v.y) / v.z
    propsRef.current.onPrompt?.({ prompt, inputs: selectedIdsRef.current, options, centre: { x: cx, y: cy } })
  }, [])

  const focusFrame = focus ? frames.find((f) => f.id === focus) : undefined

  // How big each picture is drawn, for the host to read it about that big.
  useDrawnSizes(props.onSizes, { a, view, size, focus, reading, selected, resizing: gesture.kind === 'resize' ? gesture : undefined })

  return (
    <div ref={box} tabIndex={0}
      className={`sc is-${panning ? 'hand' : tool}${gesture.kind === 'pan' || gesture.kind === 'pinch' ? ' is-panning' : ''}${dragging ? ' is-dragging' : ''}${readingAs ? ` is-reading-${readingAs}` : ''}`}
      style={{ '--sc-drawer': `${readingAs === 'drawer' ? DRAWER_W + 12 : 0}px` } as React.CSSProperties}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={lost} onLostPointerCapture={lost}
      {...drag} onPaste={paste}
      onDoubleClick={(e) => {
        // A finger's double tap is the board's own (some browsers send dblclick for it too, some don't).
        if (lastPointer.current === 'touch' || !ours(e)) return
        const key = (e.target as HTMLElement).closest<HTMLElement>('[data-sc-item]')?.dataset.scItem
        if (key?.startsWith('f:')) setFocus(key.slice(2))
        if (key?.startsWith('c:')) openNote(key.slice(2))
        if (key?.startsWith('p:') && !(e.target as HTMLElement).closest('[data-sc-stop]')) promptField(key.slice(2))?.focus()
      }}
      onBlur={(e) => { if (!e.relatedTarget && e.target !== box.current) homeIfDropped() }}
      onKeyDown={key} onKeyUp={(e) => { if (freeKey(e)) return; if (e.key === ' ') setSpace(false) }}>

      {grid && <Dots x={view.x} y={view.y} z={view.z} />}

      <ContextMenu.Root onOpenChange={opening}>
        <ContextMenu.Trigger>
          <div className="sc__world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}>
            <EdgesLayer z={view.z} edges={edges} topCuts={topCuts} hot={hot} />
            <WorldItems heads={a.heads} items={a.items} liveRects={liveRects} measure={measure} reading={reading}
              markdown={props.markdown} frameById={frameById} srcOf={srcOf} problemOf={props.problemOf}
              references={references} Choice={props.Choice} ModelChoice={props.ModelChoice} imagesBlocked={props.imagesBlocked}
              imageModels={props.imageModels} imageModel={props.imageModel}
              onEditPrompt={props.onEditPrompt} onRunPrompt={props.onRunPrompt} onDuplicatePrompt={props.onDuplicatePrompt}
              onRemovePrompt={props.onRemove ? onRemovePrompt : undefined} onCopyPrompt={props.onCopy ? onCopyPrompt : undefined} />
            <InkLayer z={view.z} ink={ink} liveRects={liveRects} markSel={markSel} draft={inkDraft} />
          </div>
        </ContextMenu.Trigger>
        {/* Closed, the focus goes back to the board, unless what was picked took it (Send's field). */}
        <ContextMenu.Popup className="sc-context-menu" finalFocus={() => {
          const at = document.activeElement
          return !at || at === document.body || Boolean(at.closest('.superego-menu')) ? box.current : false
        }}>
          {menu.map((group, i) => (
            <Fragment key={i}>
              {i > 0 && <Menu.Separator />}
              {group.map((entry) => <Menu.Item key={entry.label} hint={entry.hint} onClick={entry.run}>{entry.label}</Menu.Item>)}
            </Fragment>
          ))}
        </ContextMenu.Popup>
      </ContextMenu.Root>

      {/* Screen-sized things over the world: labels, selection, pins, the marquee. Positioned via translate3d for zero layout reflow on pan/zoom. */}
      <div className="sc__over">
        <FrameLabels frames={frames} liveRects={liveRects} view={view} size={size} selected={selected} />
        <Selection selected={selected} liveRects={liveRects} view={view} dragging={dragging} />
        <GestureShapes gesture={gesture} view={view} />
        {canvas.marks.map((m) => {
          const r = rectOfTarget(m.on)
          if (!r) return null
          const [ax, ay] = anchorOf(m.shape, r)
          const [x, y] = toScreen(ax, ay)
          const open = openPin === m.id
          if (!open && size.w > 0 && size.h > 0 && (x < -40 || x > size.w + 40 || y < -40 || y > size.h + 40)) return null
          return (
            <Pin key={m.id} mark={m} x={x} y={y} room={size.w} n={number.get(m.id)} open={open} selected={markSel === m.id}
              onOpen={() => { setOpenPin(m.id); setMarkSel(m.id) }} onClose={() => { setOpenPin(undefined); homeIfDropped() }}
              onSave={(text) => {
                // A note is its words; a circle or a stroke stays without them.
                if (text.trim() || m.shape.kind !== 'note') props.onEditMark(m.id, { text: text.trim() })
                else props.onUnmark(m.id)
              }}
              onDelete={() => { props.onUnmark(m.id); setOpenPin(undefined); setMarkSel(undefined) }} />
          )
        })}
        {pinDraft && (() => {
          const r = rectOfTarget(pinDraft.on)
          if (!r) return null
          const [x, y] = toScreen(r.x + pinDraft.x * r.w, r.y + pinDraft.y * r.h)
          return (
            <div className="sc-pin is-draft" style={{ transform: `translate3d(${x}px, ${y}px, 0)` }} data-sc-stop>
              <span className="sc-pin__dot">{waiting.length + 1}</span>
              <PinField initial="" placeholder="Say what should change…" style={besidePin(x, size.w, 30, 240)} onDone={(text) => {
                setPinDraft(undefined)
                homeIfDropped()
                if (text?.trim()) void Promise.resolve(props.onMark(pinDraft.on, { kind: 'note', x: pinDraft.x, y: pinDraft.y }, text.trim()))
              }} />
            </div>
          )
        })()}
      </div>

      {!a.items.length && <div className="sc__empty">{props.onPrompt || props.onAsk ? 'Describe what to make below, or let the agent put frames here.' : 'The agent puts the brief and each round here.'}</div>}

      {dropping && <div className="sc__drop" aria-hidden><span>Drop images to add them</span></div>}

      <div className="sc__head" data-sc-stop>
        <b>{canvas.title || 'Canvas'}</b>
        {props.onSend && (
          <span className="sc-sendwrap">
            <button type="button" className={`sc-btn${waiting.length || selectedFrames.length ? ' is-primary' : ''}`} disabled={!waiting.length && !selectedFrames.length}
              onClick={() => props.onSend?.(props.sendPanel ? null : selectedFrames.map((f) => f.id))} aria-expanded={Boolean(props.sendPanel)}>
              {waiting.length ? `Send ${plural(waiting.length, 'note')}` : selectedFrames.length ? `Send ${selectedFrames.length} selected` : 'No notes to send'}
            </button>
            {props.sendPanel}
          </span>
        )}
        {props.extra}
      </div>

      {step && reviewing && (
        <div className="sc__step" data-sc-stop>
          <button type="button" aria-label="Previous frame" onClick={() => step.go(-1)}>‹</button>
          <b aria-live="polite">{step.i + 1} of {frames.length} · {frameTitle(reviewing.frame)}</b>
          <button type="button" aria-label="Next frame" onClick={() => step.go(1)}>›</button>
        </div>
      )}

      <div className="sc__tools" data-edge={edge} data-short={room < 242 || undefined} role="toolbar" aria-label="Tools" data-sc-stop>
        <DockGrip edge={parked} onDock={setParked} />
        {TOOLS.map((t) => (
          <button key={t.id} type="button" className={tool === t.id ? 'is-on' : ''} aria-pressed={tool === t.id}
            title={`${t.label} (${t.key})`} aria-label={t.label} aria-keyshortcuts={t.key} onClick={() => setTool(t.id)}>{t.icon}<kbd className="sc__key" aria-hidden>{t.key}</kbd></button>
        ))}
      </div>

      <div className="sc__zoom" data-sc-stop>
        {frames.length > 1 && <button type="button" className={`sc__review sc__toggle${review ? ' is-on' : ''}`} aria-pressed={Boolean(review)} aria-label="Review stepper" title="Review stepper"
          onClick={() => reviewFrame(review ? undefined : (selectedFrames[0] ?? frames[0]!).id)}>{svg(<path d="M3 5 1 8l2 3m10-6 2 3-2 3M5 3h6v10H5z" />)}</button>}
        <button type="button" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.25)}>−</button>
        <button type="button" className="sc__pct" title={`Fit (${keyLabel('shift+1')})`} onClick={fit}>{Math.round(view.z * 100)}%</button>
        <button type="button" aria-label="Zoom in" onClick={() => zoomBy(1.25)}>+</button>
        <span className="sc__sep" aria-hidden />
        <button type="button" className={`sc__toggle${snap ? ' is-on' : ''}`} aria-pressed={snap} aria-label="Snap" title={`Snap (S); hold ${FREE_LABEL} to drag freely`}
          {...shortcutAttributes('S')} onClick={() => setSnap(!snap)}>{SNAP_ICON}</button>
        <button type="button" className={`sc__toggle${grid ? ' is-on' : ''}`} aria-pressed={grid} aria-label="Show grid" title="Show grid (G)"
          {...shortcutAttributes('G')} onClick={() => setGrid(!grid)}>{GRID_ICON}</button>
      </div>

      {(props.onPrompt || props.onAsk) && (
        <PromptBar inputs={selectedFrameObjects} srcOf={srcOf} Choice={props.Choice} ModelChoice={props.ModelChoice} Send={props.Send} models={props.imageModels}
          modes={promptModes} mode={props.mode} guess={guessMode} onMode={props.onMode} imagesBlocked={props.imagesBlocked} defaultModel={props.imageModel}
          onDrop={onDropInput} onPages={onPromptPages} onImages={onPromptImages} />
      )}

      {toast && <div className="sc__toast" role="status">{toast}</div>}

      {readingCard && readingAs && (
        <NoteReader as={readingAs} card={readingCard.card} round={readingCard.round} at={notes.indexOf(readingCard)} of={notes.length}
          marks={canvas.marks.filter((m) => m.on === readingCard.id)} number={number}
          onComment={(quote, text, y) => void Promise.resolve(props.onMark(readingCard.id, { kind: 'note', x: 1, y: r3(Math.min(1, Math.max(0, y))) }, text, quote))}
          body={props.markdown(readingCard.card.text, 'read')} srcOf={srcOf}
          onGo={(d) => { const n = notes[(notes.indexOf(readingCard) + d + notes.length) % notes.length]; if (n) openNote(n.id) }}
          onFrame={(id) => { setSelected(new Set([keyOf.frame(id)])); const r = a.byKey.get(keyOf.frame(id))?.rect; if (r) showBeside(r) }}
          onClose={() => { setReading(undefined); box.current?.focus({ preventScroll: true }) }} />
      )}

      {focusFrame && (
        <Focus frames={ordered} at={focusFrame.frame} srcOf={srcOf} onGo={setFocus} onClose={() => { setFocus(undefined); box.current?.focus() }}
          onUse={(id) => { setSelected(new Set([keyOf.frame(id)])); setFocus(undefined); setTimeout(() => document.querySelector<HTMLTextAreaElement>('.sc-prompt textarea')?.focus()) }}
          canPrompt={Boolean(props.onPrompt || props.onAsk)} />
      )}
    </div>
  )
}

const EdgesLayer = memo(function EdgesLayer({ z, edges, topCuts, hot }: {
  z: number; edges: Edge[]; topCuts: { x: number; y: number }[]; hot: Set<string>
}) {
  return (
    <svg className="sc__edges" style={{ '--sc-z': z } as React.CSSProperties} aria-hidden>
      {edges.map((e, i) => <path key={i} d={e.d} className={e.ids.some((id) => hot.has(id)) ? 'is-hot' : ''} />)}
      {topCuts.map((c, i) => <rect key={i} className="sc-edges__label" x={c.x} y={c.y} />)}
    </svg>
  )
})

const InkLayer = memo(function InkLayer({ z, ink, liveRects, markSel, draft }: {
  z: number; ink: Mark[]; liveRects: Map<string, Rect>; markSel?: string
  draft?: Extract<Gesture, { kind: 'ellipse' | 'pen' }>
}) {
  return (
    <svg className="sc__ink" style={{ '--sc-z': z } as React.CSSProperties} aria-hidden>
      {ink.map((m) => {
        const r = liveRects.get(keyOf.frame(m.on))
        return r ? <InkMark key={m.id} shape={m.shape} r={r} className={`${markSel === m.id ? 'is-selected' : ''} is-${m.status}`} id={m.id} /> : null
      })}
      {draft?.kind === 'ellipse' && (() => { const r = normRect(draft); return <ellipse className="is-draft" cx={r.x + r.w / 2} cy={r.y + r.h / 2} rx={r.w / 2} ry={r.h / 2} /> })()}
      {draft?.kind === 'pen' && <path className="is-draft" d={smoothPath(draft.points)} />}
    </svg>
  )
})

const WorldItems = memo(function WorldItems({
  heads, items, liveRects, measure, reading, markdown, frameById, srcOf, problemOf, references,
  Choice, ModelChoice, imagesBlocked, imageModels, imageModel,
  onEditPrompt, onRunPrompt, onDuplicatePrompt, onRemovePrompt, onCopyPrompt,
}: {
  heads: Head[]; items: Item[]; liveRects: Map<string, Rect>; measure: (key: string) => (el: HTMLElement | null) => void
  reading?: string; markdown: BoardProps['markdown']; frameById: Map<string, Frame>; srcOf: BoardProps['srcOf']
  problemOf?: BoardProps['problemOf']; references: string[]; Choice?: ChoiceComponent; ModelChoice?: ModelChoiceComponent
  imagesBlocked?: BoardProps['imagesBlocked']; imageModels?: ImageModelEntry[]; imageModel?: string
  onEditPrompt?: BoardProps['onEditPrompt']; onRunPrompt?: BoardProps['onRunPrompt']; onDuplicatePrompt?: BoardProps['onDuplicatePrompt']
  onRemovePrompt?: (id: string) => void; onCopyPrompt?: (text: string) => void
}) {
  return (
    <>
      {heads.map((h) => (
        <div key={h.round.id} className="sc-head" style={{ left: h.x, top: h.y, ...boardScaled }}>
          <b>{h.round.n ? `Round ${h.round.n}` : 'Brief'}</b><span>{h.round.kind}</span>
        </div>
      ))}
      {items.map((i) => {
        const r = liveRects.get(i.key)!
        if (i.kind === 'ask') return (
          <div key={i.key} className="sc-sticky" style={{ left: r.x, top: r.y, width: r.w / BOARD_SCALE, ...boardScaled }} ref={measure(i.key)} data-sc-item={i.key}>{i.ask}</div>
        )
        if (i.kind === 'card') return (
          <NoteView key={i.key} item={i} rect={r} measure={measure} open={reading === i.id} markdown={markdown} />
        )
        if (i.kind === 'prompt') return (
          <PromptView key={i.key} item={i} rect={r} measure={measure} frameById={frameById} srcOf={srcOf}
            references={references} Choice={Choice} ModelChoice={ModelChoice} blocked={imagesBlocked?.(i.prompt.model)}
            models={imageModels} defaultModel={imageModel}
            onEditPrompt={onEditPrompt} onRunPrompt={onRunPrompt} onDuplicatePrompt={onDuplicatePrompt}
            onRemovePrompt={onRemovePrompt} onCopyPrompt={onCopyPrompt} />
        )
        return <FrameView key={i.key} item={i} rect={r} src={srcOf(i.frame)} problem={problemOf?.(i.frame)} />
      })}
    </>
  )
})

/**
 * The dot grid under the world, on the screen: Snap's grid at this zoom, and five times it; the finer fades out as its
 * dots crowd (snap.ts, gridLevels). A dot sits on each of the grid's crossings.
 *
 * One SVG pattern, a tile of the coarser step with its dot in the middle and the finer ones around it. On pan (same
 * zoom), the pattern itself never mutates: the oversized SVG shifts by (x mod coarse, y mod coarse) via GPU translate3d
 * with zero SVG repaints while keeping exact sub-pixel alignment with the world's origin.
 */
const Dots = memo(function Dots({ x, y, z }: { x: number; y: number; z: number }) {
  const id = useId()
  const { fine, coarse, fade } = gridLevels(z)
  const mid = coarse / 2
  const ox = ((x % coarse) + coarse) % coarse - coarse
  const oy = ((y % coarse) + coarse) % coarse - coarse
  const pattern = useMemo(() => {
    const around: ReactNode[] = []
    if (fade > 0) for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) if (i || j) around.push(<circle key={`${i},${j}`} cx={mid + i * fine} cy={mid + j * fine} r={0.9} />)
    return (
      <pattern id={id} patternUnits="userSpaceOnUse" x={-mid} y={-mid} width={coarse} height={coarse}>
        <g className="sc__dots is-fine" opacity={fade}>{around}</g>
        <circle className="sc__dots is-coarse" cx={mid} cy={mid} r={1.1} />
      </pattern>
    )
  }, [id, fine, coarse, fade, mid])
  return (
    <svg className="sc__grid" aria-hidden style={{ width: `calc(100% + ${coarse * 2}px)`, height: `calc(100% + ${coarse * 2}px)`, transform: `translate3d(${ox}px, ${oy}px, 0)` }}>
      {pattern}
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  )
})

// ── Icons ───────────────────────────────────────────────────────────────────────────────────────────────────────────

type DockEdge = 'left' | 'right' | 'top' | 'bottom'

function DockGrip({ edge, onDock }: { edge: DockEdge; onDock(edge: DockEdge): void }) {
  const drag = useRef<{ id: number; start: DockEdge } | undefined>(undefined)
  const cancel = (e: React.PointerEvent) => {
    if (drag.current?.id !== e.pointerId) return
    onDock(drag.current.start)
    drag.current = undefined
  }
  return <span className="sc__grip" title="Move tools"
    onPointerDown={(e) => {
      if (drag.current || e.button !== 0) return
      e.currentTarget.setPointerCapture(e.pointerId)
      drag.current = { id: e.pointerId, start: edge }
    }}
    onPointerMove={(e) => {
      if (drag.current?.id !== e.pointerId) return
      const r = e.currentTarget.closest('.sc')!.getBoundingClientRect()
      const x = e.clientX - r.left, y = e.clientY - r.top
      onDock(Math.min(x, r.width - x) < Math.min(y, r.height - y)
        ? x < r.width / 2 ? 'left' : 'right'
        : y < r.height / 2 ? 'top' : 'bottom')
    }}
    onPointerUp={(e) => { if (drag.current?.id === e.pointerId) drag.current = undefined }}
    onPointerCancel={cancel} onLostPointerCapture={cancel} />
}

const svg = (d: ReactNode) => <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">{d}</svg>
const TOOLS: { id: Tool; label: string; key: string; icon: ReactNode }[] = [
  { id: 'select', label: 'Select', key: 'V', icon: svg(<path d="M3.5 2.5l9 4.2-3.9 1.2-1.6 3.8z" fill="currentColor" />) },
  { id: 'hand', label: 'Hand', key: 'H', icon: svg(<path d="M5 8V4a1 1 0 012 0v3m0-4a1 1 0 012 0v4m0-3a1 1 0 012 0v5c0 2.5-1.5 4-4 4-1.8 0-2.7-.8-3.6-2.2L2.6 9.4a1 1 0 011.6-1.2L5 9" />) },
  { id: 'comment', label: 'Pin a note', key: 'C', icon: svg(<path d="M8 13.5c3.3 0 5.5-2.2 5.5-5S11.3 3.5 8 3.5 2.5 5.7 2.5 8.5c0 1.2.4 2.2 1.1 3l-.6 2.2 2.4-.8c.8.4 1.7.6 2.6.6z" />) },
  { id: 'ellipse', label: 'Circle', key: 'O', icon: svg(<ellipse cx="8" cy="8" rx="5.5" ry="4.5" />) },
  { id: 'pen', label: 'Pen', key: 'P', icon: svg(<path d="M3 13c2-1 2.5-4 4.5-6s4-2.5 5.5-4M3 13l1-3" />) },
]

const SNAP_ICON = svg(<path d="M4 2.5v5a4 4 0 008 0v-5M4 5h2.5M9.5 5H12M6.5 2.5v5a1.5 1.5 0 003 0v-5" />)
const GRID_ICON = svg(<>{[4, 8, 12].flatMap((x) => [4, 8, 12].map((y) => <circle key={`${x}.${y}`} cx={x} cy={y} r=".9" fill="currentColor" stroke="none" />))}</>)
