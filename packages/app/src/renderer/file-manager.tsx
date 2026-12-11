// This computer's file manager (Finder, File Explorer, the desktop's) for what a pane shows of a thread on this computer:
// a file shown in its folder, or opened as a double-click there would (a folder in the file manager, a file in its own
// app). The app does it (main/app-endpoint.ts: app.revealPath, app.openPath); a browser, or a thread on another
// machine, has nothing to hand it to, so there's no file manager there.
import { useState } from 'react'
import type { ThreadInfo } from '@superegotools/protocol'
import { APP } from '../shared/app-settings.ts'
import type { MachineEntry } from '../shared/bridge.ts'
import { useRegistry } from './registry.tsx'

const platform = () => typeof navigator !== 'undefined' ? navigator.platform : ''
/** How the system names its file manager's two moves, as its own menus do. */
const WORDS = platform().startsWith('Mac') ? { reveal: 'Reveal in Finder', openFolder: 'Open in Finder' }
  : platform().startsWith('Win') ? { reveal: 'Show in File Explorer', openFolder: 'Open in File Explorer' }
  : { reveal: 'Show in Folder', openFolder: 'Open Folder' }

export type FileManager = {
  /** "Reveal in Finder", as this system says it. */
  revealLabel: string
  /** "Open in Finder" (a folder), as this system says it. */
  openFolderLabel: string
  /** `path` (in the thread's folder, absolute, or `~/…`) shown in its folder. */
  reveal(path: string): Promise<void>
  /** `path` opened: a folder in the file manager, a file in its own app. */
  open(path: string): Promise<void>
  /** Why the last one failed, until the next. */
  problem: string | undefined
}

/** The file manager for `thread`'s files on `machine`, if this window has one for them: this computer's, on the desktop. */
export function useFileManager(machine: Pick<MachineEntry, 'id'>, thread: Pick<ThreadInfo, 'cwd'>): FileManager | undefined {
  const dispatch = useRegistry().router.dispatch
  const [problem, setProblem] = useState<string>()
  if (window.superego.web || machine.id !== 'local') return undefined
  const run = (action: string) => async (path: string) => {
    setProblem(undefined)
    try {
      await dispatch(action, { path, cwd: thread.cwd }, { machine: APP, source: 'file manager' })
    } catch (error) {
      console.error(`${action} ${path}:`, error)
      setProblem((error as Error).message)
    }
  }
  return { revealLabel: WORDS.reveal, openFolderLabel: WORDS.openFolder, reveal: run('app.revealPath'), open: run('app.openPath'), problem }
}
