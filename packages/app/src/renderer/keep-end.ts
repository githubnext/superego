// A transcript kept at its end: what it follows as it grows, and when the user has scrolled it away from there.
//
// Opened, a thread lands at its end at once: everything it draws as it opens (its entries, pictures loading, previews
// settling at their heights) is jumped past, never glided over. Once it has landed (its height still a moment after it
// was drawn), a lot arriving at once (a card, a reply's whole block) is glided to rather than jumped, a little (text
// streaming in) jumped. Its own glides never count as the user scrolling away; a scroll back up does.

/** How far from its end a transcript still counts as at its end, and follows what comes in. */
export const PINNED = 80
/** How much growing at once is glided to (px), rather than jumped. */
export const GLIDE_FROM = 48
/** How long its height stays put, once drawn, before it has landed (ms); and how long, at most, landing takes (a run
 * streaming in as it opens never stays put). */
export const LAND_MS = 500
export const LAND_MAX_MS = 2_000

export type Scroller = Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight' | 'scrollTo'>

export type EndKeeper = {
  /** Following its end: at it, or not scrolled up from where it was. */
  readonly pinned: boolean
  /** Opened and settled: until then, nothing's glided and no room's held (settle-height.ts). */
  readonly landed: boolean
  /** Its entries drawn: landing can settle from here. */
  drawn(): void
  /** Something changed size: kept at its end if following it. */
  resized(): void
  /** It scrolled (the user, or a glide of its own). */
  scrolled(): void
  /** Back to its end (the composer's Jump to bottom), followed again. */
  toEnd(): void
  /** Scrolled away by the app (a call shown): not followed. */
  release(): void
  stop(): void
}

export function endKeeper(el: Scroller, { motion }: { motion(): boolean }): EndKeeper {
  let pinned = true
  let landed = false
  let drawn = false
  let settle: ReturnType<typeof setTimeout> | undefined
  let latest: ReturnType<typeof setTimeout> | undefined
  /** Where its end was when last kept there. */
  let end = 0
  /** Gliding down to its end: its scrolls on the way there aren't the user's. */
  let heading = false
  /** Where the last scroll left it. */
  let last = el.scrollTop
  const stop = () => { clearTimeout(settle); clearTimeout(latest) }
  const landNow = () => { stop(); landed = true }
  const land = () => { clearTimeout(settle); settle = setTimeout(landNow, LAND_MS) }
  const glide = (to: number) => { heading = true; el.scrollTo({ top: to, behavior: 'smooth' }) }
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
      if (!pinned) return
      const to = el.scrollHeight - el.clientHeight
      // Gliding already, it glides on to the new end; a lot at once, once landed, starts a glide; else it's there at once.
      if (motion() && to > el.scrollTop && (heading || (landed && to - el.scrollTop > GLIDE_FROM))) glide(to)
      else { heading = false; el.scrollTop = to }
      end = to
    },
    scrolled() {
      const top = el.scrollTop
      const atEnd = el.scrollHeight - top - el.clientHeight < PINNED
      if (atEnd) { end = el.scrollHeight - el.clientHeight; heading = false }
      // Moved back up while gliding down: the user took it.
      else if (heading && top < last) heading = false
      last = top
      // Not scrolled up from where its end was: the transcript shrinking moves it too, heard only once it's grown back.
      pinned = atEnd || heading || (pinned && top >= end - PINNED)
    },
    toEnd() {
      pinned = true
      const to = el.scrollHeight - el.clientHeight
      end = to
      if (motion() && to > el.scrollTop) glide(to)
      else el.scrollTop = to
    },
    release() { pinned = false; heading = false },
    stop,
  }
}
