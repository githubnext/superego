// An image file open in the editor pane (or any FileEditor): the picture itself, fitted to the pane and centred, its size
// in pixels in its header. Read as the thread's images are (image-cache.ts, whole), so it follows the file when it changes
// and shows on a phone or in a browser too; why it can't be read goes in the header.
import { useEffect, useState, type ReactNode } from 'react'
import type { ThreadInfo } from '@superegotools/protocol'
import type { MachineEntry } from '../shared/bridge.ts'
import { useImageSource } from './images.tsx'
import { imageType } from './markdown-html.ts'
import { filePath } from './short-path.ts'
import { headerPath, PaneHeader, PaneNote, usePaneTitle } from './pane-header.tsx'

/** Whether a file shows as an image rather than as text: a picture's, not SVG's (its source is text to edit). */
export const isImageFile = (path: string) => imageType(path).startsWith('image/') && !/\.svg$/i.test(path)

export function ImageFile({ machine, thread, path, actions }: { machine: MachineEntry; thread: ThreadInfo; path: string; actions?: ReactNode }) {
  const { src, broken, problem } = useImageSource(machine, thread.id, { name: path, path }, true, 'whole')
  const [size, setSize] = useState<{ width: number; height: number }>()
  const [failed, setFailed] = useState<string>()
  const paneTitle = usePaneTitle()
  const error = broken ? `Can’t show it: ${problem ?? 'unreadable'}` : src && failed === src ? 'Can’t show it: not an image this can draw' : undefined
  useEffect(() => { if (error) console.error(`${path}: ${error}`) }, [path, error])
  return (
    <div className="image-file">
      <PaneHeader>
        <PaneNote code title={path}>{headerPath(filePath(thread.cwd, path), paneTitle)}</PaneNote>
        <span className={`pane-bar__note image-file__size ${error ? 'is-error' : ''}`}>{error ?? (size && `${size.width} × ${size.height}`)}</span>
        {actions}
      </PaneHeader>
      <div className="image-file__stage">
        {src && !error && (
          <img className="image-file__img" src={src} alt="" draggable={false} onError={() => setFailed(src)}
            onLoad={(event) => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} />
        )}
      </div>
    </div>
  )
}
