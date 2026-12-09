// The `superego` command line as the user runs it, against daemons of a test file's own: in a data folder of the file's
// (`home`), run from this checkout's source. The tests that use it are in several files (cli*.test.ts), each with its
// own home and daemons, which run side by side; a file's tests run in order, one after another's daemon and threads.
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll } from 'vitest'
import { linkAuthorTypes } from './author-types.ts'

export const CLI = fileURLToPath(new URL('../../../app/bin/superego.ts', import.meta.url))
/** The test file's data folder (`useHome`'s). */
export let home: string
// SUPEREGO_APP: no app here, so daemons run from this checkout's source, never from whatever app/out last built.
export const env = () => ({ ...process.env, SUPEREGO_HOME: home, SUPEREGO_APP: home, SUPEREGO_HEADLESS: '1', SUPEREGO_MODEL: 'faux', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', SUPEREGO_THREAD: '' })

/** Run `superego` with `args`; resolves with stdout, rejects with stderr (and the error's `stdout`, what it printed). */
export function superego(args: string[], input?: string, cwd?: string, extraEnv: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [CLI, ...args], { env: { ...env(), ...extraEnv }, timeout: 30_000, ...(cwd ? { cwd } : {}) }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(new Error(stderr || error.message), { stdout }))
      else resolve(stdout)
    })
    if (input !== undefined) child.stdin!.end(input)
  })
}
export const superegoJson = async <T = any>(args: string[], input?: string, cwd?: string): Promise<T> => JSON.parse(await superego([...args, '--json'], input, cwd))
/**
 * A test's time for the daemons it starts, from source (some 700 modules): under a second each on an idle machine, but
 * ten seconds and more on a busy one, where every file a process opens waits on the machine's file scanning.
 */
export const starting = (daemons: number) => 20_000 + daemons * 20_000
export const until = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise((r) => setTimeout(r, 100)) }
  throw new Error('timed out')
}

/**
 * The file's `home`, made before its tests and removed after them, with the daemons of it and of the machines' data
 * folders in it (`machines`) stopped first. `authorTypes`: linked there first, for what `profile new` links a profile to.
 */
export function useHome({ authorTypes = false, machines = [] }: { authorTypes?: boolean; machines?: string[] } = {}) {
  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'superego-cli-'))
    // The author types `profile new` links a profile to, there before any command waits on them.
    if (authorTypes) await linkAuthorTypes(home)
  }, 240_000)
  afterAll(async () => {
    // Each daemon, gone before its files are: one still shutting down writes as the folder is removed. All at once, so
    // their shutdowns overlap.
    await Promise.all([home, ...machines.map((name) => join(home, name))].map(async (dir) => {
      const pid = Number(await readFile(join(dir, 'daemon.pid'), 'utf8').catch(() => '0'))
      if (!pid) return
      try { process.kill(pid) } catch { return }
      for (let i = 0; i < 100; i++) {
        try { process.kill(pid, 0) } catch { break }
        await new Promise((r) => setTimeout(r, 50))
      }
    }))
    await rm(home, { recursive: true, force: true })
  })
}
