// Files git doesn't track yet: which they are, by git (never the ignored ones), and what one holds, as the patch adding
// it that `git diff` would give once it's tracked. One is read only as the pane shows it, never to list it.
import { constants, open } from 'node:fs/promises'
import { resolve } from 'node:path'
import { buffer } from 'node:stream/consumers'
import type { Git } from './run.ts'
import { MAX_PATCH, type FilePatch } from './shared.ts'

/** How far into a file git looks for a NUL, to take it for a binary one. */
const BINARY_SNIFF = 8_000
/** Said of one that's gone, or tracked or ignored, since it was listed. */
export const NOT_UNTRACKED = 'No longer an untracked file'

/**
 * The files git doesn't track in its folder, or those of `paths` in it (`../` gets git out of it); a repository of its
 * own inside it as its folder (`lib/`).
 */
export const untrackedIn = async (git: Git, paths: string[] = []) =>
  (await git(['ls-files', '-z', '--others', '--exclude-standard', '--', ...paths])).split('\0').filter((path) => path && !path.startsWith('../'))

/** All that the untracked file at `path` (as `untrackedIn` gives it) holds, added; or a note of why there's none to show. */
export async function untrackedPatch(cwd: string, path: string): Promise<FilePatch> {
  let text: Buffer
  try {
    // A link isn't followed out of the repository, and a pipe put in its place doesn't hold this up.
    const file = await open(resolve(cwd, path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await file.stat()
      if (info.isDirectory()) return { note: 'A git repository of its own' }
      if (!info.isFile()) return { note: 'Not a regular file' }
      if (info.size > MAX_PATCH) return { tooLarge: true }
      // One byte past the most there may be, should it grow meanwhile.
      text = await buffer(file.createReadStream({ end: MAX_PATCH, autoClose: false }))
    } finally { await file.close() }
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException
    if (code === 'ELOOP') return { note: 'Symbolic link' }
    if (code === 'ENOENT') return { note: NOT_UNTRACKED }
    console.error(`git: reading the untracked file ${path} failed:`, error)
    return { note: `Couldn't read it: ${code === 'EACCES' ? 'permission denied' : message}` }
  }
  if (!text.length) return { note: 'Empty file', additions: 0 }
  if (text.subarray(0, BINARY_SNIFF).includes(0)) return { note: 'Binary file' }
  const lines = text.toString().split('\n')
  const ended = lines.at(-1) === ''
  if (ended) lines.pop()
  const patch = `@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join('\n')}${ended ? '' : '\n\\ No newline at end of file'}`
  return text.length > MAX_PATCH || patch.length > MAX_PATCH ? { tooLarge: true } : { patch, additions: lines.length }
}
