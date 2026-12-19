// Claude Agent's own JSON files (the folders whose settings were allowed, the rules always allowed): its `jsonFile`s,
// saved whole, atomically and one at a time. One that doesn't read is set aside and starts empty (Claude Agent asks
// again), said in the log and with the extension's problems. They were kept in `<dataDir>/claude-agent/` before: moved
// here once.
import { existsSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { join } from 'node:path'
import type { DaemonApi } from '@superegotools/daemon'
import type { Json } from '@superegotools/protocol'

/** A kept file's JSON: an object of `what`s, by folder. */
export type ByFolder<T extends Json> = Record<string, T>

/** A kept file (its `jsonFile`): what it holds, and saving it whole. */
export type Kept<T extends Json> = { read(): Promise<ByFolder<T>>; save(data: () => ByFolder<T>): Promise<void> }

/** `name` in the extension's folder, an object whose values `valid` takes; moved over from where it was kept before. */
export async function keptFile<T extends Json>(superego: DaemonApi, name: string, valid: (value: unknown) => boolean, what: string): Promise<Kept<T>> {
  const file = superego.jsonFile<ByFolder<T>>(name, {
    empty: {},
    check: (data) => !data || typeof data !== 'object' || Array.isArray(data) || !Object.values(data).every(valid) ? `not ${what} by folder` : undefined,
    trouble: (message) => { if (message) superego.problem(message) },
  })
  const old = join(superego.dataDir, 'claude-agent', name)
  // Moved whole (a rename): the old file stays until the new one is there. One that doesn't read is then set aside
  // as the new one is read, like any.
  if (existsSync(old) && !existsSync(file.path)) {
    await rename(old, file.path).catch((error: unknown) => {
      superego.problem(`${old} couldn't be moved to ${file.path}, so what it allowed isn't allowed until it is: ${error instanceof Error ? error.message : String(error)}`)
    })
  }
  return file
}
