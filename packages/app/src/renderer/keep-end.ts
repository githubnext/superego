// A transcript kept at its end: what it follows as it grows, and when the user has scrolled it away from there.
//
// Opened, a thread lands at its end at once: everything it draws as it opens (its entries, pictures loading, previews
// settling at their heights) is jumped past, never glided over. Once it has landed (its height still a moment after it
// was drawn), a lot arriving at once (a card, a reply's whole block) is glided to rather than jumped, a little (text
// streaming in) jumped.
//
// Every move to the end is made here, a glide's each step too, and where it left the scroller is known: found above
// there, the user scrolled up, however little and by whatever means (wheel, touch, keys, the scrollbar), and it's
// followed no more until it's scrolled back down to its end, or taken there (Jump to bottom, a message sent). A
// browser's own smooth scroll can't be told from the user's, and swallows a small scroll up made while it runs.
//
// Scrolled up, the browser keeps what's being read where it is (its scroll anchoring) as things above it change size, a
// picture loading, say. Followed, that's off: it would fight the moves to the end.

/** How close to its end is at it (px): heights are rounded, places in them aren't. */
const AT_END = 1
/** How much growing at once is glided to (px), rather than jumped. */
export const GLIDE_FROM = 48
/** How fast a glide closes in on the end, wherever that has got to: about two thirds of what's left in this long (ms). */
const GLIDE_EASE_MS = 80
/** How long its height stays put, once drawn, before it has landed (ms); and how long, at most, landing takes (a run
 * streaming in as it opens never stays put). */
export const LAND_MS = 500
export const LAND_MAX_MS = 2_000

export type Scroller = Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'> & { style: Pick<CSSStyleDeclaration, 'overflowAnchor'> }

export type EndKeeper = {
  /** Following its end: not scrolled up since it was last there. */
  readonly pinned: boolean
  /** Opened and settled: until then, nothing's glided and no room's held (settle-height.ts). */
  readonly landed: boolean
  /** Its entries drawn: landing can settle from here. */
  drawn(): void
  /** Something changed size: kept at its end if following it. */
  resized(): void
  /** It scrolled (the user, or a move of its own). */
  scrolled(): void
  /** Back to its end (the composer's Jump to bottom, or a message sent from it), followed again. */
  toEnd(): void
  /** Scrolled away by the app (a call shown): not followed. */
  release(): void
  /** What it was released for is done (history closed again): followed if that left it at its end. */
  rejoin(): void
  stop(): void
}

export function endKeeper(el: Scroller, { motion }: { motion(): boolean }): EndKeeper {
  let pinned!: boolean
  /** Whether it's followed, and so who keeps its place: this, or the browser. */
  const pin = (to: boolean) => { pinned = to; el.style.overflowAnchor = to ? 'none' : 'auto' }
  pin(true)
  let landed = false
  let drawn = false
  let settle: ReturnType<typeof setTimeout> | undefined
  let latest: ReturnType<typeof setTimeout> | undefined
  /** The glide's next step, while there's one. */
  let gliding: number | undefined
  /** Its viewport's height, where its end is, and where it was left: as last laid out, moved or scrolled. */
  let height = el.clientHeight
  let end = el.scrollHeight - height
  let last = el.scrollTop
  const put = (top: number) => { el.scrollTop = top; last = el.scrollTop }
  const halt = () => { if (gliding !== undefined) cancelAnimationFrame(gliding); gliding = undefined }
  const glide = () => {
    if (gliding !== undefined) return
    let before = performance.now()
    const step = (now: number) => {
      look()
      if (!pinned) return
      put(last + Math.max(1, Math.ceil((end - last) * (1 - Math.exp((before - now) / GLIDE_EASE_MS)))))
      before = now
      if (end - last > AT_END) gliding = requestAnimationFrame(step)
      else { gliding = undefined; put(end) }
    }
    gliding = requestAnimationFrame(step)
  }
  const release = () => { pin(false); halt() }
  /**
   * Where it is now, laid out as it is now: a scroll or a resize, whichever is heard first. Its end moving up takes it
   * along (its viewport growing, by as much, though more has come in under it by then), and pulled past it (touch) it
   * springs back; any further up, it was scrolled. Less than AT_END is rounding: not taken for where it was left, or a
   * slow scroll up would never add up.
   *
   * Moved down to its end as it is now, it's followed again. Down to where that was isn't enough: the browser moves it
   * there too, keeping what's read in place as something above grows, and the two are heard alike. So scrolled back
   * while more comes in under it, it takes scrolling on to the end; one growing every frame, only toEnd catches.
   */
  const look = () => {
    const grown = el.clientHeight - height
    height = el.clientHeight
    end = el.scrollHeight - height
    const top = el.scrollTop
    const left = Math.min(last, last - grown, end)
    if (top <= left - AT_END) release()
    else if (top > last && end - top <= AT_END) pin(true)
    last = pinned ? Math.max(top, left) : top
  }
  const landNow = () => { clearTimeout(settle); clearTimeout(latest); landed = true }
  const land = () => { clearTimeout(settle); settle = setTimeout(landNow, LAND_MS) }
  return {
    get pinned() { return pinned },
    get landed() { return landed },
    drawn() {
      if (drawn) return
      drawn = true
      latest = setTimeout(landNow, LAND_MAX_MS)
      land()
    },
    resized() {
      if (!landed && drawn) land()
      look()
      if (!pinned) return
      // Gliding already, it glides on to the new end; a lot at once, once landed, starts a glide; else it's there at once.
      if (motion() && (gliding !== undefined || (landed && end - last > GLIDE_FROM))) glide()
      else { halt(); put(end) }
    },
    scrolled: look,
    toEnd() {
      look()
      pin(true)
      if (motion()) glide()
      else put(end)
    },
    release,
    rejoin() {
      look()
      if (end - last <= AT_END) pin(true)
    },
    stop() { clearTimeout(settle); clearTimeout(latest); halt() },
  }
}
