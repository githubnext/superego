// The free canvas: frames as images on a plain board (a label above each, nothing on them), pan and zoom, select (click,
// shift-click, a marquee), move, resize, pins and marks on frames, curves of what was made from what, a prompt bar that
// takes the selected frames as its inputs, a focused view of one frame, and each item's right-click menu. React only:
// the Canvas pane and the lab mount it, each giving it the canvas and what to do with each change.
import { Fragment, memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { keyLabel } from '@superegotools/app/ui'
import { ContextMenu, Menu, shortcutAttributes, underFinger } from '@superegotools/ui'
import {
  bareName, IMAGE_PROVIDERS, IMAGE_SIZES, modelRef, pending, plural, referencesProblem, RUN_MODES, shapesOf, type ImageModelEntry, type Quality, type RunMode, type Canvas, type Card, type Frame, type Mark, type Pos,
  type Round, type Shape, type Viewport,
} from './shared.ts'
import {
  arrange, BOARD_SCALE, boundsOf, edgesOf, frameHeight, frameTitle, intersects, keyOf, NOTE_H, placeByHand, placeItems, placedAt, type Arranged, type Edge, type Head, type Heights, type Item, type Kept, type PromptChange, type Rect,
} from './model.ts'
import { drawnPx, nearView, WHOLE } from './sizes.ts'
import { GRID, gridLevels, snapMove, snapResize, type Guide } from './snap.ts'
import { wheelOwner, type WheelGesture } from './wheel.ts'

export type View = { x: number; y: number; z: number }
export type Tool = 'select' | 'hand' | 'comment' | 'ellipse' | 'pen'

export type PromptOptions = { n: number; size: Viewport; quality: Quality; model?: string; mode?: RunMode }
export type PromptAsk = { prompt: string; inputs: string[]; options: PromptOptions; centre: { x: number; y: number } }
/** What "Generate more" makes: pages, by the agent, or images, by the image model. */
export type GenerateMode = 'pages' | 'images'
export type PagesAsk = { prompt: string; inputs: string[]; n: number }

export type BoardProps = {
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

export type ChoiceOption<T> = { value: T; label: string; short?: string; hint?: string; icon?: ReactNode }
export type ChoiceProps<T> = { label: string; value: T; options: ChoiceOption<T>[]; onChange(value: T): void }
export type ChoiceComponent = <T extends string | number>(props: ChoiceProps<T>) => ReactNode
export type SendComponent = (props: { label: string; disabled?: boolean; onClick(): void }) => ReactNode
export type ModelChoiceProps = { label: string; value: string; models: ImageModelEntry[]; onChange(model: string): void; Choice?: ChoiceComponent }
export type ModelChoiceComponent = (props: ModelChoiceProps) => ReactNode

/** The image models as a Choice: those set up, each with its provider's name, and the one picked even if it isn't. */
function PlainModelChoice({ label, value, models, onChange, Choice = PillChoice }: ModelChoiceProps) {
  const options = [...models, ...(models.some((m) => m.id === value) ? [] : [modelInfo(models, value)])]
    .map((m) => ({ value: m.id, label: m.label, hint: IMAGE_PROVIDERS[m.provider]?.name ?? m.provider }))
  return <Choice label={label} value={value} onChange={onChange} options={options} />
}

function PlainSend({ label, disabled, onClick }: { label: string; disabled?: boolean; onClick(): void }) {
  return <button type="button" className="sc-send" disabled={disabled} onClick={onClick} aria-label={label}>↑</button>
}

/** Room kept around what's fitted into view, and at the foot for the prompt bar. */
const FIT_PAD = 80
const FIT_FOOT = 60
/** Narrower, a board is a phone's: what's over it hugs its edges (see styles.css), and fitting keeps clear of that instead. */
const NARROW = 600
/** The reading drawer's width, and the narrowest board it opens beside (narrower, the note covers the board). */
const DRAWER_W = 480
const DRAWER_MIN = 800
const MIN_Z = 0.02
const MAX_Z = 4
/** The board's own things (heads, stickies, notes): drawn BOARD_SCALE times their CSS size, from their top left. */
const boardScaled = { transform: `scale(${BOARD_SCALE})`, transformOrigin: '0 0' } as const
/** How often (ms) at most the sizes pictures are drawn at are told, while the view moves. */
const SIZES_EVERY = 150
const clampZ = (z: number) => Math.min(MAX_Z, Math.max(MIN_Z, z))
const r3 = (n: number) => Math.round(n * 1000) / 1000

/** The shapes an image is made in, and its qualities: as the prompt box and a prompt on the board offer them. */
const SHAPES: { label: string; size: Viewport }[] = IMAGE_SIZES.map(({ label, width, height }) => ({ label, size: { width, height } }))
const SHAPE_OPTIONS = SHAPES.map((s, i) => ({ value: i, label: s.label, icon: <Aspect size={s.size} /> }))
const QUALITY_OPTIONS = [{ value: 'low' as const, label: 'Draft', hint: 'fast' }, { value: 'medium' as const, label: 'Good' }, { value: 'high' as const, label: 'Best', hint: 'slow' }]
/** What a model takes when it isn't known yet (the models not heard of): everything, so nothing's hidden that shouldn't be. */
const UNKNOWN: ImageModelEntry['caps'] = { ratios: IMAGE_SIZES.map((s) => s.ratio), qualities: QUALITY_OPTIONS.map((q) => q.value), references: { min: 0, max: 16 } }
/** A model as the board knows it: set up (or asked about), else its id alone, taking anything. */
const modelInfo = (models: ImageModelEntry[] | undefined, id: string): ImageModelEntry => models?.find((m) => m.id === id)
  ?? { id, label: bareName(id), provider: modelRef(id)?.provider ?? 'openai', caps: UNKNOWN, ready: true, listed: false }
/**
 * What a prompt picks with a model: the shapes it makes and the qualities it has (as options), why it can't be made from
 * these references, and a change picking it makes (its shape and quality, where the model has neither).
 */
function fitTo(info: ImageModelEntry | undefined, now: { size: number; quality: Quality; references: number }) {
  const shapes = info ? shapesOf(info.caps) : [0, 1, 2]
  const qualities = info ? info.caps.qualities : UNKNOWN.qualities
  return {
    shapes: SHAPE_OPTIONS.filter((o) => shapes.includes(o.value)),
    qualities: QUALITY_OPTIONS.filter((q) => qualities.includes(q.value)),
    references: info && referencesProblem(info, now.references),
    /** The shape (an index of SHAPES) and quality picking `next` takes: as now, where it has them. */
    picking(next: ImageModelEntry) {
      const s = shapesOf(next.caps)
      const q = next.caps.qualities
      return { size: s.length && !s.includes(now.size) ? s[0]! : now.size, quality: q.length && !q.includes(now.quality) ? q.at(-1)! : now.quality }
    },
  }
}
/** How several images are made from the prompt: rewritten into directions, or as written. */
const RUN_MODE_OPTIONS = (Object.keys(RUN_MODES) as RunMode[]).map((value) => ({ value, label: RUN_MODES[value].label, hint: RUN_MODES[value].about }))
/** In place of the quality, for a model without: why there's none to pick. */
const NoQuality = ({ label }: { label: string }) => (
  <span className="sc-pnode__hint sc-noquality" title={`${label} makes its images in one quality.`}>No quality setting</span>
)
/** In place of the shape, for a model that picks its own. */
const OwnShape = ({ label }: { label: string }) => (
  <span className="sc-pnode__hint sc-noquality" title={`${label} picks the shape of its images itself.`}>Its own shape</span>
)

/** Where pictures put on the board go: dropped `at` a world point, or pasted in the view's `centre`. */
export type DropPlace = { at: { x: number; y: number } } | { centre: { x: number; y: number } }

/** Whether a key or a paste is a field's: typed into it, not the board's. */
const inField = (e: React.SyntheticEvent) => Boolean((e.target as HTMLElement).closest('textarea, input, select, [contenteditable]:not([contenteditable="false"])'))

/** A Mac's ⌃-click is a right-click: the context menu's, not a press on the board. */
const MAC = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform || navigator.userAgent)
/** Held while dragging or resizing, it goes where it's put, unsnapped: the command key (⌘, Ctrl off macOS). */
const FREE_KEY = MAC ? 'Meta' : 'Control'
const FREE_LABEL = MAC ? '⌘' : 'Ctrl'
const freeHeld = (e: { metaKey: boolean; ctrlKey: boolean }) => MAC ? e.metaKey : e.ctrlKey

/** An item of the right-click menu. */
type Entry = { label: string; hint?: string; run(): void }

/** How far a press goes before it's a drag rather than a tap: a finger wobbles more than a mouse. */
const SLOP = { mouse: 3, touch: 8 }
/** Two taps this close in time (ms) and place (px) are a double tap. */
const DOUBLE_TAP = { ms: 350, px: 30 }

type Gesture =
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

type Point = { x: number; y: number }

/** Two fingers moved: the view zoomed about where they were by how much further apart they are, and moved with them. */
export function pinchView(v: View, from: { mx: number; my: number; dist: number }, to: { mx: number; my: number; dist: number }): View {
  const z = clampZ(v.z * (from.dist > 0 ? to.dist / from.dist : 1))
  const k = z / v.z
  return { z, x: to.mx - (from.mx - v.x) * k, y: to.my - (from.my - v.y) * k }
}

/** Where a popover beside a pin starts (from the pin) and how wide it is, kept inside a board `room` wide. */
function besidePin(x: number, room: number, gap: number, width: number): { left: number; width: number } {
  const w = Math.max(160, Math.min(width, room - 24))
  return { width: w, left: Math.min(gap, Math.max(12 - x, room - 12 - w - x)) }
}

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
  useEffect(() => {
    if (view === start.current) return
    const t = setTimeout(() => onView?.(view), 250)
    return () => clearTimeout(t)
  }, [view, onView])

  // A box with no room past the padding (not laid out yet, or squeezed to nothing) has nothing to fit things into.
  /**
   * The part of the board nothing's over, to fit things into. On a phone's board, right of the tools, under the top bar
   * and the zoom, over the prompt bar (as tall as it's drawn, its field a finger's size); else padded all round, with
   * room at the foot for the prompt bar.
   */
  const clear = useCallback((): Rect => {
    if (size.w >= NARROW) return { x: FIT_PAD, y: FIT_PAD, w: size.w - FIT_PAD * 2, h: size.h - FIT_PAD * 2 - FIT_FOOT }
    const foot = box.current?.querySelector<HTMLElement>('.sc-gen')?.offsetHeight ?? 0
    const [left, top, right, bottom] = [76, 112, 16, foot + 24]
    return { x: left, y: top, w: size.w - left - right, h: size.h - top - bottom }
  }, [size])
  const roomy = (() => { const c = clear(); return c.w > 40 && c.h > 40 })()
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
    if (!fresh.length) return
    const r = boundsOf(fresh.map((k) => a.byKey.get(k)!.rect))
    const [x, y] = [r.x * view.z + view.x, r.y * view.z + view.y]
    const inView = x > 60 && y > 50 && x + r.w * view.z < size.w - 20 && y + r.h * view.z < size.h - 150
    if (inView) return
    if (r.w * view.z > size.w - 160 || r.h * view.z > size.h - 260) fitTo(r)
    else setView((v) => ({ ...v, x: size.w / 2 - (r.x + r.w / 2) * v.z, y: (size.h - 120) / 2 - (r.y + r.h / 2) * v.z }))
  }, [a, size, roomy])

  const [tool, setTool] = useState<Tool>('select')
  const [ownSnap, setOwnSnap] = useState(true)
  const [ownGrid, setOwnGrid] = useState(true)
  const snap = props.snap ?? ownSnap
  const grid = props.grid ?? ownGrid
  const setSnap = (on: boolean) => { setOwnSnap(on); props.onSnap?.(on) }
  const setGrid = (on: boolean) => { setOwnGrid(on); props.onGrid?.(on) }
  const [space, setSpace] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [markSel, setMarkSel] = useState<string | undefined>()
  // The gesture under way, and the pointers down on the board: read as events come, before React draws again.
  const [gesture, setGestureState] = useState<Gesture | undefined>()
  const live = useRef<Gesture | undefined>(undefined)
  const setGesture = (next: Gesture | undefined) => { live.current = next; setGestureState(next) }
  const pointers = useRef(new Map<number, Point>())
  /** The last pointer's kind (a finger's double tap is the board's own), and the last tap of a finger on an item. */
  const lastPointer = useRef('mouse')
  const lastTap = useRef<{ key: string; at: number; x: number; y: number } | undefined>(undefined)
  const [pinDraft, setPinDraft] = useState<{ on: string; x: number; y: number } | undefined>()
  const [openPin, setOpenPin] = useState<string | undefined>()
  const [focus, setFocus] = useState<string | undefined>()
  const [toast, setToast] = useState<string | undefined>()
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

  /** The first two pointers down: the point between them in the board's box, and how far apart they are. */
  const pair = () => {
    const [p, q] = [...pointers.current.values()] as [Point, Point]
    const r = box.current!.getBoundingClientRect()
    return { mx: (p.x + q.x) / 2 - r.left, my: (p.y + q.y) / 2 - r.top, dist: Math.hypot(p.x - q.x, p.y - q.y) }
  }

  /** The gesture under way dropped, leaving nothing behind: no mark, no move, the selection as it was before it. */
  function abandon() {
    const g = live.current
    if (g?.kind === 'marquee') setSelected(g.base)
    if (g?.kind === 'move' && !g.moved) setSelected(g.before)
    setGesture(undefined)
  }

  /** The pointers left after one lifts during a pinch: two still pinch, one pans, none ends it. */
  function afterPinch() {
    const left = [...pointers.current]
    if (left.length >= 2) { setGesture({ kind: 'pinch', ...pair() }); return }
    const [id, p] = left[0] ?? []
    setGesture(p && id !== undefined ? { kind: 'pan', id, sx: p.x, sy: p.y, lx: p.x, ly: p.y, moved: true } : undefined)
  }

  /** Whether an event is the board's own: one from a menu it opened (portalled out of it) still comes to it through React. */
  const ours = (e: React.SyntheticEvent) => Boolean(box.current?.contains(e.target as Node))

  function down(e: React.PointerEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement
    if (!ours(e) || target.closest('[data-sc-stop]')) return
    e.preventDefault()
    box.current?.focus({ preventScroll: true })
    setOpenPin(undefined)
    // A right-click (a Mac's ⌃-click) is the item's menu's alone: no marquee, no move, no pan.
    if (e.button !== 0 && e.button !== 1) return
    if (MAC && e.button === 0 && e.ctrlKey && e.pointerType === 'mouse') return
    const touch = e.pointerType === 'touch'
    lastPointer.current = e.pointerType
    const el = e.currentTarget
    try { el.setPointerCapture(e.pointerId) } catch { /* a synthetic pointer, or one already gone: its events come to the board anyway */ }
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    // A second pointer: whatever the first began is dropped, and the two pinch and pan the view.
    if (pointers.current.size >= 2) { abandon(); setGesture({ kind: 'pinch', ...pair() }); return }
    const [wx, wy] = toWorld(e.clientX, e.clientY)
    const pan = (tap?: boolean): Gesture => ({ kind: 'pan', id: e.pointerId, sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY, moved: false, tap })
    if (e.button === 1 || panning) { setGesture(pan()); return }
    const handle = target.closest<HTMLElement>('[data-sc-resize]')?.dataset.scResize
    if (handle) {
      const item = a.byKey.get(handle)
      if (item) setGesture({ kind: 'resize', key: handle, sx: e.clientX, cx: e.clientX, start: item.rect, w: item.rect.w, guides: [] })
      return
    }
    if (tool === 'comment') {
      if (target.closest('[data-sc-item^="p:"]')) { setToast('Pins go on a frame or a note, or beside a frame.'); return }
      // On one of the agent's notes: a pin about it. Else on the frame under it or nearest.
      const noteKey = target.closest<HTMLElement>('[data-sc-item^="c:"]')?.dataset.scItem
      const f = noteKey ? a.byKey.get(noteKey) : frameAt(wx, wy)
      if (!f) { if (touch) setGesture(pan()); else setToast('Pins go on a frame or a note, or beside a frame.'); return }
      const [fx, fy] = frac(f.rect, wx, wy)
      // A finger's pin waits for it to lift: it may be the start of a pan, or of a pinch.
      if (touch) setGesture({ kind: 'pin', id: e.pointerId, sx: e.clientX, sy: e.clientY, on: f.id, x: fx, y: fy })
      else setPinDraft({ on: f.id, x: fx, y: fy })
      return
    }
    if (tool === 'ellipse') { setGesture({ kind: 'ellipse', x0: wx, y0: wy, x1: wx, y1: wy }); return }
    if (tool === 'pen') { setGesture({ kind: 'pen', points: [[wx, wy]] }); return }
    // Select.
    const markId = target.closest<HTMLElement>('[data-sc-mark]')?.dataset.scMark
    if (markId) { setMarkSel(markId); setSelected(new Set()); return }
    setMarkSel(undefined)
    const key = target.closest<HTMLElement>('[data-sc-item]')?.dataset.scItem
    if (!key) {
      // A finger on the empty board pans it (as on any phone's map); a mouse draws a marquee.
      if (touch) { setGesture(pan(true)); return }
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
    setGesture({ kind: 'move', sx: e.clientX, sy: e.clientY, cx: e.clientX, cy: e.clientY, dx: 0, dy: 0, guides: [], keys: [...next], moved: false, tap: key, slop: touch ? SLOP.touch : SLOP.mouse, touch, before: selected })
  }

  function move(e: React.PointerEvent<HTMLDivElement>) {
    const at = pointers.current.get(e.pointerId)
    if (!at) return
    at.x = e.clientX
    at.y = e.clientY
    const g = live.current
    if (!g) return
    if (g.kind === 'pinch') {
      const now = pair()
      setView((v) => pinchView(v, g, now))
      setGesture({ ...g, ...now })
      return
    }
    if (g.kind === 'pin') {
      if (Math.hypot(e.clientX - g.sx, e.clientY - g.sy) <= SLOP.touch) return
      setView((v) => ({ ...v, x: v.x + e.clientX - g.sx, y: v.y + e.clientY - g.sy }))
      setGesture({ kind: 'pan', id: g.id, sx: g.sx, sy: g.sy, lx: e.clientX, ly: e.clientY, moved: true })
      return
    }
    if (g.kind === 'pan') {
      if (e.pointerId !== g.id) return
      const dx = e.clientX - g.lx, dy = e.clientY - g.ly
      setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }))
      setGesture({ ...g, lx: e.clientX, ly: e.clientY, moved: g.moved || Math.hypot(e.clientX - g.sx, e.clientY - g.sy) > SLOP.touch })
      return
    }
    if (g.kind === 'move' || g.kind === 'resize') { setGesture(shaped(g, e.clientX, e.clientY, freeHeld(e))); return }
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

  /**
   * A move or a resize with the pointer at `cx`, `cy`: snapped, unless `free` (the command key held), to the grid and
   * lined up with what's near it in view.
   */
  function shaped<G extends Extract<Gesture, { kind: 'move' | 'resize' }>>(g: G, cx: number, cy: number, free: boolean): G {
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

  /** A pointer gone without being lifted (the browser took it, or its capture was lost): what it was doing is dropped. */
  function lost(e: React.PointerEvent<HTMLDivElement>) {
    if (!pointers.current.delete(e.pointerId)) return
    if (live.current?.kind === 'pinch') afterPinch()
    else if (!pointers.current.size) abandon()
  }

  function up(e: React.PointerEvent<HTMLDivElement>) {
    if (!pointers.current.delete(e.pointerId)) return
    const g = live.current
    if (g?.kind === 'pinch') { afterPinch(); return }
    if (pointers.current.size) return
    setGesture(undefined)
    if (!g) return
    if (g.kind === 'pan' && g.tap && !g.moved) { setSelected(new Set()); return }
    if (g.kind === 'pin') { setPinDraft({ on: g.on, x: g.x, y: g.y }); return }
    if (g.kind === 'move' && g.moved) {
      const want = new Map<string, Pos>()
      for (const key of g.keys) {
        const r = a.byKey.get(key)?.rect
        if (r) want.set(key, { x: Math.round(r.x + g.dx), y: Math.round(r.y + g.dy), w: Math.round(r.w) })
      }
      place(placeByHand(canvas, heights, want))
    }
    // A note pressed and let go where it was: read it.
    if (g.kind === 'move' && !g.moved && g.tap.startsWith('c:')) openNote(g.tap.slice(2))
    // A frame tapped twice by a finger: focused (a mouse's double click is the browser's dblclick).
    if (g.kind === 'move' && !g.moved && g.touch && g.tap.startsWith('f:')) {
      const was = lastTap.current
      const now = { key: g.tap, at: Date.now(), x: e.clientX, y: e.clientY }
      const twice = was && was.key === now.key && now.at - was.at <= DOUBLE_TAP.ms && Math.hypot(now.x - was.x, now.y - was.y) <= DOUBLE_TAP.px
      lastTap.current = twice ? undefined : now
      if (twice) setFocus(g.tap.slice(2))
    }
    if (g.kind === 'resize') {
      place(placeByHand(canvas, heights, new Map([[g.key, { x: Math.round(g.start.x), y: Math.round(g.start.y), w: Math.round(g.w) }]])))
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
  const references = useMemo(() => selectedFrames.filter((f) => f.frame.snapshot && !f.frame.capturing).map((f) => f.id), [selectedFrames])
  const frameById = useMemo(() => new Map(frames.map((f) => [f.id, f.frame])), [frames])
  const promptField = (id: string) => box.current?.querySelector<HTMLTextAreaElement>(`[data-sc-item="${keyOf.prompt(id)}"] textarea`)

  /** The command key pressed or let go mid-drag: what's dragged snaps again, or goes free, where the pointer is. */
  function freeKey(e: React.KeyboardEvent<HTMLDivElement>) {
    const g = live.current
    if (e.key !== FREE_KEY || (g?.kind !== 'move' && g?.kind !== 'resize')) return false
    setGesture(shaped(g, g.cx, g.kind === 'move' ? g.cy : 0, e.type === 'keydown'))
    return true
  }

  function key(e: React.KeyboardEvent<HTMLDivElement>) {
    if (!ours(e) || inField(e)) return
    if (freeKey(e)) return
    if (e.key === ' ') { setSpace(true); e.preventDefault(); return }
    const mod = e.metaKey || e.ctrlKey
    if (mod && e.key === 'a') { setSelected(new Set(a.items.map((i) => i.key))); e.preventDefault(); return }
    if (mod || e.altKey) return
    const tools: Record<string, Tool> = { v: 'select', h: 'hand', c: 'comment', o: 'ellipse', p: 'pen' }
    const t = tools[e.key.toLowerCase()]
    if (t && !e.shiftKey) { setTool(t); e.preventDefault(); return }
    if (e.key.toLowerCase() === 's' && !e.shiftKey) { setSnap(!snap); e.preventDefault(); return }
    if (e.key.toLowerCase() === 'g' && !e.shiftKey) { setGrid(!grid); e.preventDefault(); return }
    if (e.key === 'Escape' && reading) { setReading(undefined); return }
    if (e.key === 'Escape') { setTool('select'); setSelected(new Set()); setMarkSel(undefined); setPinDraft(undefined); return }
    if (e.key === '!' || (e.shiftKey && e.key === '1')) { fit(); e.preventDefault(); return }
    if (e.key === '@' || (e.shiftKey && e.key === '2')) {
      const rs = [...selected].map((k) => a.byKey.get(k)?.rect).filter((r): r is Rect => Boolean(r))
      if (rs.length) fitTo(boundsOf(rs), 2)
      e.preventDefault()
      return
    }
    if (e.key === '/' && (props.onPrompt || props.onAsk)) { document.querySelector<HTMLTextAreaElement>('.sc-prompt textarea')?.focus(); e.preventDefault(); return }
    if (e.key === 'Enter' && selectedFrames.length === 1) { setFocus(selectedFrames[0]!.id); e.preventDefault(); return }
    const note = selected.size === 1 ? [...selected][0]! : ''
    if (e.key === 'Enter' && note.startsWith('c:')) { openNote(note.slice(2)); e.preventDefault(); return }
    if (e.key === 'Enter' && note.startsWith('p:')) { promptField(note.slice(2))?.focus(); e.preventDefault(); return }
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
    const nudge: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
    const n = nudge[e.key]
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

  /**
   * What an item's right-click menu offers, in groups: its frame actions take `ids`, the frame itself, or the frames
   * selected when it's one of them. An item's there only when the host does it.
   */
  const menuOf = (item: Item, ids: string[]): Entry[][] => {
    const { onCopy, onCopyImage, onSaveImage, onRecapture, onOpenUrl, onSend, onRemove, onRunPrompt, onEditPrompt, onDuplicatePrompt } = props
    const when = (on: unknown, entry: Entry): Entry[] => on ? [entry] : []
    if (item.kind === 'prompt') {
      const p = item.prompt
      const refs = references.join()
      return [
        [
          ...when(onRunPrompt && (p.text || p.variants?.length) && !p.running && !props.imagesBlocked?.(p.model), { label: p.made ? 'Run again' : 'Run', run: () => void onRunPrompt!(p.id) }),
          ...when(onEditPrompt && refs && refs !== p.inputs.join(), { label: `Use ${plural(references.length, 'selected image')}`, run: () => onEditPrompt!(p.id, { inputs: references }) }),
          ...when(onDuplicatePrompt, { label: 'Duplicate', run: () => onDuplicatePrompt!(p.id) }),
        ],
        [
          ...when(onCopy && p.text, { label: 'Copy prompt', run: () => onCopy!(p.text, 'Copied the prompt') }),
          ...when(onCopy, { label: 'Copy reference', run: () => onCopy!(p.id, `Copied ${p.id}`) }),
        ],
        when(onRemove, { label: 'Delete prompt', hint: keyLabel('backspace'), run: () => { onRemove!([p.id]); setSelected(new Set()) } }),
      ].filter((g) => g.length)
    }
    if (item.kind === 'ask') return [when(onCopy, { label: 'Copy text', run: () => onCopy!(item.ask, 'Copied the brief') })].filter((g) => g.length)
    if (item.kind === 'card') {
      return [[
        { label: 'Read full note', run: () => openNote(item.id) },
        ...when(onCopy, { label: 'Copy markdown', run: () => onCopy!(item.card.text, 'Copied the note') }),
      ]]
    }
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
      when(onRemove, { label: 'Remove', hint: keyLabel('backspace'), run: () => { onRemove!(ids); setSelected(new Set()) } }),
    ].filter((g) => g.length)
  }
  // The item right-clicked (or long-pressed), and the frames its frame actions take.
  const [menuAt, setMenuAt] = useState<{ key: string; ids: string[] } | undefined>()
  const menuItem = menuAt && a.byKey.get(menuAt.key)
  const menu = menuItem ? menuOf(menuItem, menuAt.ids) : []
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
    if (!key || !item || !menuOf(item, ids).length) { details.cancel(); return }
    // A finger's long press began a move: it's the menu's now.
    setGesture(undefined)
    setMarkSel(undefined)
    if (!kept) setSelected(new Set([key]))
    setMenuAt({ key, ids })
  }

  const shaping = gesture?.kind === 'move' || gesture?.kind === 'resize' ? gesture : undefined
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
  const rectOfFrame = (id: string) => liveRects.get(keyOf.frame(id))
  /** What a mark is on: a frame, or one of the agent's notes. */
  const rectOfTarget = (id: string) => liveRects.get(keyOf.frame(id)) ?? liveRects.get(keyOf.card(id))
  const dragging = gesture?.kind === 'move' && gesture.moved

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

  const inkDraft = gesture?.kind === 'ellipse' || gesture?.kind === 'pen' ? gesture : undefined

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

  // How big each picture is drawn, for the host to read it about that big: as the view moves, every so often.
  const onSizes = props.onSizes
  const told = useRef(0)
  const resizing = gesture?.kind === 'resize' ? gesture : undefined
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

  return (
    <div ref={box} tabIndex={0}
      className={`sc is-${panning ? 'hand' : tool}${gesture?.kind === 'pan' || gesture?.kind === 'pinch' ? ' is-panning' : ''}${dragging ? ' is-dragging' : ''}${readingAs ? ` is-reading-${readingAs}` : ''}`}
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
        {(() => {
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
          return labels
        })()}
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
        {selected.size > 1 && !dragging && (() => {
          const b = boundsOf([...selected].map((k) => liveRects.get(k)).filter((r): r is Rect => Boolean(r)))
          const [x, y] = toScreen(b.x, b.y)
          return <div className="sc-group" style={{ transform: `translate3d(${x - 6}px, ${y - 6}px, 0)`, width: b.w * view.z + 12, height: b.h * view.z + 12 }} />
        })()}
        {(gesture?.kind === 'move' && gesture.moved || gesture?.kind === 'resize') && gesture.guides.map((g, i) => {
          const [x, y] = toScreen(g.axis === 'x' ? g.at : g.from, g.axis === 'x' ? g.from : g.at)
          const long = (g.to - g.from) * view.z
          return <div key={i} className={`sc-guide is-${g.axis}`} style={g.axis === 'x' ? { transform: `translate3d(${x}px, ${y}px, 0)`, height: long } : { transform: `translate3d(${x}px, ${y}px, 0)`, width: long }} />
        })}
        {gesture?.kind === 'marquee' && (() => {
          const r = norm(gesture)
          const [x, y] = toScreen(r.x, r.y)
          return <div className="sc-marquee" style={{ transform: `translate3d(${x}px, ${y}px, 0)`, width: r.w * view.z, height: r.h * view.z }} />
        })()}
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

      <div className="sc__tools" role="toolbar" aria-label="Tools" data-sc-stop>
        {TOOLS.map((t) => (
          <button key={t.id} type="button" className={tool === t.id ? 'is-on' : ''} aria-pressed={tool === t.id}
            title={`${t.label} (${t.key})`} aria-label={t.label} aria-keyshortcuts={t.key} onClick={() => setTool(t.id)}>{t.icon}<kbd className="sc__key" aria-hidden>{t.key}</kbd></button>
        ))}
      </div>

      <div className="sc__zoom" data-sc-stop>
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
        <Focus frames={frames.map((f) => f.frame)} at={focusFrame.frame} srcOf={srcOf} onGo={setFocus} onClose={() => { setFocus(undefined); box.current?.focus() }}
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
      {draft?.kind === 'ellipse' && (() => { const r = norm(draft); return <ellipse className="is-draft" cx={r.x + r.w / 2} cy={r.y + r.h / 2} rx={r.w / 2} ry={r.h / 2} /> })()}
      {draft?.kind === 'pen' && <path className="is-draft" d={smooth(draft.points)} />}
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

/** What a note's Markdown holds that the board may cut: a table, and its questions (list items after "Questions"). */
export function noteFacts(text: string): { table: boolean; questions: number } {
  const table = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/m.test(text)
  const after = /^\s*(?:#+\s*|\*\*)?Questions\b.*$/im.exec(text)
  let questions = 0
  if (after) {
    for (const line of text.slice(after.index + after[0].length).split('\n')) {
      if (/^\s*([-*+]|\d+[.)])\s+\S/.test(line)) questions++
      else if (line.trim() && !/^\s{2,}\S/.test(line)) { if (questions) break }
    }
  }
  return { table, questions }
}

/**
 * The agent's card on the board: a note no taller than NOTE_H, its Markdown cut there and faded, with what it holds
 * past the cut (a table, its questions) and "Read all". Pressed, it opens in the drawer; it's not selected as text here.
 */
const NoteView = memo(function NoteView({ item, rect, measure, open, markdown }: {
  item: Extract<Item, { kind: 'card' }>; rect: Rect; measure: (key: string) => (el: HTMLElement | null) => void; open: boolean; markdown: BoardProps['markdown']
}) {
  const inner = useRef<HTMLDivElement>(null)
  const [cut, setCut] = useState(false)
  useLayoutEffect(() => {
    const el = inner.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const read = () => setCut(el.scrollHeight > el.clientHeight + 1)
    read()
    const o = new ResizeObserver(read)
    o.observe(el)
    if (el.firstElementChild) o.observe(el.firstElementChild)
    return () => o.disconnect()
  }, [])
  const markdownRef = useRef(markdown)
  markdownRef.current = markdown
  const body = useMemo(() => markdownRef.current(item.card.text, 'note'), [item.card.text])
  const facts = useMemo(() => noteFacts(item.card.text), [item.card.text])
  const ref = useMemo(() => measure(item.key), [measure, item.key])
  return (
    <article className={`sc-note${cut ? ' is-cut' : ''}${open ? ' is-open' : ''}`} style={{ left: rect.x, top: rect.y, width: rect.w / BOARD_SCALE, ...boardScaled, maxHeight: NOTE_H }} ref={ref} data-sc-item={item.key}>
      <div className="sc-note__body" ref={inner}>
        <div>
          <div className="sc-note__who">✦ {item.round.n ? 'Agent' : 'My read'}</div>
          {body}
        </div>
      </div>
      {cut && (
        <div className="sc-note__foot">
          {facts.table && <span className="sc-note__fact">▦ table</span>}
          {facts.questions > 0 && <span className="sc-note__fact">{facts.questions} question{facts.questions === 1 ? '' : 's'}</span>}
          <span className="sc-note__more">Read all →</span>
        </div>
      )}
    </article>
  )
})

/** A note read in full: selectable, at the screen's size whatever the zoom; its round's frames to go to; ‹ › to the others. */
function NoteReader({ as, card, round, at, of, body, srcOf, marks, number, onComment, onGo, onFrame, onClose }: {
  as: 'drawer' | 'sheet'; card: Card; round: Round; at: number; of: number; body: ReactNode; srcOf(f: Frame): string | undefined
  /** The user's marks on this note, and the pending ones' numbers. */
  marks: Mark[]; number: Map<string, number>
  /** Say something about words picked in it: they, the words said, and how far down the note they are (0–1). */
  onComment(quote: string, text: string, y: number): void
  onGo(d: number): void; onFrame(id: string): void; onClose(): void
}) {
  const ref = useRef<HTMLElement>(null)
  const text = useRef<HTMLDivElement>(null)
  // Words picked in the note: a Comment button by them, then a field for what to say.
  const [pick, setPick] = useState<{ quote: string; top: number; left: number; y: number; writing: boolean } | undefined>()
  useEffect(() => { ref.current?.focus({ preventScroll: true }); setPick(undefined) }, [card.id])
  const picked = () => {
    const sel = window.getSelection()
    const words = sel?.toString().trim() ?? ''
    const el = text.current
    if (!sel || !words || !el || !sel.rangeCount || !el.contains(sel.anchorNode)) { setPick((p) => p?.writing ? p : undefined); return }
    const r = sel.getRangeAt(0).getBoundingClientRect()
    const body = el.parentElement!.getBoundingClientRect()
    const box = el.getBoundingClientRect()
    setPick({ quote: words.length > 300 ? `${words.slice(0, 299)}…` : words, top: r.bottom - body.top + el.parentElement!.scrollTop + 6, left: Math.max(0, r.left - body.left), y: (r.top - box.top) / Math.max(box.height, 1), writing: false })
  }
  // A finger picks words with the system's handles, with no mouseup at the end: the pick is read once it settles.
  const pickedNow = useRef(picked)
  pickedNow.current = picked
  useEffect(() => {
    let settle: ReturnType<typeof setTimeout> | undefined
    const changed = () => {
      if (!underFinger()) return
      clearTimeout(settle)
      settle = setTimeout(() => pickedNow.current(), 300)
    }
    document.addEventListener('selectionchange', changed)
    return () => { document.removeEventListener('selectionchange', changed); clearTimeout(settle) }
  }, [])
  return (
    <aside className={`sc-reader is-${as}`} ref={ref} tabIndex={-1} aria-label={`${round.n ? `Round ${round.n}` : 'Brief'}: the agent's note`}
      data-sc-stop data-sc-scroll onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).closest('textarea, input')) return
        e.stopPropagation()
        if (e.key === 'Escape') onClose()
        if (e.key === 'ArrowLeft' && of > 1) onGo(-1)
        if (e.key === 'ArrowRight' && of > 1) onGo(1)
      }}>
      <div className="sc-reader__bar">
        {as === 'sheet' && <button type="button" className="sc-btn is-quiet" onClick={onClose}>← Board</button>}
        <b>{round.n ? `Round ${round.n}` : 'Brief'}</b><span>{round.kind}</span>
        <span className="sc-spacer" />
        {of > 1 && <>
          <button type="button" className="sc-x" aria-label="Previous note" onClick={() => onGo(-1)}>‹</button>
          <span className="sc-reader__n">{at + 1} of {of}</span>
          <button type="button" className="sc-x" aria-label="Next note" onClick={() => onGo(1)}>›</button>
        </>}
        {as === 'drawer' && <button type="button" className="sc-x" aria-label="Close" onClick={onClose}>×</button>}
      </div>
      <div className="sc-reader__body">
        {round.frames.length > 0 && (
          <div className="sc-reader__frames">
            {round.frames.map((f) => (
              <button key={f.id} type="button" className="sc-chip" title={frameTitle(f)} onClick={() => onFrame(f.id)}>
                {srcOf(f) ? <img src={srcOf(f)} alt="" /> : null}<span>{f.id}</span>
              </button>
            ))}
            {round.from?.length ? <span className="sc-reader__from">from {round.from.join(', ')}</span> : null}
          </div>
        )}
        <div className="sc-reader__text superego-selectable" ref={text} onMouseUp={picked} onKeyUp={picked}>{body}</div>
        {pick && !pick.writing && (
          <button type="button" className="sc-btn sc-reader__comment" style={{ top: pick.top, left: pick.left }}
            onMouseDown={(e) => e.preventDefault()}
            // A finger's tap would clear the words picked before its click: it writes as it lands.
            onPointerDown={(e) => { if (e.pointerType === 'touch') { e.preventDefault(); setPick({ ...pick, writing: true }) } }}
            onClick={() => setPick({ ...pick, writing: true })}>Comment</button>
        )}
        {pick?.writing && (
          <div className="sc-reader__write" style={{ top: pick.top }}>
            <PinField initial="" placeholder={`About “${pick.quote.length > 60 ? `${pick.quote.slice(0, 59)}…` : pick.quote}”…`} onDone={(said) => {
              setPick(undefined)
              if (said?.trim()) onComment(pick.quote, said.trim(), pick.y)
            }} />
          </div>
        )}
        {marks.length > 0 && (
          <div className="sc-reader__marks">
            <div className="sc-reader__marks-head">Your notes on this</div>
            {marks.map((m) => (
              <div key={m.id} className={`sc-reader__mark is-${m.status}`}>
                <span className="sc-pin__dot">{number.get(m.id) ?? (m.status === 'resolved' ? '✓' : '•')}</span>
                <div className="superego-selectable">
                  {m.quote && <q>{m.quote}</q>}
                  {m.text && <p>{m.text}</p>}
                  {m.note && <p className="sc-reader__reply"><b>Agent</b> {m.note}</p>}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </aside>
  )
}

/**
 * A prompt on the board, as a card: its words (edited in place, kept as the field's left), its references (each to take
 * out, or all swapped for the images selected), how many images and of what shape and quality, and Run, which makes more
 * after what it made before. Its controls are its own; the rest of it moves and selects it as any item. Making images,
 * it says so; a run that couldn't start, or made nothing, says why.
 */
const PromptView = memo(function PromptView({ item, rect, measure, frameById, srcOf, references, Choice = PillChoice, ModelChoice = PlainModelChoice, blocked, models, defaultModel, onEditPrompt, onRunPrompt, onDuplicatePrompt, onRemovePrompt, onCopyPrompt }: {
  item: Extract<Item, { kind: 'prompt' }>; rect: Rect; measure: (key: string) => (el: HTMLElement | null) => void
  frameById: Map<string, Frame>; srcOf(f: Frame): string | undefined
  /** The selected images, to make it from instead. */
  references: string[]; Choice?: ChoiceComponent; ModelChoice?: ModelChoiceComponent; blocked?: ReactNode
  /** The models it picks from; unknown yet, none's picked. */
  models?: ImageModelEntry[]
  /** The model it runs with when it doesn't say (none: none set up). */
  defaultModel?: string
  onEditPrompt?: BoardProps['onEditPrompt']; onRunPrompt?: BoardProps['onRunPrompt']
  onDuplicatePrompt?: BoardProps['onDuplicatePrompt']; onRemovePrompt?: (id: string) => void; onCopyPrompt?: (text: string) => void
}) {
  const p = item.prompt
  const onEdit = onEditPrompt ? (change: PromptChange) => onEditPrompt(item.id, change) : undefined
  const onRun = onRunPrompt ? (change?: PromptChange) => onRunPrompt(item.id, change) : undefined
  const onDuplicate = onDuplicatePrompt ? () => onDuplicatePrompt(item.id) : undefined
  const onRemove = onRemovePrompt ? () => onRemovePrompt(item.id) : undefined
  const onCopy = onCopyPrompt ? () => onCopyPrompt(p.text) : undefined
  const ref = useMemo(() => measure(item.key), [measure, item.key])
  const [draft, setDraft] = useState(p.text)
  // While it's typed in, the field is the user's: words that come from elsewhere wait till it's left.
  const typing = useRef(false)
  useEffect(() => { if (!typing.current) setDraft(p.text) }, [p.text])
  const [starting, setStarting] = useState(false)
  const said = draft.trim()
  const changed = said !== p.text
  const runnable = Boolean(said || (p.variants?.length && !changed))
  const busy = Boolean(p.running) || starting
  const commit = () => { typing.current = false; if (changed && onEdit) onEdit({ text: said }) }
  const count = p.variants?.length ?? p.n
  const model = p.model ?? defaultModel
  const info = model ? modelInfo(models, model) : undefined
  const size = Math.max(0, SHAPES.findIndex((s) => s.size.width === p.size.width && s.size.height === p.size.height))
  const fit = fitTo(info, { size, quality: p.quality, references: p.inputs.length })
  // Why it can't run: its provider's (no key), else its references' (more than its model takes, or none it needs).
  const stop = blocked ?? fit.references
  const pickModel = (id: string) => {
    const next = fit.picking(modelInfo(models, id))
    onEdit?.({ model: id, ...(next.size !== size ? { size: SHAPES[next.size]!.size } : {}), ...(next.quality !== p.quality ? { quality: next.quality } : {}) })
  }
  const run = () => {
    if (!onRun || !runnable || busy || stop) return
    typing.current = false
    setStarting(true)
    void Promise.resolve(onRun(changed ? { text: said } : undefined)).finally(() => setStarting(false))
  }
  const swap = onEdit && references.length > 0 && references.join() !== p.inputs.join()
  return (
    <section className={`sc-pnode${busy ? ' is-busy' : ''}`} style={{ left: rect.x, top: rect.y, width: rect.w / BOARD_SCALE, ...boardScaled }} ref={ref} data-sc-item={item.key} aria-label={`Prompt ${p.id}`}
      onKeyDown={(e) => { if (e.target !== e.currentTarget) e.stopPropagation() }}>
      <header className="sc-pnode__head">
        <span className="sc-pnode__kind">✦ Prompt</span>
        <span className="sc-pnode__id">{p.id}</span>
        {busy && <span className="sc-pnode__state" role="status">Generating…</span>}
      </header>
      <textarea className="sc-pnode__text" data-sc-stop data-sc-scroll value={draft} rows={2} readOnly={!onEdit} aria-label={`What ${p.id} makes`}
        placeholder={p.variants?.length ? `Its ${p.variants.length} variants' own prompts (its brief wasn't kept)` : 'Describe what to make…'}
        onChange={(e) => { typing.current = true; setDraft(e.target.value) }} onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); run() }
          if (e.key === 'Escape') e.currentTarget.blur()
        }} />
      <div className="sc-pnode__refs">
        {p.inputs.map((id) => {
          const f = frameById.get(id)
          const src = f && srcOf(f)
          return (
            <span key={id} className="sc-chip" title={f ? frameTitle(f) : id}>
              {src ? <img src={src} alt="" /> : null}<span>{id}</span>
              {onEdit && <button type="button" data-sc-stop aria-label={`Remove reference ${id}`} onClick={() => onEdit({ inputs: p.inputs.filter((x) => x !== id) })}>×</button>}
            </span>
          )
        })}
        {swap && (
          <button type="button" className="sc-btn is-quiet sc-pnode__use" data-sc-stop onClick={() => onEdit!({ inputs: references })}>
            {p.inputs.length ? 'Use' : 'Make from'} {plural(references.length, 'selected image')}
          </button>
        )}
        {!p.inputs.length && !swap && <span className="sc-pnode__hint">No references: select images to make it from them</span>}
      </div>
      <div className="sc-pnode__row" data-sc-stop>
        {onEdit ? <>
          <Choice label="How many" value={count} onChange={(v) => onEdit({ n: Number(v) })}
            options={[...new Set([1, 2, 3, 4, count])].map((k) => ({ value: k, label: `${k} image${k > 1 ? 's' : ''}`, short: p.variants?.length && k === count ? `${k} variants` : `×${k}` }))} />
          {count > 1 && (
            <Choice label="Several images" value={p.variants?.length ? 'variants' : p.mode ?? 'variants'} onChange={(v) => onEdit({ mode: v as RunMode })}
              options={RUN_MODE_OPTIONS} />
          )}
          {fit.shapes.length
            ? <Choice label="Shape" value={size} onChange={(v) => onEdit({ size: SHAPES[Number(v)]!.size })} options={fit.shapes} />
            : <OwnShape label={info!.label} />}
          {models && model && <ModelChoice label="Model" value={model} models={models} onChange={pickModel} Choice={Choice} />}
          {fit.qualities.length
            ? <Choice label="Quality" value={p.quality} onChange={(v) => onEdit({ quality: v as Quality })} options={fit.qualities} />
            : <NoQuality label={info!.label} />}
        </> : <span className="sc-pnode__hint">{count} × {SHAPES[size]!.label.toLowerCase()}{fit.qualities.length ? `, ${p.quality}` : ''}{info ? `, ${info.label}` : ''}</span>}
      </div>
      {p.error && !busy && <p className="sc-pnode__error superego-selectable" role="alert">{p.error}</p>}
      {/* Why it can't run here, unless its last run said so already. */}
      {stop && !p.error && <p className="sc-pnode__hint">{stop}</p>}
      <div className="sc-pnode__foot" data-sc-stop>
        {onRun && (
          <button type="button" className="sc-btn is-primary" disabled={!runnable || busy || Boolean(stop)} onClick={run}
            title={`${p.made ? 'Make more after its images' : 'Make its images'} (${keyLabel('mod+enter')})`}>
            {p.made ? 'Run again' : 'Run'}
          </button>
        )}
        <span className="sc-spacer" />
        {onDuplicate && <button type="button" className="sc-btn is-quiet" onClick={onDuplicate}>Duplicate</button>}
        {(onCopy || onRemove) && (
          <Menu.Root>
            <Menu.Trigger className="sc-btn is-quiet sc-pnode__more" aria-label={`More for ${p.id}`}>⋯</Menu.Trigger>
            <Menu.Popup>
              {onCopy && <Menu.Item disabled={!p.text} onClick={onCopy}>Copy prompt</Menu.Item>}
              {onRemove && <Menu.Item onClick={onRemove}>Delete prompt</Menu.Item>}
            </Menu.Popup>
          </Menu.Root>
        )}
      </div>
    </section>
  )
})

const FrameView = memo(function FrameView({ item, rect, src, problem }: { item: Extract<Item, { kind: 'frame' }>; rect: Rect; src?: string; problem?: string }) {
  const f = item.frame
  const making = f.added ? 'Adding…' : f.kind === 'image' ? 'Generating…' : 'Capturing…'
  // A picture being read (it's read as it nears the view) is a blank page meanwhile.
  const none = f.capturing ? making
    : f.error ? <>Couldn't {f.added ? 'add' : f.kind === 'image' ? 'make' : 'capture'} it: {f.error}</>
    : problem ? <>Couldn't load its picture: {problem}</>
    : f.snapshot ? null
    : 'No picture yet'
  return (
    <figure className={`sc-frame${f.pick ? ` is-${f.pick}` : ''}${f.capturing ? ' is-making' : ''}`} style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }} data-sc-item={item.key}>
      {src && !f.capturing ? <img src={src} alt={frameTitle(f)} draggable={false} decoding="sync" />
        : <div className={`sc-frame__none${f.error || problem ? ' is-error superego-selectable' : ''}`} role={f.error || problem ? 'alert' : undefined}>{none}</div>}
    </figure>
  )
})

function InkMark({ shape, r, className, id }: { shape: Shape; r: Rect; className: string; id: string }) {
  if (shape.kind === 'ellipse') {
    const x = r.x + shape.x * r.w, y = r.y + shape.y * r.h, w = shape.w * r.w, h = shape.h * r.h
    return <ellipse className={className} data-sc-mark={id} cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} />
  }
  if (shape.kind === 'pen') {
    return <path className={className} data-sc-mark={id} d={smooth(shape.points.map(([px, py]) => [r.x + px * r.w, r.y + py * r.h]))} />
  }
  return null
}

const Pin = memo(function Pin({ mark, x, y, room, n, open, selected, onOpen, onClose, onSave, onDelete }: {
  mark: Mark; x: number; y: number; room: number; n?: number; open: boolean; selected: boolean
  onOpen(): void; onClose(): void; onSave(text: string): void; onDelete(): void
}) {
  const editable = mark.status === 'pending'
  return (
    <div className={`sc-pin is-${mark.status}${selected ? ' is-selected' : ''}`} style={{ transform: `translate3d(${x}px, ${y}px, 0)` }} data-sc-stop>
      <button type="button" className="sc-pin__dot" onClick={() => open ? onClose() : onOpen()} title={mark.text}>
        {n ?? (mark.status === 'resolved' ? '✓' : '•')}
      </button>
      {open && (
        <div className="sc-thread" style={besidePin(x, room, 32, 260)} onPointerDown={(e) => e.stopPropagation()}>
          <div className="sc-thread__head">
            <span>{mark.status === 'pending' ? `Note ${n}, not sent yet` : mark.status === 'sent' ? 'Sent to the agent' : 'Resolved'}</span>
            <button type="button" className="sc-x" aria-label="Close" onClick={onClose}>×</button>
          </div>
          {mark.quote && <q className="sc-thread__quote superego-selectable">{mark.quote}</q>}
          {editable ? <PinField initial={mark.text ?? ''} placeholder={mark.shape.kind === 'note' ? 'Say what should change…' : 'What about this?'} onDone={(t) => { if (t !== undefined && t !== (mark.text ?? '')) onSave(t); onClose() }} />
            : <p className="sc-thread__text superego-selectable">{mark.text}</p>}
          {mark.note && <p className="sc-thread__reply superego-selectable"><b>Agent</b> {mark.note}</p>}
          {editable && <div className="sc-thread__foot"><button type="button" className="sc-btn is-quiet" onPointerDown={(e) => e.preventDefault()} onClick={onDelete}>Delete</button></div>}
        </div>
      )}
    </div>
  )
})

function PinField({ initial, placeholder, style, onDone }: { initial: string; placeholder?: string; style?: React.CSSProperties; onDone(text: string | undefined): void }) {
  const done = useRef(false)
  const finish = (v: string | undefined) => { if (done.current) return; done.current = true; onDone(v) }
  return (
    <textarea className="sc-field" autoFocus defaultValue={initial} placeholder={placeholder} rows={3} style={style}
      onBlur={(e) => finish(e.currentTarget.value)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') finish(undefined)
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finish(e.currentTarget.value) }
      }} />
  )
}

const MODES: Record<GenerateMode, { label: string; about: string }> = {
  pages: { label: 'Pages', about: 'the agent makes a round of pages' },
  images: { label: 'Images', about: 'made by the image model' },
}

/**
 * "Generate more…": a prompt and the selected frames, as pages the agent makes (a message to the thread) or images the
 * image model makes; which is a switch in its head. Images say why they can't be made, when they can't.
 */
const PromptBar = memo(function PromptBar({ inputs, srcOf, onDrop, onPages, onImages, modes, mode: asked, guess, onMode, imagesBlocked, models, defaultModel, Choice = PillChoice, ModelChoice = PlainModelChoice, Send = PlainSend }: {
  inputs: Frame[]; srcOf(f: Frame): string | undefined; onDrop(id: string): void
  onPages(prompt: string, n: number): void; onImages(prompt: string, options: PromptOptions): void
  /** What it makes: as the user last switched it (`mode`), else as the canvas suggests (`guess`). */
  modes: GenerateMode[]; mode?: GenerateMode; guess?: GenerateMode; onMode?(mode: GenerateMode): void; imagesBlocked?(model: string | undefined): ReactNode
  /** The models to pick from (unknown yet: none's picked), and the one images are made with until another's picked: Settings'. */
  models?: ImageModelEntry[]
  defaultModel?: string
  Choice?: ChoiceComponent; ModelChoice?: ModelChoiceComponent; Send?: SendComponent
}) {
  const [own, setOwn] = useState<GenerateMode | undefined>()
  const want = own ?? asked ?? guess ?? modes[0]!
  const mode = modes.includes(want) ? want : modes[0]!
  const pick = (m: GenerateMode) => { setOwn(m); onMode?.(m) }
  const [text, setText] = useState('')
  const [variants, setVariants] = useState(3)
  const [n, setN] = useState(1)
  const [size, setSize] = useState(0)
  const [quality, setQuality] = useState<Quality>('low')
  const [runMode, setRunMode] = useState<RunMode>('variants')
  // Picked here, the model's the user's; until then, the default (which follows Settings).
  const [picked, setPicked] = useState<string | undefined>()
  const model = picked ?? defaultModel
  const info = model ? modelInfo(models, model) : undefined
  const usable = inputs.filter((f) => !f.capturing)
  const fit = fitTo(info, { size, quality, references: usable.length })
  const pickModel = (id: string) => {
    const next = fit.picking(modelInfo(models, id))
    setPicked(id)
    setSize(next.size)
    setQuality(next.quality)
  }
  const blocked = mode === 'images' ? imagesBlocked?.(picked) ?? fit.references : undefined
  const submit = () => {
    if (!text.trim() || blocked) return
    if (mode === 'pages') onPages(text.trim(), variants)
    else onImages(text.trim(), { n, size: SHAPES[size]!.size, quality, ...(picked ? { model: picked } : {}), ...(n > 1 ? { mode: runMode } : {}) })
    setText('')
  }
  const them = usable.length === 1 ? 'it' : `these ${usable.length}`
  const placeholder = mode === 'pages'
    ? usable.length ? `What should the next round try, from ${them}?` : 'What should the next round try?'
    : usable.length ? `Describe a change to ${them}…` : 'Describe a new image…'
  return (
    <div className="sc-gen" data-sc-stop onPointerDown={(e) => e.stopPropagation()}>
      <div className="sc-gen__head">
        <b>Generate more…</b><span className="sc-gen__about">{MODES[mode].about}</span>
        {modes.length > 1 && (
          <span className="sc-seg sc-gen__modes" role="radiogroup" aria-label="What to make">
            {modes.map((m) => (
              <button key={m} type="button" role="radio" aria-checked={m === mode} className={m === mode ? 'is-on' : ''} onClick={() => pick(m)}>{MODES[m].label}</button>
            ))}
          </span>
        )}
      </div>
      <div className="sc-prompt">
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
        <textarea rows={1} value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit() }
            if (e.key === 'Escape') (e.currentTarget as HTMLTextAreaElement).blur()
          }} />
        <div className="sc-prompt__row">
          {mode === 'pages' ? (
            <Choice label="How many" value={variants} onChange={(v) => setVariants(Number(v))}
              options={[1, 2, 3, 4, 5].map((k) => ({ value: k, label: `${k} variant${k > 1 ? 's' : ''}`, short: `×${k} variant${k > 1 ? 's' : ''}` }))} />
          ) : <>
            <Choice label="How many" value={n} onChange={(v) => setN(Number(v))}
              options={[1, 2, 3, 4].map((k) => ({ value: k, label: `${k} image${k > 1 ? 's' : ''}`, short: `×${k}` }))} />
            {n > 1 && <Choice label="Several images" value={runMode} onChange={(v) => setRunMode(v as RunMode)} options={RUN_MODE_OPTIONS} />}
            {fit.shapes.length
              ? <Choice label="Shape" value={size} onChange={(v) => setSize(Number(v))} options={fit.shapes} />
              : <OwnShape label={info!.label} />}
            {models && model && <ModelChoice label="Model" value={model} models={models} onChange={pickModel} Choice={Choice} />}
            {fit.qualities.length
              ? <Choice label="Quality" value={quality} onChange={(v) => setQuality(v as Quality)} options={fit.qualities} />
              : <NoQuality label={info!.label} />}
          </>}
          <span className="sc-prompt__hint">{usable.length ? 'From the selection' : 'Select frames to use them'}</span>
          <Send label="Generate" disabled={!text.trim() || Boolean(blocked)} onClick={submit} />
        </div>
      </div>
      {blocked && <div className="sc-gen__note" role="note">{blocked}</div>}
    </div>
  )
})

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
          : <span className="superego-selectable">{at.added ? `${at.label}, added` : at.url}</span>}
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

export const helpText = `V select · H hand (or hold space) · C pin a note · O circle · P pen · S snap (hold ${FREE_LABEL} to drag freely) · G show grid · drag the background to select · ${keyLabel('shift+1')} fit · ${keyLabel('shift+2')} zoom to selection · ${keyLabel('enter')} or double-click to focus · / prompt · ${keyLabel('backspace')} removes · drop or paste images to add them`

const SNAP_ICON = svg(<path d="M4 2.5v5a4 4 0 008 0v-5M4 5h2.5M9.5 5H12M6.5 2.5v5a1.5 1.5 0 003 0v-5" />)
const GRID_ICON = svg(<>{[4, 8, 12].flatMap((x) => [4, 8, 12].map((y) => <circle key={`${x}.${y}`} cx={x} cy={y} r=".9" fill="currentColor" stroke="none" />))}</>)

export type { Arranged }
