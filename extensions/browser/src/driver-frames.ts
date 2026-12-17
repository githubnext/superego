// The page's frames as a Driver (driver.ts) knows them, across the page's process and those of its frames run apart
// (another site's, a process of their own, numbering their nodes and execution contexts anew). Each read lists the
// frames run apart anew (`list`): those gone are no longer heard, and which process each frame is in and what each
// `<iframe>` held are learned again as the read goes (`place`, `keepRead`). A frame run apart's ref prefix (`f1`) is
// kept for the Driver's life, so a ref read before still names it. The agent's own world in a frame lasts until its
// process's execution contexts go (`forgetWorlds`).
import type { PageFrame } from '@superegotools/protocol'
import type { FrameRead } from './snapshot.ts'

export class DriverFrames {
  /** The page's frames run apart, as last listed. */
  #apart = new Map<string, PageFrame>()
  /** Each frame run apart's ref prefix, and back: for the Driver's life. */
  #prefixes = new Map<string, string>()
  #byPrefix = new Map<string, string>()
  /** Which process each of the page's frames is in, as last read: a frame run apart's (by its id), or the page's (none). */
  #processOf = new Map<string, string | undefined>()
  /** The frames run apart whose events the Driver hears. */
  #heard = new Set<string>()
  /** The frames as the last read had them, by their `<iframe>`'s ref. */
  #reads = new Map<string, FrameRead>()
  /** The worlds of the agent's own in the page's frames, by frame (the main one's is the Driver's `#world`). */
  #worlds = new Map<string, number>()

  /** A read starts: the frames run apart as the page lists them now; where each frame is, and what it held, read anew. */
  list(apart: readonly PageFrame[]) {
    this.#apart = new Map(apart.map((f) => [f.frame, f]))
    for (const frame of this.#heard) if (!this.#apart.has(frame)) this.#heard.delete(frame)
    this.#processOf = new Map()
    this.#reads = new Map()
  }

  /** Frame run apart `frame`, if the last listing had it. */
  apart(frame: string): PageFrame | undefined { return this.#apart.get(frame) }
  /** The frames run apart as last listed. */
  allApart(): PageFrame[] { return [...this.#apart.values()] }

  /** A frame run apart's ref prefix (`f1`); none for the page's process. */
  prefixOf(frame: string | undefined) {
    if (frame === undefined) return ''
    let prefix = this.#prefixes.get(frame)
    if (!prefix) {
      prefix = `f${this.#prefixes.size + 1}`
      this.#prefixes.set(frame, prefix)
      this.#byPrefix.set(prefix, frame)
    }
    return prefix
  }

  /** The frame run apart a ref prefix is of, if one was given it. */
  frameOf(prefix: string): string | undefined { return this.#byPrefix.get(prefix) }

  /** Frame `frame` is in `process`'s (a frame run apart's; none: the page's). */
  place(frame: string, process: string | undefined) { this.#processOf.set(frame, process) }
  /** Whether it's known which process frame `frame` is in. */
  placed(frame: string): boolean { return this.#processOf.has(frame) }
  /** The process frame `frame` is in: a frame run apart's, or the page's (none; and one not known). */
  processOf(frame: string): string | undefined { return this.#processOf.get(frame) }

  /** What the `<iframe>` with ref `ref` held, as this read has it. */
  keepRead(ref: string, read: FrameRead) { this.#reads.set(ref, read) }
  readOf(ref: string): FrameRead | undefined { return this.#reads.get(ref) }

  /** Hear frame run apart `frame`'s events (`enable` them), once: tried again next read if that failed. */
  async hear(frame: string, enable: () => Promise<void>) {
    if (this.#heard.has(frame)) return
    this.#heard.add(frame)
    try {
      await enable()
    } catch (error) {
      this.#heard.delete(frame)
      throw error
    }
  }

  /** The agent's own world in frame `frame`, if it has one. */
  worldOf(frame: string): number | undefined { return this.#worlds.get(frame) }
  /** The agent's own world `world` made in frame `frame`, in `process`. */
  keepWorld(frame: string, process: string | undefined, world: number) {
    this.#processOf.set(frame, process)
    this.#worlds.set(frame, world)
  }

  /** `process`'s execution contexts went (`context`: that one alone): the agent's worlds there with them. */
  forgetWorlds(process: string | undefined, context?: number) {
    for (const [frame, world] of this.#worlds) {
      if ((context === undefined || world === context) && this.#processOf.get(frame) === process) this.#worlds.delete(frame)
    }
  }
}
