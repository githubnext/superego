// A file in a thread's folder, open to edit; an image shows as itself (image-file.tsx), and one it can't show (a video, a
// binary file) says so and offers to open it (other-file.tsx). The text is a TextEditor
// (text-editor.tsx: Markdown rendered, in live preview or as source; anything else as source). It saves as you type,
// or with auto-save off (FILE_AUTOSAVE), as you press Save (⌘S): its edits meanwhile kept for the window
// (unsaved-files.tsx), which asks before they're left. It follows the file when the agent changes it: your view
// updates, or, with edits of yours not yet saved, it asks which to keep.
// The editor pane is this; a profile's own panes use it too (the obsidian profile's notes). Its links, rendered or in
// live preview, are followed by the link handlers, as a message's are: a thread's profile can claim them its own way.
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { revOf, type Json, type PaneActAnswer, type PaneSelection, type ThreadInfo } from '@superegotools/protocol'
import { Button, Menu } from '@superegotools/ui'
import { isLive } from './machine-state.ts'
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
import { isMarkdownPath, TEXT_MODES, TextEditor, type TextControl, type TextMode } from './text-editor.tsx'
import { PaneMoved, refuse, usePaneActs, type PaneActHow } from './pane-acts.tsx'
import { holdScroll, usePaneResume, type ResumeOutcome } from './pane-resume.tsx'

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
  /**
   * In a pane that shows any file (the editor), another file shown in it by an act (`reveal`'s `path`): the pane made
   * to show it, and the lines then shown there. Without one, its `reveal` keeps to the file it shows.
   */
  onShowFile?: (path: string, lines: { line: number; to: number }, how: PaneActHow) => Promise<PaneActAnswer>
}

/** Lines to show in a pane's file once it's open (an act showed another file there), by machine, thread and pane. */
const toShow = new Map<string, { path: string; line: number; to: number; by: PaneActHow['by']; back?: () => void; done(answer: PaneActAnswer): void }>()
const paneKey = (where: { machine: string; thread: string; pane: string }) => `${where.machine}/${where.thread}/${where.pane}`

/**
 * Show `path` in a pane at lines `line`–`to` once it's open there (`show`: makes the pane show it): what was shown,
 * when it is, or why not. `back`: what Back does there.
 */
export function showInPane(where: { machine: string; thread: string; pane: string }, path: string, lines: { line: number; to: number }, by: PaneActHow['by'], show: () => Promise<unknown>, back?: () => void): Promise<PaneActAnswer> {
  const key = paneKey(where)
  toShow.get(key)?.done(refuse('failed', 'Another file was asked for in the pane before this one opened.'))
  return new Promise<PaneActAnswer>((resolve) => {
    const timer = setTimeout(() => { if (toShow.get(key)?.done === done) toShow.delete(key); resolve({ ok: true, text: `Pane ${where.pane} shows ${path} now; it hadn't drawn its lines yet, so lines ${lines.line}–${lines.to} may not be in view.` }) }, 10_000)
    const done = (answer: PaneActAnswer) => { clearTimeout(timer); resolve(answer) }
    toShow.set(key, { path, ...lines, by, ...(back ? { back } : {}), done })
    show().catch((error: Error) => { if (toShow.get(key)?.done === done) toShow.delete(key); done(refuse('failed', `Couldn't show ${path} in pane ${where.pane}: ${error.message}`)) })
  })
}

/** Whether two paths name the same file, from the thread's folder. */
const samePath = (cwd: string, a: string, b: string) => {
  const full = (p: string) => (p.startsWith('/') ? p : `${cwd.replace(/\/$/, '')}/${p}`).replace(/\/\.\//g, '/')
  return full(a) === full(b)
}

/** At most this many lines, and this much of their text, of what's on screen go with a read. */
const READ_LINES = 80
const READ_CHARS = 6_000

/** A file of the thread's folder, to read and edit, as the core's editor pane shows it. */
export function FileEditor(props: FileEditorProps) {
  const { machine, thread, path, actions } = props
  if (isImageFile(path)) return <ImageFile machine={machine} thread={thread} path={path} actions={actions} />
  if (isOtherFile(path)) return <OtherFile machine={machine} thread={thread} path={path} reason="other" actions={actions} />
  return <FileText {...props} />
}

function FileText({ machine, thread, path, line, actions, children, onOpenFile, onShowFile }: FileEditorProps) {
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
  const connected = isLive(machine, thread)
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

  // Read and moved from outside, in a pane (pane-acts.tsx): the agent's `pane_read` and `reveal`, the user's Go to line.
  // Never its cursor or the keyboard: its scroll and a mark, with a note of what the agent showed (Back, ×) until the
  // user takes it over.
  const control = useRef<TextControl>(null)
  const [moved, setMoved] = useState<{ what: ReactNode; back?: () => void; error?: boolean; by: PaneActHow['by'] }>()
  const [asking, setAsking] = useState(false)
  const leave = () => { control.current?.unmark(); setMoved(undefined) }
  const unsavedNow = () => conflictRef.current !== undefined || (mine.current !== undefined && disk.current !== undefined && mine.current !== disk.current)
  const shownPath = filePath(thread.cwd, path)
  const reveal = (from: number, to: number, by: PaneActHow['by'], back?: () => void): PaneActAnswer => {
    if (!control.current) return refuse('failed', `${shownPath} isn't drawn as text in pane ${pane}.`)
    const total = control.current.seen().lines
    if (from > total) return refuse('invalid', `${shownPath} has ${total} line${total === 1 ? '' : 's'}: there's no line ${from}.`)
    const before = control.current.scrollTop()
    const end = Math.min(to, total)
    control.current.reveal(from, end)
    const lines = from === end ? `line ${from}` : `lines ${from}–${end}`
    setMoved({ by, what: <>Shown by the agent: <code className="pane-moved__path" title={shownPath}>{shownPath}</code> {lines}</>, back: back ?? (() => control.current?.scrollTo(before)) })
    return { ok: true, text: `Showing ${shownPath} ${lines} in pane ${pane}, marked; the keyboard stays where it was.`, ...(disk.current !== undefined ? { rev: revOf(disk.current) } : {}) }
  }
  const revealRef = useRef(reveal)
  revealRef.current = reveal
  // Lines asked for as another file was shown here: once its text is.
  useEffect(() => {
    if (!shown || !inPane) return
    const key = paneKey(inPane)
    const asked = toShow.get(key)
    if (!asked || !samePath(thread.cwd, asked.path, path)) return
    toShow.delete(key)
    // Once the editor has it (made as its text first came).
    requestAnimationFrame(() => asked.done(revealRef.current(asked.line, asked.to, asked.by, asked.back)))
  }, [shown === undefined]) // eslint-disable-line react-hooks/exhaustive-deps
  const failed = (answer: PaneActAnswer, by: PaneActHow['by'] = 'agent') => {
    if (!answer.ok) setMoved({ by, error: true, what: `${by === 'agent' ? "The agent couldn't" : "Couldn't"} show lines here: ${answer.message}` })
    return answer
  }
  usePaneActs(inPane && {
    read: () => {
      if (disk.current === undefined || !control.current) return refuse('failed', `${shownPath} hasn't loaded in pane ${pane} yet.`)
      const seen = control.current.seen()
      const unsaved = unsavedNow()
      const said = [
        `Pane ${pane} (editor): ${shownPath}, ${seen.lines} line${seen.lines === 1 ? '' : 's'}${seen.rendered ? ', shown as rendered Markdown' : ''}.`,
        `On screen: lines ${seen.first}–${seen.last}${seen.rendered ? ' (about)' : ''}.${seen.selected ? ` Selected: line${seen.selected[0] === seen.selected[1] ? ` ${seen.selected[0]}` : `s ${seen.selected[0]}–${seen.selected[1]}`}.` : ''}`,
        unsaved
          ? "Unsaved edits: what the user typed isn't saved, and isn't told; its lines may not be the file's on disk, and it can't be revealed in until they're saved."
          : 'No unsaved edits: it shows the file as it is on disk.',
      ]
      if (!unsaved) {
        const lines = disk.current.split('\n').slice(seen.first - 1, Math.min(seen.last, seen.first - 1 + READ_LINES))
        let text = lines.map((l, i) => `${String(seen.first + i).padStart(5)}| ${l}`).join('\n')
        if (text.length > READ_CHARS) text = `${text.slice(0, READ_CHARS)}\n… (cut short)`
        said.push('What it shows on screen:', text)
      }
      return { ok: true, text: said.join('\n'), rev: revOf(disk.current) }
    },
    reveal: (args: Record<string, Json>, how: PaneActHow) => {
      const line = Number(args.line)
      const to = typeof args.to === 'number' ? args.to : line
      if (!Number.isInteger(line) || line < 1) return refuse('invalid', 'reveal takes { line }, a line number from 1.')
      if (to < line) return refuse('invalid', `"to" (${to}) is before "line" (${line}).`)
      if (disk.current === undefined || !control.current) return failed(refuse('failed', `${shownPath} hasn't loaded in pane ${pane} yet.`), how.by)
      const unsaved = unsavedNow()
      const other = typeof args.path === 'string' && !samePath(thread.cwd, args.path, path) ? args.path : undefined
      if (other) {
        if (!onShowFile) return refuse('invalid', `Pane ${pane} shows ${shownPath} only.`)
        if (unsaved) return failed(refuse('dirty', `Pane ${pane} has edits to ${shownPath} not saved yet: it wasn't moved to ${other}, which would leave them. Ask the user to save them first.`), how.by)
        if (how.rev && how.rev !== revOf(disk.current)) return refuse('stale', `${shownPath} changed since you read pane ${pane} (rev now ${revOf(disk.current)}): nothing was moved.`)
        return onShowFile(other, { line, to }, how)
      }
      if (unsaved) return failed(refuse('dirty', `Pane ${pane} has edits to ${shownPath} not saved yet: its lines may not be the file's on disk, so nothing was moved. Ask the user to save, or say the place in words.`), how.by)
      if (how.rev && how.rev !== revOf(disk.current)) return refuse('stale', `${shownPath} changed since you read it (rev now ${revOf(disk.current)}): nothing was moved. Read it again for its lines.`)
      return reveal(line, to, how.by)
    },
    // The user's Go to line… (⌘⌥G): a field over the text, its line shown as the agent's reveal shows it.
    goToLine: () => { setAsking(true); return { ok: true, text: '' } },
  })

  // Where it was left, on any device (pane-resume.tsx): the line at its top, and that line's text on disk, to find it
  // again by when the file changed. Not what's typed and not saved: that stays in this window.
  const resume = usePaneResume<EditorAnchor>({
    version: 1, ready: shown !== undefined, skip: Boolean(line), legacy: path,
    scroller: () => control.current?.scroller() ?? null,
    capture: () => {
      const seen = control.current?.seen()
      if (!seen) return undefined
      const text = !unsavedNow() && disk.current !== undefined ? disk.current.split('\n')[seen.first - 1]?.trim().slice(0, 160) : undefined
      return { path, line: seen.first, ...(text ? { text } : {}) }
    },
    restore: (at, { top }) => {
      if (at.path !== path || !control.current) return { ok: true }
      // This window's own place, the file as it was: exactly there.
      const el = control.current.scroller()
      if (top !== undefined && el && lineAgain(disk.current ?? '', at).line === at.line) { holdScroll(el, top); return { ok: true } }
      const found = lineAgain(disk.current ?? '', at)
      control.current.toLine(found.line)
      return found.outcome
    },
  })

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
    // A click or a key in it is the user's: what the agent showed is left (its mark and its note).
    <div className="file-editor" onPointerDown={() => { if (moved) leave() }} onKeyDown={(event) => {
      if (moved && !moved.error) leave()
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
      {resume.note}
      {moved && moved.by === 'agent' && <PaneMoved onDone={leave} {...(moved.back && !moved.error ? { onBack: moved.back } : {})} {...(moved.error ? { error: true } : {})}>{moved.what}</PaneMoved>}
      {asking && <GoToLine lines={control.current?.seen().lines ?? 0} onGo={(from, to) => {
        setAsking(false)
        const done = inPane ? reveal(from, to, 'user') : undefined
        if (done && !done.ok) setNote({ text: done.message, error: true })
      }} onCancel={() => setAsking(false)} />}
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
              control={control} resumes={Boolean(inPane)} place={`${machine.id}/${thread.id}/${path}`} links={links} images={images} onSave={() => void save()}
              onProblem={(problem) => setNote({ text: problem, error: true })}>{children}</TextEditor>
          : <div className="file-editor__scroll" />}
      </div>
    </div>
  )
}

/** Where an editor was left: its file, the line at its top, and that line's text (trimmed) when it was saved. */
export type EditorAnchor = { path: string; line: number; text?: string }

/** How far from its line the text of an anchor is looked for, the file changed since. */
const NEAR = 2_000

/**
 * The line to go back to for `at` in `content` now: its own, where it still says what it said (or nothing was said); else
 * the nearest that does, as moved; else its own (or the last), as gone.
 */
export function lineAgain(content: string, at: Pick<EditorAnchor, 'line' | 'text'>): { line: number; outcome: ResumeOutcome } {
  const lines = content.split('\n')
  const last = Math.max(1, lines.length - (lines.at(-1) === '' ? 1 : 0))
  const line = Math.min(Math.max(1, at.line), last)
  const says = (n: number) => lines[n - 1]?.trim().slice(0, 160) === at.text
  if (at.text === undefined || says(at.line)) return { line, outcome: { ok: true } }
  for (let d = 1; d <= NEAR; d++) {
    for (const n of [at.line - d, at.line + d]) {
      if (n >= 1 && n <= lines.length && says(n)) return { line: n, outcome: { moved: `The file changed: back at line ${n} (it was ${at.line}).` } }
    }
  }
  return { line, outcome: { gone: `The file changed: line ${at.line}'s text is gone, so this is about where it was.` } }
}

/**
 * Go to line…: a field over the text for a line (`40`) or lines (`40-52`), shown as an agent's reveal shows them. Enter
 * goes, Escape or leaving it doesn't.
 */
function GoToLine({ lines, onGo, onCancel }: { lines: number; onGo(from: number, to: number): void; onCancel(): void }) {
  const [text, setText] = useState('')
  const parsed = /^\s*(\d+)\s*(?:[-–:]\s*(\d+))?\s*$/.exec(text)
  const from = parsed ? Number(parsed[1]) : undefined
  const to = parsed?.[2] ? Number(parsed[2]) : from
  const ok = from !== undefined && to !== undefined && from >= 1 && to >= from
  return (
    <div className="file-editor__goto" onKeyDown={(event) => event.stopPropagation()}>
      <input autoFocus aria-label="Go to line" placeholder={`Line (1–${lines}), or lines 10-20`} value={text}
        onChange={(event) => setText(event.target.value)} onBlur={onCancel}
        onKeyDown={(event) => {
          if (event.key === 'Escape') { event.preventDefault(); onCancel() }
          if (event.key === 'Enter' && ok) { event.preventDefault(); onGo(from, to) }
        }} />
    </div>
  )
}
