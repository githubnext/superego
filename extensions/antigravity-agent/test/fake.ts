// The tests' `agy`: fake-agy.mjs behind a wrapper of its own, in a folder of the test's (see fake-agy.mjs).
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SERVER = fileURLToPath(new URL('./fake-agy.mjs', import.meta.url))

export type FakeAgy = {
  dir: string
  /** The wrapper to run, as the user's `agy`. */
  path: string
  signIn(): void
  signOut(): void
  /** Every message the fake got (and each run's `argv`), oldest first. */
  log(): { id?: number | string; method?: string; params?: any; result?: any; error?: any; argv?: string[] }[]
  /** The requests and notifications of `method` it got. */
  calls(method: string): any[]
  /** How many `agy acp` processes were started. */
  spawns(): number
  remove(): void
}

export function fakeAgy({ signedIn = true }: { signedIn?: boolean } = {}): FakeAgy {
  const dir = mkdtempSync(join(tmpdir(), 'superego-agy-'))
  const path = join(dir, 'agy')
  writeFileSync(path, `#!/bin/bash\nexport FAKE_AGY_DIR="${dir}"\nexec "${process.execPath}" "${SERVER}" "$@"\n`)
  chmodSync(path, 0o755)
  const fake: FakeAgy = {
    dir, path,
    signIn: () => writeFileSync(join(dir, 'signed-in'), ''),
    signOut: () => rmSync(join(dir, 'signed-in'), { force: true }),
    log: () => existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [],
    calls: (method) => fake.log().filter((m) => m.method === method).map((m) => m.params),
    spawns: () => fake.log().filter((m) => m.argv?.[0] === 'acp').length,
    remove: () => rmSync(dir, { recursive: true, force: true }),
  }
  if (signedIn) fake.signIn()
  return fake
}
