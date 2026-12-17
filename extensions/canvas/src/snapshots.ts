// canvas, daemon half: the frames' pictures as they're kept, a folder a thread (`snapshots/<thread>/<frame>-<at>.<ext>`),
// each also at the sizes the pane draws it (thumbnails.ts), the larger ones made ahead as they're kept.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sniff } from '@superegotools/daemon'
import { RpcError } from '@superegotools/protocol'
import { createThumbnails } from './thumbnails.ts'

/** The pictures kept under `dir`: saved, dropped, read whole or at about a size. */
export function createSnapshots(dir: string) {
  const snapshots = join(dir, 'snapshots')
  const fileOf = (thread: string, name: string) => join(snapshots, thread, name)
  const sizes = createThumbnails({ dir: join(dir, 'sizes') })
  const gone = (id: string) => new RpcError('not_found', `${id}'s picture is gone: capture, make or add it again.`)
  return {
    async save(thread: string, name: string, data: Buffer) {
      await mkdir(join(snapshots, thread), { recursive: true })
      await writeFile(fileOf(thread, name), data)
      sizes.ahead(fileOf(thread, name))
    },
    // A file that's gone already is what removing it wanted.
    async drop(thread: string, name: string) {
      await sizes.forget(fileOf(thread, name))
      await rm(fileOf(thread, name), { force: true })
    },
    /** Frame `id`'s picture as it's kept, and its type by its bytes. */
    async whole(thread: string, id: string, snapshot: string) {
      const data = await readFile(fileOf(thread, snapshot)).catch(() => undefined)
      if (!data) throw gone(id)
      return { data, mimeType: sniff(data)?.mimeType ?? 'image/png' }
    },
    /** Frame `id`'s picture at about `size` px along its longest edge (sizes.ts). */
    sized: (thread: string, id: string, snapshot: string, size: number) => sizes.read(fileOf(thread, snapshot), size).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') throw gone(id)
      throw new RpcError('failed', `${id}'s picture at ${size}px: ${error.message}`)
    }),
  }
}
