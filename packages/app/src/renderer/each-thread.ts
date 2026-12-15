// Doing one thing to several threads at once (snoozing, unsnoozing, archiving them): each on its own, all at once, and
// how it went, thread by thread. One that fails doesn't stop the rest; each failure is logged, and said together
// (`ThreadsFailed`) by whoever asked.

/** How it went, thread by thread: those it was done to, and those it failed for, why. */
export type EachResult<T> = { done: T[]; failed: { item: T; error: unknown }[] }

/** An error's words. */
export const errorWords = (error: unknown) => error instanceof Error ? error.message : String(error)

/** `run` for each thread, all at once (`doing`, what it is: "snooze"): which went, and which failed and why. */
export async function eachThread<T extends { machine: string }>(doing: string, items: readonly T[], run: (item: T) => Promise<unknown>): Promise<EachResult<T>> {
  const settled = await Promise.allSettled(items.map((item) => Promise.resolve().then(() => run(item))))
  const result: EachResult<T> = { done: [], failed: [] }
  settled.forEach((s, i) => s.status === 'fulfilled' ? result.done.push(items[i]!) : result.failed.push({ item: items[i]!, error: s.reason }))
  for (const { item, error } of result.failed) console.error(`Couldn’t ${doing} a thread on ${item.machine}:`, item, error)
  return result
}

/**
 * Doing it failed for some: "Couldn’t snooze Ledger: it’s busy; Tuna: …", the whole of what to say (`sayFailure`
 * says it as it is), and `result`, which went and which didn't.
 */
export class ThreadsFailed<T> extends Error {
  readonly result: EachResult<T>
  constructor(doing: string, result: EachResult<T>, title: (item: T) => string) {
    super(`Couldn’t ${doing} ${result.failed.map(({ item, error }) => `${title(item)}: ${errorWords(error)}`).join('; ')}`)
    this.result = result
  }
}
