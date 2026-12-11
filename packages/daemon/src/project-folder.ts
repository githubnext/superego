// A project's folder that isn't there yet (New project's Create it, `project.create`'s `create`): made with its parents,
// those only under the user's home on this machine. A folder whose parent is there is made wherever the user may.
import { mkdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute } from 'node:path'
import { RpcError } from '@superegotools/protocol'
import { shortPath } from './host.ts'

/** What's at `path`: a folder, something else, or nothing. A failure to tell (no permission) is thrown, said plainly. */
async function at(path: string): Promise<'folder' | 'other' | 'none'> {
  try {
    return (await stat(path)).isDirectory() ? 'folder' : 'other'
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return 'none'
    if (code === 'ENOTDIR') throw new RpcError('invalid', `Something in ${shortPath(path)}'s path is a file, not a folder`)
    throw new RpcError('invalid', `Can't read ${shortPath(path)}: ${(e as Error).message}`)
  }
}

/** Why a folder at `path` (as `given`: a full path, or one from `~`) can't be made, or nothing when it can. */
async function refusal(path: string, given: string): Promise<string | undefined> {
  if (!isAbsolute(given.trim()) && !/^~(\/|$)/.test(given.trim())) return `A folder to make is a full path, or one from ~, not ${given.trim()}`
  const home = homedir()
  if (path === home || path.startsWith(`${home}/`)) return undefined
  if (await at(dirname(path)) === 'folder') return undefined
  return `${shortPath(dirname(path))} isn't there either, and missing parent folders are made only in your home folder`
}

/**
 * That there's a folder at `path` (`given`, as the caller typed it): nothing if there is. Nothing there: `not_found`
 * when it could be made, `invalid` saying why when it couldn't; something else there, `invalid`.
 */
export async function checkFolder(path: string, given: string): Promise<void> {
  const found = await at(path)
  if (found === 'folder') return
  if (found === 'other') throw new RpcError('invalid', `${shortPath(path)} is a file, not a folder`)
  const why = await refusal(path, given)
  if (why) throw new RpcError('invalid', why)
  throw new RpcError('not_found', `No folder ${shortPath(path)} yet`, { hint: 'project.create makes it with create: true.' })
}

/** Make the folder at `path` (`given`, as typed), with its parents, unless it's there: as `checkFolder` allows. */
export async function makeFolder(path: string, given: string): Promise<void> {
  try {
    await checkFolder(path, given)
    return
  } catch (e) {
    if ((e as RpcError).kind !== 'not_found') throw e
  }
  try {
    await mkdir(path, { recursive: true })
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    const why = code === 'EACCES' || code === 'EPERM' ? 'no permission' : code === 'EEXIST' || code === 'ENOTDIR' ? 'a file is in the way' : (e as Error).message
    throw new RpcError('invalid', `Couldn't make ${shortPath(path)}: ${why}`)
  }
}
