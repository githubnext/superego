// The frames' pictures in the pane, each read about as big as it's drawn (sizes.ts) and only near the view. Told how big
// each is drawn (the board says, as the view moves), a picture is read at that size unless one held serves: at least as
// big as wanted (or the whole of it) and not more than twice it. A sharper one is read as it's zoomed in on and a smaller
// one as it's zoomed out from, the one shown kept until the next is decoded, so nothing goes blank or blurs on the way;
// then the others are let go of, keeping one small thumbnail (<= KEEP_AWAY) alongside a larger copy so panning away from
// the view frees the large copy while never blanking the frame. A few are read at once, the latest wanted first; one no
// longer wanted by its turn isn't read. One whose reading or decoding doesn't come in time fails, saying which, so it
// can't hold its place in the few for good and stop the rest.
import { WHOLE } from './sizes.ts'

/** A picture as read: its bytes, how many pixels along its longest edge, and whether it's the whole of it. */
export type Loaded = { blob: Blob; edge?: number; whole: boolean }

export type PicturesOptions = {
  /** Read a frame's picture at `size` (sizes.ts; WHOLE for the whole of it). */
  load(frame: string, size: number): Promise<Loaded>
  /** Once `url` is decoded, ready to draw without a gap: its size, where it's known. */
  decode(url: string): Promise<{ width: number; height: number } | undefined>
  /** What's shown changed. */
  changed(): void
  /** How many are read at once. */
  atOnce?: number
  /** How long reading a picture, and then decoding it, may each take (ms) before it fails. */
  timeout?: number
  url?: { create(blob: Blob): string; revoke(url: string): void }
}

/** Kept, away from the view: one no bigger than this, to show as it comes back. */
export const KEEP_AWAY = 512
/** How long a picture let go of stays readable, for an image still drawing it to move to the next. */
const REVOKE_AFTER = 1000
/** How long a picture's reading, or its decoding, may take before it fails (ms). */
export const READ_TIMEOUT = 15_000

type Held = { size: number; edge: number; url: string }
type Picture = {
  frame: string
  /** The size wanted now (sizes.ts), 0 away from the view. */
  want: number
  held: Held[]
  shown?: Held
  /** Sizes being read, or waiting to be. */
  asked: Set<number>
  /** Its longest edge, once it's been read whole. */
  edge?: number
  failed?: string
}

export class Pictures {
  #pictures = new Map<string, Picture>()
  #queue: { name: string; size: number }[] = []
  #running = 0
  #closed = false
  #gen = 0
  #options: PicturesOptions
  #url: NonNullable<PicturesOptions['url']>

  constructor(options: PicturesOptions) {
    this.#options = options
    this.#url = options.url ?? { create: (blob) => URL.createObjectURL(blob), revoke: (url) => URL.revokeObjectURL(url) }
  }

  /** The picture to draw for `name` (a frame's snapshot), once there's one. */
  src(name: string): string | undefined { return this.#pictures.get(name)?.shown?.url }

  /** Why `name` couldn't be read, when it couldn't. */
  failed(name: string): string | undefined { return this.#pictures.get(name)?.failed }

  /**
   * The pictures there are (by snapshot name), each with its frame and the size wanted now (sizes.ts; 0 when it's away
   * from the view). Those not named are let go of.
   */
  want(wanted: Map<string, { frame: string; size: number }>) {
    if (this.#closed) return
    let changed = false
    for (const [name, picture] of this.#pictures) {
      if (wanted.has(name)) continue
      for (const held of picture.held) this.#letGo(held)
      this.#pictures.delete(name)
      changed = true
    }
    for (const [name, { frame, size }] of wanted) {
      let picture = this.#pictures.get(name)
      if (!picture) this.#pictures.set(name, picture = { frame, want: size, held: [], asked: new Set() })
      picture.frame = frame
      picture.want = size
      changed = this.#settle(name, picture) || changed
    }
    if (changed) this.#options.changed()
    this.#pump()
  }

  /** Those that couldn't be read are tried again (the canvas changed: the machine may be back). */
  retry() {
    let any = false
    for (const [name, picture] of this.#pictures) {
      if (!picture.failed) continue
      picture.failed = undefined
      any = true
      this.#settle(name, picture)
    }
    if (any) { this.#options.changed(); this.#pump() }
  }

  /** Open again after `close()` (a component remounted in React StrictMode with the same instance). */
  open() {
    this.#closed = false
  }

  close() {
    this.#closed = true
    this.#gen++
    for (const picture of this.#pictures.values()) for (const held of picture.held) this.#url.revoke(held.url)
    this.#pictures.clear()
    this.#queue = []
  }

  /** What `name` shows, what it keeps, and what it asks for, at the size it's wanted now. Whether what it shows changed. */
  #settle(name: string, picture: Picture): boolean {
    const before = picture.shown
    if (!picture.want) {
      // Away from the view: switch to a small fallback (<= KEEP_AWAY) and release any larger copy so GPU memory is
      // freed without blanking the frame. If only a larger copy was ever loaded, keep showing it while fetching a
      // KEEP_AWAY fallback at low priority so the large copy can be released once it lands.
      const thumb = smallestThumb(picture.held)
      if (thumb) {
        picture.shown = thumb
        this.#keepOnly(picture, thumb)
      } else {
        const smallest = [...picture.held].sort((a, b) => a.edge - b.edge)[0]
        picture.shown = smallest
        this.#keepOnly(picture, smallest)
        if (smallest && !picture.failed && !picture.asked.has(KEEP_AWAY)) {
          picture.asked.add(KEEP_AWAY)
          this.#queue.unshift({ name, size: KEEP_AWAY })
        }
      }
      return picture.shown !== before
    }
    // Prefer what's already shown if it still serves, avoiding unnecessary img.src swaps and re-fetches on minor zoom-out.
    const serving = (picture.shown && serves(picture.shown, picture.want, picture.edge) ? picture.shown : undefined)
      ?? picture.held.filter((h) => serves(h, picture.want, picture.edge)).sort((a, b) => a.edge - b.edge)[0]
    if (serving) {
      picture.shown = serving
      this.#keepOnly(picture, serving)
    } else {
      // Until it's read: what was shown, else the sharpest it has.
      picture.shown = picture.shown ?? [...picture.held].sort((a, b) => b.edge - a.edge)[0]
      if (!picture.failed && !picture.asked.has(picture.want)) {
        picture.asked.add(picture.want)
        this.#queue.push({ name, size: picture.want })
      }
    }
    return picture.shown !== before
  }

  #keepOnly(picture: Picture, keep: Held | undefined) {
    // Alongside an active copy larger than KEEP_AWAY, preserve one small (<= KEEP_AWAY) thumbnail so panning away
    // immediately downgrades without IPC or blanking (at most 2 entries held per picture).
    const thumb = keep && keep.edge > KEEP_AWAY ? smallestThumb(picture.held, keep) : undefined
    const kept = thumb ? [thumb, keep!] : keep ? [keep] : []
    for (const held of picture.held) if (held !== keep && held !== thumb) this.#letGo(held)
    picture.held = kept
  }

  #letGo(held: Held) {
    setTimeout(() => this.#url.revoke(held.url), REVOKE_AFTER)
  }

  #pump() {
    const most = this.#options.atOnce ?? 4
    while (this.#running < most && this.#queue.length) {
      // The latest wanted first: what the view shows now (away-from-view fallbacks sit at the bottom).
      const { name, size } = this.#queue.pop()!
      const picture = this.#pictures.get(name)
      if (!picture) continue
      const wanted = picture.want || (picture.held.length && !smallestThumb(picture.held) ? KEEP_AWAY : 0)
      if (wanted !== size) { picture.asked.delete(size); continue }
      this.#running++
      const gen = this.#gen
      void this.#read(name, picture, size, gen).finally(() => { this.#running--; this.#pump() })
    }
  }

  async #read(name: string, picture: Picture, size: number, gen: number) {
    let url: string | undefined
    try {
      const timeout = this.#options.timeout ?? READ_TIMEOUT
      const loaded = await within(this.#options.load(picture.frame, size), timeout, 'reading it')
      if (this.#closed || this.#gen !== gen || this.#pictures.get(name) !== picture) return
      url = this.#url.create(loaded.blob)
      const drawn = await within(this.#options.decode(url), timeout, 'decoding it')
      const edge = loaded.edge || (drawn ? Math.max(drawn.width, drawn.height) : 0) || (loaded.whole ? WHOLE : size)
      if (this.#closed || this.#gen !== gen || this.#pictures.get(name) !== picture) { this.#url.revoke(url); return }
      picture.asked.delete(size)
      if (loaded.whole) picture.edge = edge
      picture.held.push({ size, edge, url })
      if (this.#settle(name, picture)) this.#options.changed()
    } catch (error) {
      if (url) this.#url.revoke(url)
      picture.asked.delete(size)
      if (this.#closed || this.#gen !== gen || this.#pictures.get(name) !== picture) return
      const message = (error as Error).message
      console.error(`canvas: ${picture.frame}'s picture: ${message}`)
      picture.failed = message
      this.#options.changed()
    }
  }
}

/** The smallest held entry suitable as an away-from-view fallback (<= KEEP_AWAY, or read specifically at KEEP_AWAY). */
function smallestThumb(held: Held[], exclude?: Held): Held | undefined {
  let best: Held | undefined
  for (const h of held) {
    if (h === exclude) continue
    if (h.edge > KEEP_AWAY && h.size !== KEEP_AWAY) continue
    if (!best || h.edge < best.edge) best = h
  }
  return best
}

/** Whether `held` serves a picture wanted at `want`: big enough (or what was asked for that), and not too big. */
function serves(held: Held, want: number, edge = WHOLE): boolean {
  return held.size === want || (held.edge >= Math.min(want, edge) && held.edge <= 2 * want)
}

/** `work`, or a failure saying `what` took too long once `ms` have passed. */
function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took over ${Math.round(ms / 1000)}s`)), ms)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}
