// Steps on one page, one at a time: a model calls several tools at once (a click and a read), and two steps at once on
// one page would interleave their DevTools commands, or attach twice (the second session ending the first). Each step
// on a key waits for the one called before it, however that one ended; steps on other keys (other panes) don't wait.

/** Run work one at a time per key, in the order given. */
export function createQueue() {
  /** The last step's end on each key, which the next waits for. */
  const tails = new Map<string, Promise<void>>()
  return function serial<T>(key: string, work: () => Promise<T>): Promise<T> {
    const before = tails.get(key) ?? Promise.resolve()
    const run = before.then(work)
    // The next waits for this one to end, however it ends: its failure is its own caller's.
    const end = run.then(() => {}, () => {})
    tails.set(key, end)
    void end.then(() => { if (tails.get(key) === end) tails.delete(key) })
    return run
  }
}
