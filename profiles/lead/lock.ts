/** Run async work one at a time per key, in the order asked; each caller gets its own result or rejection. */
export function keyedLock() {
  const locks = new Map<string, Promise<unknown>>()
  return function lock<T>(key: string, work: () => Promise<T>): Promise<T> {
    const run = (locks.get(key) ?? Promise.resolve()).then(work)
    // Only for the order: the next caller waits on this one whatever it did, which its own caller hears.
    const settled = run.then(() => {}, () => {})
    locks.set(key, settled)
    void settled.then(() => { if (locks.get(key) === settled) locks.delete(key) })
    return run
  }
}
