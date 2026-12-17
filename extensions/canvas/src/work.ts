// canvas, daemon half: what this daemon is making now. A prompt running, and an image its run is making, are kept on the
// canvas (`prompt.running`, `frame.capturing`) for the pane to draw; who is making them is kept here, by thread. A prompt
// is claimed as its run starts and let go once it's settled; each of its images, from the moment it's on the canvas until
// it's made or failed. One kept as running that no run here has claimed was left by a daemon that stopped part way
// (quit, crashed, restarted): it says it was interrupted, so its prompt can be run again.
import type { Canvas, Frame } from './shared.ts'

/** What a prompt, or an image it was making, says when the daemon stopped before it was done. */
export const INTERRUPTED = 'Interrupted: Superego stopped before it was made. Run its prompt again.'

/** A frame no longer being captured or made. */
export const settle = ({ capturing: _, ...rest }: Frame): Frame => rest

/** What a thread's runs here are making: its prompts and their images, by id. */
export type Ours = { prompt(id: string): boolean; image(id: string): boolean }

/** An image kept as being made that none of `ours` is making (a page being captured, or an added picture, isn't a run's). */
const strayImage = (f: Frame, ours: Ours) => Boolean(f.capturing && f.kind === 'image' && !f.added && !ours.image(f.id))

/** A canvas with each prompt kept as running, and image as being made, that isn't `ours` said to be interrupted. */
export function interrupted(canvas: Canvas, ours: Ours): Canvas {
  let changed = false
  const rounds = canvas.rounds.map((r) => {
    const stale = r.prompt?.running && !ours.prompt(r.prompt.id)
    const frames = r.frames.map((f) => strayImage(f, ours) ? { ...settle(f), error: INTERRUPTED } : f)
    if (!stale && frames.every((f, i) => f === r.frames[i])) return r
    changed = true
    if (!stale) return { ...r, frames }
    const { running: _, ...prompt } = r.prompt!
    return { ...r, frames, prompt: { ...prompt, error: INTERRUPTED } }
  })
  return changed ? { ...canvas, rounds } : canvas
}

/** The ids `interrupted` said were: its prompts' and images'. */
export const interruptedIds = (canvas: Canvas): string[] =>
  canvas.rounds.flatMap((r) => [...(r.prompt?.error === INTERRUPTED ? [r.prompt.id] : []), ...r.frames.filter((f) => f.error === INTERRUPTED).map((f) => f.id)])

/** The prompts this daemon is running and the images their runs make, by thread. */
export function createWork() {
  const prompts = new Set<string>()
  const images = new Set<string>()
  const slot = (thread: string, id: string) => `${thread}\n${id}`
  return {
    /** A prompt's run claimed: false, and not claimed, where one is running already. */
    claimPrompt(thread: string, id: string): boolean {
      if (prompts.has(slot(thread, id))) return false
      prompts.add(slot(thread, id))
      return true
    },
    releasePrompt: (thread: string, id: string) => { prompts.delete(slot(thread, id)) },
    claimImages: (thread: string, ids: string[]) => { for (const id of ids) images.add(slot(thread, id)) },
    releaseImages: (thread: string, ids: string[]) => { for (const id of ids) images.delete(slot(thread, id)) },
    ours: (thread: string): Ours => ({ prompt: (id) => prompts.has(slot(thread, id)), image: (id) => images.has(slot(thread, id)) }),
  }
}
