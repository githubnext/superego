// git as Changes runs it, over a checkout a thread may be working in: it never holds that checkout's index.
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants, copyFile, rm, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/** How much a git command may print: past it, it fails (a patch past it is too large to show). */
const MAX_OUTPUT = 64 * 1024 * 1024
export type Git = (args: string[], input?: string) => Promise<string>

const run = (cwd: string, args: string[], input?: string, index?: string) => new Promise<string>((done, fail) => {
  const child = execFile('git', ['--literal-pathspecs', '-C', cwd, ...args], {
    maxBuffer: MAX_OUTPUT, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', ...(index ? { GIT_INDEX_FILE: index } : {}) },
  }, (error, out) => error ? fail(error) : done(out))
  if (input !== undefined) child.stdin!.end(input)
})

/** `index` copied; not when there's none (nothing was ever added): nothing to hold then. */
async function copyIndex(index: string, copy: string): Promise<boolean> {
  try {
    // As old as it was, or older: git looks inside whatever was written since its index was, however alike it is. Read
    // first, so an index written meanwhile only seems older.
    const written = Math.floor((await stat(index)).mtimeMs / 1000)
    await copyFile(index, copy, constants.COPYFILE_FICLONE)
    await utimes(copy, written, written)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** git in `cwd`, its paths taken literally (a `*` in a name is a `*`), its output as text; `input` written to it. */
export function gitIn(cwd: string): Git {
  let index: Promise<string> | undefined
  return async (args, input) => {
    if (args[0] !== 'diff') return run(cwd, args, input)
    // `diff` writes down which touched files are the same, holding the index for it whatever GIT_OPTIONAL_LOCKS says: it
    // has a copy to do that to.
    const copy = join(tmpdir(), `superego-index-${randomUUID()}`)
    try {
      index ??= run(cwd, ['rev-parse', '--git-path', 'index']).then((path) => resolve(cwd, path.trim()))
      const copied = await copyIndex(await index, copy)
      return await run(cwd, args, input, copied ? copy : undefined)
    } finally { await rm(copy, { force: true }) }
  }
}
