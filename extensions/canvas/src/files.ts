// Pictures dropped or pasted onto the board, read in the window before they go to the daemon: each checked for its
// kind and size, measured (decoded, so one the browser can't read says so here), a GIF flattened to a PNG of its first
// frame (OpenAI makes images from PNG, JPEG or WebP), as base64; and grouped so no message to the daemon is too big.
import { ADDED_TYPES, MAX_ADDED, MAX_ADDED_BYTES } from './shared.ts'

/** A picture ready for `canvas.addImages`. A pasted one has no name: it's labelled "Pasted image". */
export type ReadImage = { data: string; mimeType: string; name?: string; width: number; height: number }

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1).replace(/\.0$/, '')} MB`

/** The files' pictures, and what's wrong with those that won't do, in words, one each. */
export async function readImages(files: File[], { pasted = false } = {}): Promise<{ images: ReadImage[]; problems: string[] }> {
  const take = files.slice(0, MAX_ADDED)
  const read = await Promise.all(take.map(async (file): Promise<ReadImage | string> => {
    const called = pasted || !file.name ? 'The pasted image' : `“${file.name}”`
    if (!(file.type in ADDED_TYPES)) return `${called} isn't a PNG, JPEG, WebP or GIF.`
    if (file.size > MAX_ADDED_BYTES) return `${called} is ${mb(file.size)}: images up to ${mb(MAX_ADDED_BYTES)} go on the canvas.`
    const size = await measure(file).catch(() => undefined)
    if (!size) return `${called} couldn't be read as an image.`
    const flat = file.type === 'image/gif' ? await flatten(file, size) : undefined
    const blob = flat ?? file
    return {
      data: await base64(blob), mimeType: flat ? 'image/png' : file.type, width: size.width, height: size.height,
      ...(pasted || !file.name ? {} : { name: file.name }),
    }
  }))
  // In the order they came, then those past the most.
  const problems = read.filter((r): r is string => typeof r === 'string')
  if (files.length > MAX_ADDED) problems.push(`Up to ${MAX_ADDED} images go on at once: ${files.length - MAX_ADDED} more weren't added.`)
  return { images: read.filter((r): r is ReadImage => typeof r !== 'string'), problems }
}

/** Its size in pixels, as the browser decodes it. */
async function measure(file: Blob): Promise<{ width: number; height: number }> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file)
    const size = { width: bitmap.width, height: bitmap.height }
    bitmap.close()
    if (size.width && size.height) return size
  }
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    await new Promise<void>((done, fail) => { image.onload = () => done(); image.onerror = () => fail(new Error('unreadable')); image.src = url })
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('no size')
    return { width: image.naturalWidth, height: image.naturalHeight }
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** A GIF's first frame as a PNG; undefined where there's no 2D canvas to draw it on (it goes as a GIF, then). */
async function flatten(file: Blob, size: { width: number; height: number }): Promise<Blob | undefined> {
  try {
    const el = document.createElement('canvas')
    el.width = size.width
    el.height = size.height
    const g = el.getContext('2d')
    if (!g || typeof createImageBitmap !== 'function') return undefined
    const bitmap = await createImageBitmap(file)
    g.drawImage(bitmap, 0, 0)
    bitmap.close()
    return await new Promise<Blob | undefined>((done) => el.toBlob((b) => done(b ?? undefined), 'image/png'))
  } catch (error) {
    console.error('canvas: flattening a GIF to a PNG:', error)
    return undefined
  }
}

async function base64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let out = ''
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(out)
}

/** The daemon takes a message of 32 MB at most: pictures go in groups of about this much base64 each. */
export const BATCH_CHARS = 24 * 1024 * 1024

/** The pictures in groups, in order, each within `most` characters of base64 (one bigger than that goes alone). */
export function batches(images: ReadImage[], most = BATCH_CHARS): ReadImage[][] {
  const out: ReadImage[][] = []
  let now: ReadImage[] = []
  let chars = 0
  for (const image of images) {
    if (now.length && chars + image.data.length > most) { out.push(now); now = []; chars = 0 }
    now.push(image)
    chars += image.data.length
  }
  if (now.length) out.push(now)
  return out
}
