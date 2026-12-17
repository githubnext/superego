// A picture's sizes, made where it's kept (thumbnails.ts) with the real Photon: each made once and kept on disk by the
// picture's content and the size; the smaller ones of a large picture made from its largest; a small one, a GIF, or
// one asked for past the largest size sent whole, as it's kept.
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { sniff } from '@superegotools/daemon'
import { gif, png } from '@superegotools/daemon/image-fixtures'
import type { ImageProcessor } from '@earendil-works/pi-durable/tools'
import { sizeFor, drawnPx, nearView, SIZES, WHOLE } from '../src/sizes.ts'
import { createThumbnails, photonPool } from '../src/thumbnails.ts'

describe('which size a picture is read at', () => {
  it('is the smallest at least as big as it is drawn, whole past the largest, none when not drawn', () => {
    expect(SIZES).toEqual([256, 512, 1024, 2048])
    expect([0, -1, NaN, 1, 256, 257, 700, 1024, 1500, 2048, 2049, 12000].map(sizeFor))
      .toEqual([0, 0, 0, 256, 256, 512, 1024, 1024, 2048, 2048, WHOLE, WHOLE])
  })

  it("is as many device pixels as its longest edge covers its frame with, at the view's zoom", () => {
    // A 6000×4000 photo in a 1536-wide frame: 1536 world units across at 25%, on a Retina screen, is 768 pixels.
    expect(drawnPx({ x: 0, y: 0, w: 1536, h: 1024 }, { width: 6000, height: 4000 }, 0.25, 2)).toBe(768)
    expect(sizeFor(drawnPx({ x: 0, y: 0, w: 1536, h: 1024 }, { width: 6000, height: 4000 }, 0.25, 2))).toBe(1024)
    // A tall page in a frame cut short (covering it, from the top): its height is what's drawn longest.
    expect(drawnPx({ x: 0, y: 0, w: 400, h: 300 }, { width: 1000, height: 5000 }, 1, 1)).toBe(2000)
    // At 1:1 on the screen, and past it, whole.
    expect(sizeFor(drawnPx({ x: 0, y: 0, w: 1536, h: 1024 }, { width: 6000, height: 4000 }, 6000 / 1536 / 2, 2))).toBe(WHOLE)
  })

  it('counts a frame near the board (half its size past each edge) as one to read', () => {
    const room = { w: 1000, h: 800 }
    const view = { x: 0, y: 0, z: 1 }
    expect(nearView({ x: 100, y: 100, w: 200, h: 100 }, view, room)).toBe(true)
    expect(nearView({ x: 1400, y: 100, w: 200, h: 100 }, view, room)).toBe(true)
    expect(nearView({ x: 1600, y: 100, w: 200, h: 100 }, view, room)).toBe(false)
    expect(nearView({ x: -800, y: -600, w: 200, h: 100 }, view, room)).toBe(false)
    // Zoomed out, the same frame is in view again.
    expect(nearView({ x: 1600, y: 100, w: 200, h: 100 }, { x: 0, y: 0, z: 0.5 }, room)).toBe(true)
  })
})

describe('sizes made where the picture is kept', () => {
  let dir: string
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'canvas-sizes-')) })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  const photon = photonPool(1)

  /** Photon, the widths of what it's given to make each size from recorded. */
  function counting() {
    const from: [number, number][] = []
    const processor: ImageProcessor = {
      prepare(bytes, mimeType, limits) {
        from.push([sniff(bytes)!.width!, limits.maxWidth])
        return photon.prepare(bytes, mimeType, limits)
      },
    }
    return { from, processor }
  }

  it('makes each once, keeps it by the content and the size, and the smaller ones of a large picture from its largest', async () => {
    const big = join(dir, 'big.png')
    await writeFile(big, png(3000, 2000))
    const kept = join(dir, 'sizes')
    const { from, processor } = counting()
    const sizes = createThumbnails({ dir: kept, processor, atOnce: 1 })

    // Asked for twice at once: made once. Asked for 300 pixels, it's 512: its longest edge, its proportions kept. The
    // first (its largest not made yet) from the whole picture; the largest after it, from which the next are made.
    const [a, b] = await Promise.all([sizes.read(big, 300), sizes.read(big, 300)])
    expect(a).toBe(b)
    expect({ ...a, data: undefined }).toEqual({ data: undefined, mimeType: 'image/png', width: 512, height: 341, whole: false })
    expect(sniff(a.data)).toMatchObject({ width: 512, height: 341 })
    await sizes.idle()
    expect(await readdir(kept)).toHaveLength(2)
    expect(from).toEqual([[3000, 512], [3000, 2048]])

    // Again, and again by a new instance (the daemon started again), and by a copy of the file: read from disk.
    expect((await sizes.read(big, 400)).data).toEqual(a.data)
    expect((await createThumbnails({ dir: kept, processor, atOnce: 1 }).read(big, 512)).data).toEqual(a.data)
    await copyFile(big, join(dir, 'copy.png'))
    expect((await sizes.read(join(dir, 'copy.png'), 256)).width).toBe(256)
    expect(from).toEqual([[3000, 512], [3000, 2048], [2048, 256]])
    expect((await readdir(kept)).map((n) => n.replace(/^[0-9a-f]{24}-/, '')).sort()).toEqual(['2048.png', '256.png', '512.png'])

    // Changed (its content), it's made again; the sizes of the old content go with it.
    await sizes.forget(big)
    expect(await readdir(kept)).toEqual([])
    await writeFile(big, png(3000, 2000, [200, 40, 40]))
    const red = await sizes.read(big, 1024)
    expect(red.data).not.toEqual(a.data)
    expect(red.width).toBe(1024)
    await sizes.idle()
    expect(await readdir(kept)).toHaveLength(2)
  })

  it('sends a picture whole when it is no bigger than asked, not one it scales (a GIF), or past the largest size', async () => {
    const { from, processor } = counting()
    const sizes = createThumbnails({ dir: join(dir, 'sizes'), processor, atOnce: 1 })
    const small = join(dir, 'small.png')
    await writeFile(small, png(400, 300))
    expect(await sizes.read(small, 512)).toEqual({ data: Buffer.from(png(400, 300)), mimeType: 'image/png', width: 400, height: 300, whole: true })
    const moving = join(dir, 'moving.gif')
    await writeFile(moving, gif(3000, 3000))
    expect(await sizes.read(moving, 256)).toMatchObject({ mimeType: 'image/gif', whole: true })
    const big = join(dir, 'big.png')
    await writeFile(big, png(3000, 2000))
    const whole = await sizes.read(big, 4000)
    expect(whole).toMatchObject({ mimeType: 'image/png', width: 3000, height: 2000, whole: true })
    expect(whole.data).toEqual(await readFile(big))
    expect(from).toEqual([])
  })

  it('makes the largest size of a large picture ahead of being asked', async () => {
    const { from, processor } = counting()
    const sizes = createThumbnails({ dir: join(dir, 'sizes'), processor, atOnce: 1 })
    const big = join(dir, 'big.png')
    await writeFile(big, png(2400, 1000))
    const small = join(dir, 'small.png')
    await writeFile(small, png(800, 600))
    sizes.ahead(big)
    sizes.ahead(small)
    await sizes.idle()
    expect(await readdir(join(dir, 'sizes'))).toEqual([expect.stringMatching(/-2048\.png$/)])
    expect(from).toEqual([[2400, 2048]])
  })
})
