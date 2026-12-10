// The transcript's height, settled rather than jumping, while it's kept at its end. Something at the end replaced by
// something smaller (a question answered, its card giving way to the line that says so, whose pictures then load) would
// pull everything down, and back up as the new thing grows: a jolt, then a jitter. Instead, the room it lost is kept
// under it (`room`), following its height as it changes; once that has stayed put a moment, the room glides away.
// Growing is taken at once.

/** How long the height has to stay put before kept room glides away (ms), and how long the glide takes. */
export const SETTLE_MS = 350
export const GLIDE_MS = 220

export type HeightHold = {
  /** The content's height now (a ResizeObserver's), the room kept under it not counted. */
  changed(height: number): void
  stop(): void
}

/**
 * Keep the room a box loses as it shrinks: `room(px, glideMs)` sets the room under it, on every change (0 none: the box
 * at its height; `glideMs`, eased there over that long), while `holding()` says to (kept at its end); `motion()` false: no glide, at once.
 */
export function heightHold({ room, holding, motion = () => true }: {
  room(px: number, glideMs?: number): void
  holding(): boolean
  motion?(): boolean
}): HeightHold {
  /** The height shown: the content's and the room under it. */
  let shown = 0
  let kept = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const clear = () => { clearTimeout(timer); timer = undefined }
  const set = (px: number, glideMs?: number) => { kept = px; room(px, glideMs) }
  return {
    changed(height) {
      clear()
      // Growing (or not held): none kept, the box at its height again (where it's held all along, that's its new one).
      if (height >= shown - 0.5 || !holding()) {
        shown = height
        set(0)
        return
      }
      // Smaller: what it lost kept under it, until it settles.
      set(shown - height)
      timer = setTimeout(() => {
        timer = undefined
        shown = height
        if (!motion()) return set(0)
        set(0, GLIDE_MS)
      }, SETTLE_MS)
    },
    stop() { clear(); if (kept) set(0) },
  }
}
