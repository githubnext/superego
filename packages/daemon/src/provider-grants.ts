// Which extensions the user lets read which providers' keys (`superego.providerKey` for a provider an extension
// declared in its `providerKeys`), kept in <dataDir>/provider-grants.json: `{ [extension]: { [provider]: boolean } }`.
// True, allowed; false, refused or revoked (a call then fails without asking); absent, not answered yet (the first
// call asks in the window). Given only by the user (`extensions.grantKey`, which records their consent).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeAtomic } from './write-atomic.ts'

export type Grants = Record<string, Record<string, boolean>>

export class ProviderGrants {
  readonly path: string
  #grants: Grants
  #saving: Promise<void> = Promise.resolve()

  constructor(dataDir: string) {
    this.path = join(dataDir, 'provider-grants.json')
    this.#grants = read(this.path)
  }

  /** Whether `extension` may read `provider`'s key: true, false, or undefined when the user hasn't said. */
  get(extension: string, provider: string): boolean | undefined {
    return this.#grants[extension]?.[provider]
  }

  /** Every answer given, by extension. */
  all(): Grants { return this.#grants }

  /** The user's answer, kept: resolves once it's saved. */
  set(extension: string, provider: string, granted: boolean): Promise<void> {
    this.#grants = { ...this.#grants, [extension]: { ...this.#grants[extension], [provider]: granted } }
    const text = JSON.stringify(this.#grants, null, 2)
    return this.#saving = this.#saving.then(() => writeAtomic(this.path, text))
  }

  /** Resolves once what's being saved is. */
  settled() { return this.#saving.catch(() => {}) }
}

/** The grants in `path`; none without the file. One that doesn't read is said, and taken as none: nothing is allowed. */
function read(path: string): Grants {
  let text: string
  try { text = readFileSync(path, 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`Reading ${path}: ${(error as Error).message}`)
    return {}
  }
  try {
    const parsed = JSON.parse(text) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
    const grants: Grants = {}
    for (const [extension, providers] of Object.entries(parsed)) {
      if (!providers || typeof providers !== 'object') continue
      const kept = Object.entries(providers as Record<string, unknown>).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean')
      if (kept.length) grants[extension] = Object.fromEntries(kept)
    }
    return grants
  } catch (error) {
    console.error(`${path} doesn't read (${(error as Error).message}): no extension may read another provider's key until it's fixed`)
    return {}
  }
}
