// How big a frame's picture is read: about as big as it's drawn. A picture is read at one of a few sizes (its longest
// edge), the smallest at least as many device pixels as it takes on the screen, made where it's kept (thumbnails.ts)
// so a remote machine sends small bytes too; drawn larger than the largest, it's read whole. Both halves use these.

/** The longest edges (px) a picture is read at, smallest first. */
export const SIZES = [256, 512, 1024, 2048] as const
/** Read whole: drawn larger than the largest size, focused, or the picture is no bigger than the size asked for. */
export const WHOLE = Number.POSITIVE_INFINITY
/** How far past the board's edges (a share of its size, each side) a frame counts as near enough to read. */
export const NEAR = 0.5

/** The size to read for a picture drawn `px` device pixels along its longest edge: 0 for none (not drawn). */
export function sizeFor(px: number): number {
  if (!(px > 0)) return 0
  return SIZES.find((size) => size >= px) ?? WHOLE
}

type Box = { x: number; y: number; w: number; h: number }

/**
 * The device pixels along a picture's longest edge as a frame draws it: covering the frame (`rect`, world units), as
 * big as its own proportions (`viewport`) make it, at the view's zoom and the screen's pixel ratio.
 */
export function drawnPx(rect: Box, viewport: { width: number; height: number }, z: number, dpr: number): number {
  const width = Math.max(viewport.width, 1), height = Math.max(viewport.height, 1)
  const cover = Math.max(rect.w / width, rect.h / height)
  return Math.max(width, height) * cover * z * dpr
}

/** Whether a frame (`rect`, world units) is on the board or near it (NEAR), at this view of a board `room` big. */
export function nearView(rect: Box, view: { x: number; y: number; z: number }, room: { w: number; h: number }): boolean {
  const [mx, my] = [room.w * NEAR, room.h * NEAR]
  const left = rect.x * view.z + view.x, top = rect.y * view.z + view.y
  return left < room.w + mx && left + rect.w * view.z > -mx && top < room.h + my && top + rect.h * view.z > -my
}
