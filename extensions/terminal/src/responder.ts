// What answers the programs of one PTY (where's the cursor? what are you?): an emulator of its own that reads all they
// print, in a worker thread (responder-worker.ts). Ghostty's can loop for good on ordinary output, then
// a resize (OSC 8 links: coder/ghostty-web#240; a `reset`): no exception to catch, so it never runs on the daemon's
// thread. One that stops taking what it's given, or fails, is ended and said.
import { Worker } from 'node:worker_threads'

/** How long it may take nothing, with something waiting, before it's given up on (ms). */
const PATIENCE = 10_000
/** Counted in this many beats of the daemon's own loop, so a daemon held up, or a computer asleep, isn't it stalling. */
const BEATS = 5

/** The worker: from source, or as the app's build has it, beside the bundle (packages/app/src/vite.ts). */
const WORKER = new URL(import.meta.url.endsWith('.ts') ? './responder-worker.ts' : './responder-worker.js', import.meta.url)

/** What the worker starts with: its size, and what the terminal shows already, whose questions aren't its to answer. */
export type Start = { cols: number; rows: number; shown: Uint8Array }
/** What it's told, in order: output, or a new size. It says one thing back for its start and each: its answers, or ''. */
export type Told = Uint8Array | { cols: number; rows: number }

export type ResponderOptions = Start & {
  /** What to type to the program that asked. */
  onAnswer(answer: string): void
  /** It failed, or stalled, and is ended: told once. */
  onFail(error: Error): void
}
export type Answering = {
  /** The PTY printed `bytes`. Resolves once they're read. */
  write(bytes: Uint8Array): Promise<void>
  resize(cols: number, rows: number): void
  /** End it, whatever it's doing: it answers nothing more. Resolves once its thread is gone. */
  close(): Promise<unknown>
}
export type Respond = (options: ResponderOptions) => Answering

export class Responder implements Answering {
  #worker: Worker
  #options: ResponderOptions
  #beat: number
  /** Told and not taken yet, oldest first: what to do once it is. Its start is the first. */
  #waiting: (() => void)[] = [() => {}]
  #watch: ReturnType<typeof setInterval> | undefined
  #missed = 0
  #closed = false

  /** `worker` and `patience` are for tests. */
  constructor(options: ResponderOptions, { worker = WORKER, patience = PATIENCE }: { worker?: URL; patience?: number } = {}) {
    this.#options = options
    this.#beat = patience / BEATS
    const { cols, rows, shown } = options
    // Little of its memory is JavaScript's: a small heap keeps a terminal's cost down.
    this.#worker = new Worker(worker, { workerData: { cols, rows, shown } satisfies Start, resourceLimits: { maxYoungGenerationSizeMb: 2, maxOldGenerationSizeMb: 32 } })
    this.#worker.unref()
    this.#worker.on('message', (answer: string) => {
      if (this.#closed) return
      this.#missed = 0
      this.#waiting.shift()!()
      if (!this.#waiting.length) this.#unwatch()
      if (answer) this.#options.onAnswer(answer)
    })
    this.#worker.on('error', (error) => this.#fail(error as Error))
    this.#worker.on('exit', (code) => this.#fail(new Error(`its emulator exited with ${code}`)))
    this.#watchIt()
  }

  write(bytes: Uint8Array) {
    // A copy, handed over: what comes in may share its memory (a Buffer's pool).
    const copy = new Uint8Array(bytes)
    return new Promise<void>((resolve) => this.#tell(copy, resolve, [copy.buffer]))
  }

  resize(cols: number, rows: number) { this.#tell({ cols, rows }, () => {}) }

  close() {
    this.#closed = true
    this.#unwatch()
    return this.#worker.terminate()
  }

  #tell(told: Told, taken: () => void, transfer: ArrayBuffer[] = []) {
    this.#waiting.push(taken)
    this.#worker.postMessage(told, transfer)
    this.#watchIt()
  }

  #watchIt() {
    this.#watch ??= setInterval(() => {
      if (++this.#missed >= BEATS) this.#fail(new Error('its emulator stopped responding'))
    }, this.#beat).unref()
  }

  #unwatch() {
    clearInterval(this.#watch)
    this.#watch = undefined
    this.#missed = 0
  }

  #fail(error: Error) {
    if (this.#closed) return
    void this.close()
    this.#options.onFail(error)
  }
}

export const startResponder: Respond = (options) => new Responder(options)
