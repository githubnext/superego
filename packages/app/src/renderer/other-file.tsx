// A file the editor pane can't show (a video, an archive, any binary file, one too large to read whole): what it is, and,
// for a thread on this computer, Open (in its own app) and Reveal in Finder (file-manager.tsx).
import type { ReactNode } from 'react'
import type { ThreadInfo } from '@superegotools/protocol'
import { Button, FileIcon } from '@superegotools/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import { useFileManager } from './file-manager.tsx'
import { headerPath, PaneHeader, PaneNote, usePaneTitle } from './pane-header.tsx'
import { filePath } from './short-path.ts'

/** Kinds of file that are never text, known by their extension: not read to find out. */
const OTHER = /\.(mp4|m4v|mov|avi|mkv|webm|wmv|flv|mp3|m4a|wav|aiff?|flac|ogg|opus|aac|pdf|zip|gz|tgz|bz2|xz|7z|rar|tar|dmg|pkg|iso|exe|dll|so|dylib|o|a|class|jar|wasm|bin|psd|sketch|fig|key|pages|numbers|docx?|xlsx?|pptx?|odt|ods|odp|ttf|otf|woff2?|sqlite3?|db|heic|tiff?|ico|icns)$/i

/** Whether a file is of a kind the editor pane can't show, by its name. */
export const isOtherFile = (path: string) => OTHER.test(path)

/** Why it isn't shown: its kind (`other`), what reading it said (`binary`, `too_large`). */
export type OtherReason = 'other' | 'binary' | 'too_large'

export function OtherFile({ machine, thread, path, reason, actions }: { machine: MachineEntry; thread: ThreadInfo; path: string; reason: OtherReason; actions?: ReactNode }) {
  const files = useFileManager(machine, thread)
  const paneTitle = usePaneTitle()
  return (
    <div className="other-file">
      <PaneHeader>
        <PaneNote code title={path}>{headerPath(filePath(thread.cwd, path), paneTitle)}</PaneNote>
        {actions}
      </PaneHeader>
      <div className="other-file__stage">
        <FileIcon size={36} weight="light" className="other-file__icon" aria-hidden />
        <div className="other-file__name superego-selectable">{path.split('/').at(-1)}</div>
        <div className="other-file__why">{reason === 'too_large' ? 'Too large to show here' : 'Can’t be shown here'}</div>
        {files && (
          <div className="other-file__actions">
            <Button variant="primary" onClick={() => void files.open(path)}>Open</Button>
            <Button onClick={() => void files.reveal(path)}>{files.revealLabel}</Button>
          </div>
        )}
        {files?.problem && <div className="other-file__problem" role="alert">{files.problem}</div>}
      </div>
    </div>
  )
}
