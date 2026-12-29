import { constants } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'

const LIMIT = 256 * 1024
const SOURCE = /\.(?:[cm]?[jt]sx?|py|rb|rs|go|swift|java|kt|cs|cpp|cc|c|h|hpp|php|scala|exs?|lua|sh|css|scss|html|vue|svelte|sql|mdx?)$/i
const PRIVATE = /secret|credential|password|passwd|token|private|api[-_]?key|(?:^|[\/_.-])(?:env|keys?|id_rsa|node_modules|library)(?:[\/_.-]|$)/i

/** Automatic, unlike opening a file. Only listed source, never an alias (even to another file inside). */
export async function snippet(cwd: string, path: string, line: number | undefined, listed: () => Promise<{ files: string[] }>) {
  if (!SOURCE.test(path) || PRIVATE.test(path) || /[\\:\0]/.test(path) || path.split('/').some((part) => !part || /^[.~]/.test(part))) return null
  if (!(await listed()).files.includes(path)) return null
  const file = join(await realpath(cwd), path)
  try {
    if (await realpath(file) !== file) return null
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.nlink !== 1 || !info.size || info.size > LIMIT) return null
      // Check the opened file too, in case a parent was swapped for a symlink.
      if (await realpath(file) !== file) return null
      const now = await stat(file)
      if (now.ino !== info.ino || now.dev !== info.dev) return null
      const buffer = Buffer.alloc(info.size)
      if ((await handle.read(buffer)).bytesRead !== info.size) return null
      const text = buffer.toString('utf8')
      if (/[\x00-\x08\x0b\x0e-\x1f\x7f\ufffd]/.test(text) || /-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----/.test(text)) return null
      const lines = text.trimEnd().split(/\r?\n/)
      if (line && line > lines.length) return null
      const start = Math.max(1, (line ?? 1) - 2)
      return { start, lines: lines.slice(start - 1, start + 4).map((row) => row.slice(0, 160)) }
    } finally { await handle.close() }
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) return null
    throw error
  }
}
