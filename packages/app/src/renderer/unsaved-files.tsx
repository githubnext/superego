// Edits to files not yet saved (file-editor.tsx), kept for the window rather than in the editor showing them: another
// thread shown, or the pane's file switched, they wait here, and the file opened again shows them again. With auto-save
// off (FILE_AUTOSAVE) that's every edit until it's saved; on, only one that couldn't be (a change on disk not yet
// chosen about, a write that failed).
//
// Leaving one (closing its pane, showing another file in it) asks first: Save, Don't save or Cancel (`leaveUnsaved`,
// its question drawn by `UnsavedFiles`); with auto-save on, they're saved without asking. The window going (quit,
// closed, reloaded) asks too: on the desktop the main process does (main/app-windows.ts), told what's unsaved here
// (`app.unsaved`) and asking for it saved (`app.saveUnsaved`); in a browser, the page's own "Leave site?".
// Turning auto-save on saves what waits.
import { useEffect, useSyncExternalStore } from 'react'
import { ConfirmDialog } from '@superego/ui'
import { APP, FILE_AUTOSAVE } from '../shared/app-settings.ts'
import { useAppSetting } from './client.ts'

/** What the editor showing an unsaved file does with it: there, its saving and dropping show. */
export type UnsavedOwner = {
  /** Write it. `over`: over a change on disk not chosen about yet, too. Throws why it couldn't. */
  save(options: { over: boolean }): Promise<void>
  /** Back to what's on disk. */
  discard(): void
}

/** A file's edits not yet saved. */
export type Unsaved = {
  machine: string
  thread: string
  /** In the thread's folder, as the editor has it. */
  path: string
  /** The pane it was last shown in, if it was in one. */
  pane?: string
  /** As typed. */
  text: string
  /** What's on disk, as the edits were made over it. */
  disk: string
  /** Write `content` to the file. */
  write(content: string): Promise<void>
  read(): Promise<string>
  /** The editor showing it now; none while none does. */
  owner?: UnsavedOwner
}

const buffers = new Map<string, Unsaved>()
const listeners = new Set<() => void>()
let snapshot: Unsaved[] = []
const changed = () => { snapshot = [...buffers.values()]; for (const listener of listeners) listener() }

export const unsavedKey = (machine: string, thread: string, path: string) => `${machine}\n${thread}\n${path}`

/** `entry`'s edits wait to be saved (their text, or who shows them, changed). */
export function keepUnsaved(entry: Unsaved) {
  buffers.set(unsavedKey(entry.machine, entry.thread, entry.path), entry)
  changed()
}

/** The file's saved, or its edits dropped. */
export function dropUnsaved(key: string) {
  if (buffers.delete(key)) changed()
}

export const unsavedOf = (key: string): Unsaved | undefined => buffers.get(key)

/** `owner` stops showing the file: its edits wait on, shown by none. */
export function releaseUnsaved(key: string, owner: UnsavedOwner) {
  const entry = buffers.get(key)
  if (entry?.owner !== owner) return
  const { owner: _gone, ...rest } = entry
  buffers.set(key, rest)
  changed()
}

/** Every file with edits not yet saved in this window. */
export const allUnsaved = () => snapshot

/** Those last shown in a pane of a thread's. */
export const unsavedInPane = (machine: string, thread: string, pane: string) =>
  snapshot.filter((u) => u.machine === machine && u.thread === thread && u.pane === pane)

export function useAllUnsaved(): Unsaved[] {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener) } }, allUnsaved)
}

/**
 * Save `entry`: by the editor showing it, else straight to the file. `over`: over a change on disk since the edits
 * were made, too; without, one not shown waits (to be chosen about where it's opened again).
 */
export async function saveUnsaved(entry: Unsaved, { over = false } = {}): Promise<void> {
  const key = unsavedKey(entry.machine, entry.thread, entry.path)
  if (entry.owner) return entry.owner.save({ over })
  if (!over && await entry.read() !== entry.disk) throw new Error(`${entry.path} changed on disk`)
  await entry.write(entry.text)
  if (buffers.get(key)?.text === entry.text) dropUnsaved(key)
}

export function discardUnsaved(entry: Unsaved) {
  if (entry.owner) entry.owner.discard()
  else dropUnsaved(unsavedKey(entry.machine, entry.thread, entry.path))
}

/** Whether files save as they're edited, as the window's `UnsavedFiles` last read the setting. */
let autoSave = true

type Question = { entries: Unsaved[]; answer(go: boolean): void }
let asking: Question | undefined
const askListeners = new Set<() => void>()
const setAsking = (next: Question | undefined) => { asking = next; for (const listener of askListeners) listener() }

/**
 * Before leaving `entries` (closing the pane they're in, another file shown there): with auto-save on, saved; what
 * isn't (off, or one that couldn't be), asked about: Save, Don't save, Cancel. Answers whether to go on.
 */
export async function leaveUnsaved(entries: Unsaved[]): Promise<boolean> {
  let left = entries
  if (autoSave) {
    const results = await Promise.allSettled(left.map((entry) => saveUnsaved(entry)))
    left = left.filter((_, i) => results[i]!.status === 'rejected')
  }
  if (!left.length) return true
  asking?.answer(false)
  return new Promise((resolve) => setAsking({ entries: left, answer: (go) => { setAsking(undefined); resolve(go) } }))
}

/** Save every file waiting, over changes on disk too (the user said Save as the window goes). Answers whether all were. */
export async function saveAllUnsaved(): Promise<boolean> {
  const results = await Promise.allSettled(allUnsaved().map((entry) => saveUnsaved(entry, { over: true })))
  for (const result of results) if (result.status === 'rejected') console.error('Saving a file as the window goes:', result.reason)
  return results.every((r) => r.status === 'fulfilled')
}

const fileName = (path: string) => path.split('/').at(-1) ?? path

/**
 * The window's part: what `leaveUnsaved` asks; the files saved as auto-save is turned on; and the window going asked
 * about (the desktop told what's unsaved here, a browser's page asking to stay).
 */
export function UnsavedFiles() {
  const [setting] = useAppSetting<boolean>(FILE_AUTOSAVE)
  const on = setting !== false
  const entries = useAllUnsaved()
  const question = useSyncExternalStore((listener) => { askListeners.add(listener); return () => { askListeners.delete(listener) } }, () => asking)

  // Turned on, what waits is saved; what can't be (changed on disk meanwhile) waits on, its editor saying why.
  useEffect(() => {
    const was = autoSave
    autoSave = on
    if (!on || was) return
    for (const entry of allUnsaved()) {
      saveUnsaved(entry).catch((error: unknown) => console.error(`Auto-save turned on: ${entry.path} not saved:`, error))
    }
  }, [on])

  // What's unsaved here, for the desktop to ask about as the window closes or the app quits; it asks for it saved.
  const names = entries.map((e) => e.path).join('\n')
  useEffect(() => {
    if (window.superego.web) return
    void window.superego.call(APP, 'app.unsaved', { files: names ? names.split('\n') : [] }).catch((error: unknown) => console.error('Telling the app what is unsaved:', error))
  }, [names])
  useEffect(() => window.superego.web ? undefined : window.superego.onEvent((event) => {
    if (event.machine !== APP || event.method !== 'app.saveUnsaved') return
    void saveAllUnsaved().finally(() => {
      void window.superego.call(APP, 'app.unsaved', { files: allUnsaved().map((e) => e.path) }).catch((error: unknown) => console.error('Telling the app what is unsaved:', error))
    })
  }), [])
  // In a browser, the page's own question as it's left.
  const any = entries.length > 0
  useEffect(() => {
    if (!any || !window.superego.web) return
    const stay = (event: BeforeUnloadEvent) => { event.preventDefault() }
    window.addEventListener('beforeunload', stay)
    return () => window.removeEventListener('beforeunload', stay)
  }, [any])
  // The window's edits are its own: gone with it.
  useEffect(() => () => { buffers.clear(); changed(); asking?.answer(false) }, [])

  if (!question) return null
  const { entries: asked, answer } = question
  const title = asked.length === 1 ? `Save changes to “${fileName(asked[0]!.path)}”?` : `Save changes to ${asked.length} files?`
  return (
    <ConfirmDialog title={title} description="Your changes are lost if you don't save them." confirmLabel="Save"
      className="unsaved-files"
      alternative={{ label: 'Don’t save', onSelect: () => { for (const entry of asked) discardUnsaved(entry); answer(true) } }}
      onConfirm={async () => {
        await Promise.all(asked.map((entry) => saveUnsaved(entry, { over: true })))
        answer(true)
      }}
      onClose={() => { if (asking === question) answer(false) }}>
      {asked.length > 1 && <ul className="unsaved-files__list">{asked.map((e) => <li key={unsavedKey(e.machine, e.thread, e.path)}>{e.path}</li>)}</ul>}
    </ConfirmDialog>
  )
}
