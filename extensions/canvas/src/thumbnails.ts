// A frame's picture at a size (sizes.ts), made here, where it's kept: so the window decodes, and a remote machine sends,
// about what's drawn rather than a 6000-pixel photo. Each is made once, with Photon (pi-durable's image processor, as
// the core fits images for a model) on a few workers of the canvas's own, so fifty photos don't queue behind one
// another or hold up a model's images, and kept on disk by the picture's content (a hash of its bytes) and the size,
// for next time. The smaller sizes of a picture bigger than the largest are made from the largest, which is quick,
// rather than from the whole picture again: the largest is made as a picture's kept (ahead), or (one kept before that)
// just after the first size wanted, which is made from the whole so what's drawn now comes first. A picture no bigger than the size asked for (or one not scaled:
// a GIF) is sent whole, and says so. Whole, as saved or copied, it's always the picture as it's kept.
import { createHash } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { createNodePhotonImages } from '@earendil-works/pi-durable/images/node'
import type { ImageProcessor } from '@earendil-works/pi-durable/tools'
import { sniff } from '@superegotools/daemon'
import { SIZES, WHOLE } from './sizes.ts'

/** A picture as read at a size: its bytes and type, its size in pixels where known, and whether it's the whole of it. */
export type Sized = { data: Buffer; mimeType: string; width?: number; height?: number; whole: boolean }

/** What a size is made of: the formats the worker decodes. */
const SCALED = new Set(['image/png', 'image/jpeg', 'image/webp'])
const LARGEST = SIZES.at(-1)!
/** How much of a picture's base64 a size may weigh: PNG where it fits that (a page's still stays sharp), else JPEG. */
const budget = (size: number) => Math.max(96 * 1024, Math.round(size * size * 0.75))
/** How many are made at once, each on a worker of its own: the machine's cores, some left for everything else. */
const AT_ONCE = Math.max(1, Math.min(4, availableParallelism() - 2))

export type Thumbnails = {
  /** `file` (a picture's path) at `size` (sizes.ts: rounded up to one of SIZES, WHOLE past them). `soon`: wanted now, before what's made ahead. */
  read(file: string, size: number, soon?: boolean): Promise<Sized>
  /** Make a large picture's largest size ahead of being asked, so the first look at it is quick. */
  ahead(file: string): void
  /** Wait for background work (`ahead` and opportunistic largest-size builds) to settle. */
  idle(): Promise<void>
  /** A picture going: its sizes go too. */
  forget(file: string): Promise<void>
}

export function createThumbnails({ dir, processor = photonPool(AT_ONCE), atOnce = AT_ONCE }: {
  /** Where the sizes are kept. */
  dir: string
  /** What makes them: Photon on AT_ONCE workers, unless given. */
  processor?: ImageProcessor
  atOnce?: number
}): Thumbnails {
  /** Each picture's hash, by its path, while it's the same file. */
  const hashes = new Map<string, { mtimeMs: number; size: number; hash: string }>()
  /** Sizes being made, by where they're kept: asked twice at once, made once. */
  const making = new Map<string, Promise<Sized>>()
  /** Background work (`ahead` and largest-size builds kicked off by `read`), tracked so callers can wait for it. */
  const background = new Set<Promise<unknown>>()
  const track = (work: Promise<unknown>) => {
    const p = work.finally(() => { background.delete(p) })
    background.add(p)
  }
  const queue = gate(atOnce)

  async function hashOf(file: string): Promise<string> {
    const info = await stat(file)
    const known = hashes.get(file)
    if (known && known.mtimeMs === info.mtimeMs && known.size === info.size) return known.hash
    const hash = createHash('sha256').update(await readFile(file)).digest('hex').slice(0, 24)
    hashes.set(file, { mtimeMs: info.mtimeMs, size: info.size, hash })
    return hash
  }

  async function whole(file: string): Promise<Sized> {
    const data = await readFile(file)
    const kind = sniff(data)
    return { data, mimeType: kind?.mimeType ?? 'image/png', ...dims(kind ?? {}), whole: true }
  }

  /** A size kept on disk (by `key`: its content's hash and the size), if it is. */
  async function kept(key: string): Promise<Sized | undefined> {
    for (const ext of ['jpg', 'png']) {
      const data = await readFile(join(dir, `${key}.${ext}`)).catch(() => undefined)
      const kind = data && sniff(data)
      if (data && kind) return { data, mimeType: kind.mimeType, ...dims(kind), whole: false }
    }
    return undefined
  }

  async function read(file: string, asked: number, soon = true): Promise<Sized> {
    const size = SIZES.find((s) => s >= asked) ?? WHOLE
    if (size === WHOLE) return whole(file)
    const kind = sniff(await head(file))
    if (!kind || !SCALED.has(kind.mimeType) || (kind.width && kind.height && Math.max(kind.width, kind.height) <= size)) return whole(file)
    const hash = await hashOf(file)
    const key = `${hash}-${size}`
    const done = await kept(key)
    if (done) return done
    const already = making.get(key)
    if (already) return already
    const made = (async (): Promise<Sized> => {
      // From the largest size, when there's one to make it from (or it's being made): decoding that is a fraction of
      // decoding the whole. When there isn't, from the whole, so what's drawn now comes first; the largest is made after.
      const big = size < LARGEST && (!kind.width || !kind.height || Math.max(kind.width, kind.height) > LARGEST)
      const largest = big ? await kept(`${hash}-${LARGEST}`) ?? making.get(`${hash}-${LARGEST}`) : undefined
      if (big && !largest) track(read(file, LARGEST, false).catch((error: Error) => console.error(`canvas: making ${file}'s ${LARGEST}px size: ${error.message}`)))
      const from = largest ? await largest : { data: await readFile(file), mimeType: kind.mimeType }
      const bytes = new Uint8Array(from.data.buffer.slice(from.data.byteOffset, from.data.byteOffset + from.data.length))
      const fitted = await queue(soon, () => processor.prepare(bytes, from.mimeType, { maxWidth: size, maxHeight: size, maxBytes: budget(size) }))
      if (!fitted) throw new Error('it couldn’t be read as an image')
      const data = Buffer.from(fitted.data, 'base64')
      const out = sniff(data)
      try {
        await mkdir(dir, { recursive: true })
        const path = join(dir, `${key}.${out?.ext === 'png' ? 'png' : 'jpg'}`)
        await writeFile(`${path}.tmp`, data)
        await rename(`${path}.tmp`, path)
      } catch (error) {
        // Shown all the same: it's made again next time.
        console.error(`canvas: a picture's ${size}px size couldn't be kept in ${dir}:`, error)
      }
      return { data, mimeType: fitted.mimeType, ...dims(fitted.resized?.to ?? out ?? {}), whole: false }
    })().finally(() => making.delete(key))
    making.set(key, made)
    return made
  }

  return {
    read,
    ahead(file) {
      track((async () => {
        const kind = sniff(await head(file))
        if (kind?.width && kind.height && Math.max(kind.width, kind.height) > LARGEST) await read(file, LARGEST, false)
      })().catch((error: Error) => console.error(`canvas: making ${file}'s sizes ahead: ${error.message}`)))
    },
    async idle() {
      while (background.size) await Promise.all([...background])
    },
    async forget(file) {
      const hash = await hashOf(file).catch(() => undefined)
      hashes.delete(file)
      if (!hash) return
      const names = await readdir(dir).catch(() => [] as string[])
      await Promise.all(names.filter((n) => n.startsWith(`${hash}-`)).map((n) => rm(join(dir, n), { force: true })))
    },
  }
}

/**
 * Photon on `n` workers, started as they're needed (each goes after a while idle, and its memory with it): each
 * picture to the one with the least to do.
 */
export function photonPool(n: number): ImageProcessor {
  const workers: { processor: Promise<ImageProcessor>; busy: number }[] = []
  return {
    async prepare(bytes, mimeType, limits) {
      let worker = workers.find((w) => !w.busy)
      if (!worker && workers.length < n) workers.push(worker = { processor: createNodePhotonImages(), busy: 0 })
      worker ??= workers.reduce((a, b) => b.busy < a.busy ? b : a)
      worker.busy++
      try {
        return await (await worker.processor).prepare(bytes, mimeType, limits)
      } finally { worker.busy-- }
    },
  }
}

const dims = ({ width, height }: { width?: number; height?: number }) => width && height ? { width, height } : {}

async function head(file: string): Promise<Buffer> {
  const handle = await open(file)
  try {
    const buffer = Buffer.alloc(64 * 1024)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

/** At most `n` at once; those `soon` before the rest. */
function gate(n: number) {
  let running = 0
  const waiting: { soon: boolean; go(): void }[] = []
  const next = () => {
    if (running >= n) return
    const i = waiting.findIndex((w) => w.soon)
    const [w] = waiting.splice(i < 0 ? 0 : i, 1)
    if (!w) return
    running++
    w.go()
  }
  return <T,>(soon: boolean, work: () => Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
    waiting.push({ soon, go: () => work().then(resolve, reject).finally(() => { running--; next() }) })
    next()
  })
}
