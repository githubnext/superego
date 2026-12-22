// A file in a thread's folder, open to edit; an image shows as itself (image-file.tsx), and one it can't show (a video, a
// binary file) says so and offers to open it (other-file.tsx). The text is a TextEditor
// (text-editor.tsx: Markdown rendered, in live preview or as source; anything else as source). It saves as you type,
// or with auto-save off (FILE_AUTOSAVE), as you press Save (⌘S): its edits meanwhile kept for the window
// (unsaved-files.tsx), which asks before they're left. It follows the file when the agent changes it: your view
// updates, or, with edits of yours not yet saved, it asks which to keep.
// The editor pane is this; a profile's own panes use it too (the obsidian profile's notes). Its links, rendered or in
// live preview, are followed by the link handlers, as a message's are: a thread's profile can claim them its own way.
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { PaneSelection, ThreadInfo } from '@superegotools/protocol'
import { Button, Menu } from '@superegotools/ui'
import { FILE_AUTOSAVE } from '../shared/app-settings.ts'
import { keyLabel, shortcutOf } from '../shared/shortcuts.ts'
import type { MachineEntry } from '../shared/bridge.ts'
import { call, machine as client, useAppSetting, useFileWatch } from './client.ts'
import type { EditorSlotProps } from './extension-api.ts'
import { useRegistry } from './registry.tsx'
import { fileKind } from './lookups.ts'
import { Slot } from './placement.tsx'
import { imagesIn } from './Markdown.tsx'
import { useLinkPlace } from './links.tsx'
import { useLocalState } from './local-state.ts'
import { folderOf } from './markdown-html.ts'
import { filePath } from './short-path.ts'
import { ImageFile, isImageFile } from './image-file.tsx'
import { isOtherFile, OtherFile, type OtherReason } from './other-file.tsx'
import { headerPath, PaneAction, PaneHeader, PaneItem, PaneNote, usePaneTitle } from './pane-header.tsx'
import { useTabUnsaved } from './panes.tsx'
import { dropUnsaved, keepUnsaved, releaseUnsaved, unsavedKey, unsavedOf, type UnsavedOwner } from './unsaved-files.tsx'
import { WebViewPane } from './web-view.tsx'
import { reportSelection } from './pane-target.ts'
import { isMarkdownPath, TEXT_MODES, TextEditor, type TextMode } from './text-editor.tsx'

/** The file a `FileEditor` shows, and what goes around it. */
export type FileEditorProps = {
  machine: MachineEntry
  thread: ThreadInfo
  /** In the thread's folder. */
  path: string
  /** A line to show, with the cursor at its start: on opening, and whenever it changes. */
  line?: number
  /** In its header (in a pane, beside its title), after the file's folder. */
  actions?: ReactNode
  /** Below the text, scrolling with it: a note's backlinks, say. */
  children?: ReactNode
  /**
   * Showing another file (from the file tree, say): here, or `beside` in a pane of its own. Without one, both open a
   * pane of their own (the pane kind that takes the file).
   */
  onOpenFile?: (path: string, options: { beside: boolean }) => void
}

/** A file of the thread's folder, to read and edit, as the core's editor pane shows it. */
export function FileEditor(props: FileEditorProps) {
  const { machine, thread, path, actions } = props
  if (isImageFile(path)) return <ImageFile machine={machine} thread={thread} path={path} actions={actions} />
  if (isOtherFile(path)) return <OtherFile machine={machine} thread={thread} path={path} reason="other" actions={actions} />
  return <FileText {...props} />
}

function FileText({ machine, thread, path, line, actions, children, onOpenFile }: FileEditorProps) {
  const isMarkdown = isMarkdownPath(path)
  // As last chosen, in any window; live preview if never (or something this doesn't know).
  const [stored, setMode] = useLocalState<TextMode>('editor.mode', 'live', { shared: true })
  const mode = TEXT_MODES.some((m) => m.mode === stored) ? stored : 'live'
  const [autoSaveSetting] = useAppSetting<boolean>(FILE_AUTOSAVE)
  const autoSave = autoSaveSetting !== false
  const autoSaveRef = useRef(autoSave)
  autoSaveRef.current = autoSave
  /** The pane it's in, if it's in one: its edits not yet saved are asked about as that pane closes. */
  const inPane = useContext(WebViewPane)
  const pane = inPane?.pane
  /**
   * What's selected in it, in a pane: the target of the thread's next message (pane-target.ts), as the user selects or
   * types. An edit from outside (the agent's) doesn't make it new: it's what the user selected, stale if the edit moved
   * or changed its lines.
   */
  const told = useRef<Omit<PaneSelection, 'pane'>>(undefined)
  const selected = (selection: { from: number; to: number; text: string } | undefined, outside?: boolean) => {
    if (!inPane) return
    const now = selection && { path, lines: [selection.from, selection.to] as [number, number], text: selection.text }
    if (outside) {
      const was = told.current
      if (!was || was.stale || (now && now.lines[0] === was.lines[0] && now.lines[1] === was.lines[1] && now.text === was.text)) return
      told.current = { ...was, stale: 'the file was edited under it' }
    } else told.current = now
    reportSelection(inPane, inPane.pane, told.current)
  }
  /** What the editor shows from disk: taken in again as `rev` moves on. */
  const [shown, setShown] = useState<{ text: string; rev: number }>()
  /** What's typed, as it is now. */
  const mine = useRef<string>(undefined)
  /** What's on disk, as last read or written. */
  const disk = useRef<string>(undefined)
  /** What this editor is writing now: the change on disk that's its own. */
  const saving = useRef<string>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [note, setNote] = useState<{ text: string; error?: boolean }>()
  /** Why it can't be shown as text, once reading it said (a binary file, one too large). */
  const [other, setOther] = useState<OtherReason>()
  /** Whether what's typed isn't what's on disk. */
  const [dirty, setDirty] = useState(false)
  /** The file changed on disk while there were edits here not yet saved: its new text. */
  const [conflict, setConflictState] = useState<string>()
  const conflictRef = useRef<string>(undefined)
  const setConflict = (text: string | undefined) => { conflictRef.current = text; setConflictState(text) }
  const registry = useRegistry()
  const dispatch = registry.router.dispatch
  const paneTitle = usePaneTitle()
  const take = (text: string) => { mine.current = text; setShown((was) => ({ text, rev: (was?.rev ?? 0) + 1 })) }
  const key = unsavedKey(machine.id, thread.id, path)
  /** Whether it's shown still: once it isn't, its edits wait in the window's store, shown by none. */
  const alive = useRef(true)

  // The window keeps what's typed and not yet saved (unsaved-files.tsx): this editor gone, it's shown again as the file
  // opens again, and leaving it asks.
  const editor = useRef<string>(undefined)
  const write = async (content: string) => {
    const params = { thread: thread.id, path, content }
    if (editor.current && disk.current !== undefined && conflictRef.current === undefined) {
      if (await call<boolean>(machine.id, 'file.saveEditor', { ...params, sub: editor.current, before: disk.current })) return
    }
    await dispatch('file.write', params, { machine: machine.id, source: 'editor' })
  }
  const read = () => client(machine.id).call('file.read', { thread: thread.id, path }).then(({ content }) => content)
  const owner = useRef<UnsavedOwner>(undefined)
  const sync = () => {
    const changed = mine.current !== undefined && disk.current !== undefined && mine.current !== disk.current
    if (alive.current) setDirty(changed)
    if (!changed) return dropUnsaved(key)
    keepUnsaved({
      machine: machine.id, thread: thread.id, path, ...(pane ? { pane } : {}), text: mine.current!, disk: disk.current!, write, read,
      ...(alive.current && owner.current ? { owner: owner.current } : {}),
    })
  }

  /** Write what's typed. `over`: over a change on disk not chosen about yet, too. Throws why it couldn't. */
  const store = async ({ over = false } = {}) => {
    clearTimeout(timer.current)
    const content = mine.current
    if (content === undefined || content === disk.current) return
    // Not over a change on disk the person hasn't chosen about yet, unless they said so.
    if (conflictRef.current !== undefined) {
      if (!over) throw new Error(`${path} changed on disk`)
      disk.current = conflictRef.current
      setConflict(undefined)
    }
    setNote({ text: 'Saving…' })
    saving.current = content
    try {
      await write(content)
    } catch (error) {
      setNote({ text: (error as Error).message, error: true })
      throw error
    }
    disk.current = content
    setNote({ text: 'Saved' })
    sync()
  }
  const storeRef = useRef(store)
  storeRef.current = store
  // Already shown: a failed write in the pane's note, a change on disk in its bar. The latest store, from any closure.
  const save = () => storeRef.current().catch(() => {})
  const typed = (text: string) => {
    mine.current = text
    sync()
    clearTimeout(timer.current)
    if (!autoSaveRef.current) return setNote(undefined)
    setNote({ text: 'Edited' })
    timer.current = setTimeout(() => void save(), 600)
  }

  // Where its links are: a file it names is looked for beside it first, as a link in it means, else as a message's
  // would be (by its name, anywhere in the folder).
  const links = useLinkPlace(machine, thread, { near: folderOf(path), source: 'editor' })

  // The file on disk now (`content`, null: gone), as read or watched: shown here at once when nothing typed here is
  // waiting to be saved, else asked about. Its own saves are recognised.
  const apply = (content: string | null) => {
    if (mine.current === undefined || disk.current === undefined) return
    if (content === null) return setNote({ text: 'Not on disk any more', error: true })
    if (content === disk.current) return
    if (content === saving.current) { disk.current = content; return sync() }
    if (mine.current === disk.current) {
      take(content)
      disk.current = content
      setConflict(undefined)
    } else if (mine.current !== content) { clearTimeout(timer.current); setConflict(content) }
    else { disk.current = content; sync() }
  }
  const applyRef = useRef(apply)
  applyRef.current = apply

  // The file, read once per file (with what's typed and not yet saved, if the window kept some); what's typed and not
  // yet saved is saved on leaving it with auto-save on, else kept for the window.
  useEffect(() => {
    let running = true
    alive.current = true
    disk.current = undefined
    mine.current = undefined
    setShown(undefined)
    setNote(undefined)
    setOther(undefined)
    setDirty(false)
    setConflict(undefined)
    const mineNow: UnsavedOwner = {
      save: (options) => storeRef.current(options),
      discard: () => {
        clearTimeout(timer.current)
        const back = conflictRef.current ?? disk.current
        if (back === undefined) return
        take(back)
        disk.current = back
        setConflict(undefined)
        setNote(undefined)
        sync()
      },
    }
    owner.current = mineNow
    client(machine.id).call('file.read', { thread: thread.id, path }).then(({ content }) => {
      if (!running) return
      const kept = unsavedOf(key)
      if (!kept) {
        disk.current = content
        return take(content)
      }
      // Edits kept from before: shown again over what they were made on, then what's on disk now compared.
      disk.current = kept.disk
      take(kept.text)
      sync()
      applyRef.current(content)
    }, (error: Error & { kind?: string }) => {
      if (!running) return
      if (error.kind === 'binary' || error.kind === 'too_large') setOther(error.kind)
      else setNote({ text: error.message, error: true })
    })
    return () => {
      running = false
      clearTimeout(timer.current)
      const unsaved = mine.current !== undefined && disk.current !== undefined && mine.current !== disk.current
      if (unsaved && autoSaveRef.current && conflictRef.current === undefined) void save()
      alive.current = false
      releaseUnsaved(key, mineNow)
    }
  }, [machine.id, thread.id, path])

  // The file on disk as it changes, whoever changes it (the agent, another editor, git), watched on its machine.
  const connected = machine.state === 'connected'
  const watching = useFileWatch(machine.id, connected, thread.id, path)
  useEffect(() => {
    editor.current = watching.value?.editor
    if (watching.value) applyRef.current(watching.value.content)
  }, [watching.value])
  useEffect(() => {
    if (watching.error) setNote({ text: `Not following the file: ${watching.error.message}`, error: true })
  }, [watching.error])

  // With auto-save off, its pane's tab says it has edits to save. (Turned on, the window's UnsavedFiles saves them.)
  useTabUnsaved(!autoSave && dirty)

  const takeTheirs = () => {
    if (conflict === undefined) return
    clearTimeout(timer.current)
    take(conflict)
    disk.current = conflict
    setConflict(undefined)
    setNote(undefined)
    sync()
  }
  // Theirs is what's on disk now; with auto-save off, what's typed stays to be saved.
  const keepMine = () => {
    disk.current = conflict
    setConflict(undefined)
    sync()
    if (autoSave) void save()
  }

  const openIn = (kind: string | undefined, file: string) => kind && dispatch('pane.open', { thread: thread.id, kind, params: { path: file } }, { machine: machine.id, source: 'editor' })
  // Its images, read from beside it on the thread's machine.
  const images = useMemo(() => imagesIn(machine, thread.id, folderOf(path)), [machine, thread.id, path])
  const slot: EditorSlotProps = {
    machine, thread, path,
    open: (file, { beside = false } = {}) => onOpenFile
      ? onOpenFile(file, { beside })
      : void openIn(fileKind(registry, { machine: machine.id, thread }, file), file),
  }
  if (other) return <OtherFile machine={machine} thread={thread} path={path} reason={other} actions={actions} />
  return (
    // ⌘S wherever in it the keyboard is: the text's own (CodeMirror's) first, else here (rendered Markdown, its bar).
    <div className="file-editor" onKeyDown={(event) => {
      if (event.defaultPrevented || shortcutOf(event) !== 'mod+s') return
      event.preventDefault()
      void save()
    }}>
      <PaneHeader>
        <PaneNote code title={path}>{headerPath(filePath(thread.cwd, path), paneTitle)}</PaneNote>
        {note && <span className={`pane-bar__note ${note.error ? 'is-error' : ''}`}>{note.text}</span>}
        {!autoSave && (
          <PaneAction label="Save" keys={keyLabel('mod+s')} priority={70}
            disabled={!dirty || conflict !== undefined} onClick={() => void save()} className="file-editor__save" />
        )}
        {actions}
        <Slot name="editor.bar" props={slot} />
        {/* Short of room, the last to go of its header's own: then its choices are the ···'s. */}
        {isMarkdown && (
          <PaneItem label="Show as" priority={60} menu={(
            <>
              <Menu.GroupLabel>Show as</Menu.GroupLabel>
              <Menu.RadioGroup value={mode} onValueChange={(next: TextMode) => setMode(next)}>
                {TEXT_MODES.map(({ mode: each, label }) => <Menu.RadioItem key={each} value={each} closeOnClick>{label}</Menu.RadioItem>)}
              </Menu.RadioGroup>
            </>
          )}>
            <span className="file-editor__mode" role="group" aria-label="Show as">
              {TEXT_MODES.map(({ mode: each, label }) => (
                <button key={each} className={mode === each ? 'is-on' : ''} aria-pressed={mode === each} onClick={() => setMode(each)}>{label}</button>
              ))}
            </span>
          </PaneItem>
        )}
      </PaneHeader>
      {conflict !== undefined && (
        <div className="file-editor__conflict">
          <span>The file changed on disk while you were editing it.</span>
          <Button onClick={takeTheirs}>Load it</Button>
          <Button onClick={keepMine}>Keep mine</Button>
        </div>
      )}
      <div className="file-editor__main">
        <Slot name="editor.side" props={slot} />
        {shown
          ? <TextEditor value={shown.text} revision={shown.rev} onChange={typed} markdown={isMarkdown} mode={mode} path={path} {...(line ? { line } : {})} onSelection={selected}
              place={`${machine.id}/${thread.id}/${path}`} links={links} images={images} onSave={() => void save()}
              onProblem={(problem) => setNote({ text: problem, error: true })}>{children}</TextEditor>
          : <div className="file-editor__scroll" />}
      </div>
    </div>
  )
}
