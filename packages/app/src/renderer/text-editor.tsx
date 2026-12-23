// Text to edit, wherever it's kept: CodeMirror with the app's keys, and for Markdown, three ways to show it: rendered
// (read as a message reads), live preview (as Obsidian does: rendered, its syntax back where the cursor is), or source.
// It keeps nothing itself: `value` is the text from outside, `onChange` what's typed. A new `value` from outside (the
// agent's edit, a file changed on disk) goes in as the least change that makes it, so the cursor stays put, and flashes
// as it arrives. The editor pane's FileEditor is this plus a file; a space's notes page is this plus its own store.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { history, historyKeymap, redo, standardKeymap, undo } from '@codemirror/commands'
import { markdown as markdownSupport, markdownLanguage } from '@codemirror/lang-markdown'
import { foldGutter, HighlightStyle, LanguageDescription, syntaxHighlighting } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { Annotation, Compartment, EditorState, StateEffect, StateField, type Extension } from '@codemirror/state'
import { Decoration, drawSelection, EditorView, type DecorationSet, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, placeholder as placeholderText } from '@codemirror/view'
import { closeSearchPanel, findNext, findPrevious, openSearchPanel } from '@codemirror/search'
import { tags } from '@lezer/highlight'
import type { LinkWhere } from './extension-api.ts'
import { useRegistry } from './registry.tsx'
import { linkHandler } from './lookups.ts'
import { Images, Markdown, type ImagesIn } from './Markdown.tsx'
import { follow, LinkPlace } from './links.tsx'
import { codeHighlight } from './code-highlight.ts'
import { linkAt, livePreview } from './live-markdown.ts'
import { markdownFormattingKeymap } from './markdown-commands.ts'
import { arrivals } from './arrivals.ts'
import { useAppDark } from './appearance.ts'
import { usePaneScroll } from './pane-scroll.ts'
import { holdScroll } from './pane-resume.tsx'

/** How Markdown shows: read, as a message is; in live preview; or as source. */
export type TextMode = 'rendered' | 'live' | 'source'
/** The ways Markdown shows, in the order offered, each with its label (for a toggle of one's own). */
export const TEXT_MODES: { mode: TextMode; label: string }[] = [{ mode: 'rendered', label: 'Rendered' }, { mode: 'live', label: 'Live' }, { mode: 'source', label: 'Source' }]

/** What a `TextEditor` shows and how: its text from outside, what's typed, how Markdown shows, where it was left. */
export type TextEditorProps = {
  /** The text, as it is outside (on disk, in a store): shown, and taken in again whenever it changes. */
  value: string
  /** What's typed: the whole text after each change. Not called for `value` taken in. */
  onChange?(text: string): void
  /** Bump to take `value` in again though it's the same string as before (back to theirs after typing over it). */
  revision?: number
  /** Markdown (its modes), or not: source with line numbers. Default: by `path`'s name, else Markdown. */
  markdown?: boolean
  /** How Markdown shows; default live preview. */
  mode?: TextMode
  /** A file name, for the language a non-Markdown text is in. */
  path?: string
  /** A line to show, with the cursor at its start: on opening, and whenever it changes. */
  line?: number
  /** Where it was left (cursor and scroll) is kept under this key while the window lives, and found again on opening. */
  place?: string
  /** Its links, followed by the link handlers as a message's are: where they're from. */
  links?: LinkWhere
  /** Its images, read from where it is. */
  images?: ImagesIn
  /** ⌘S. */
  onSave?(): void
  /** Following a link failed: why. */
  onProblem?(problem: string): void
  /** Shown while it's empty. */
  placeholder?: string
  /** Read, not edited (the text gone from where it was kept, say): `value` still goes in. */
  readOnly?: boolean
  /** Below the text, scrolling with it: a note's backlinks, say. */
  children?: ReactNode
  /**
   * What's selected, as the user changes it (selecting, typing): its first and last lines (1-based) and its text; none
   * once nothing is. `outside`: the text changed under it from outside (the agent's edit, the file again from disk).
   */
  onSelection?(selection: { from: number; to: number; text: string } | undefined, outside?: boolean): void
  /** Set to what moves it from outside (`TextControl`) while it's drawn: lines shown and marked, what's on screen. */
  control?: RefObject<TextControl | null>
  /** Its place is kept by its pane, as a line (pane-resume.tsx): not as a scroll in pixels. */
  resumes?: boolean
}

/**
 * What moves a `TextEditor` from outside (an agent's reveal, the user's Go to line): neither the cursor nor the keyboard,
 * only its scroll, and a mark on lines.
 */
export type TextControl = {
  /** Lines `from`–`to` (1-based, kept in the text) in the middle of its scroll (or from their start, when taller), marked. Rendered Markdown: about as far through it. */
  reveal(from: number, to: number): void
  /** The mark off. */
  unmark(): void
  /** What's on screen: its lines, the first and last shown (about, when rendered), what's selected; `rendered`: shown as Markdown. */
  seen(): { lines: number; first: number; last: number; selected?: [number, number]; rendered: boolean }
  /** How far it's scrolled, to go back to (`scrollTo`). */
  scrollTop(): number
  scrollTo(top: number): void
  /** Line `line` (1-based, kept in the text) at the top of its scroll, unmarked: where it was left. Rendered: about. */
  toLine(line: number): void
  /** What scrolls. */
  scroller(): HTMLElement | null
}

/** Lines marked from outside (`TextControl.reveal`), until they're taken off. */
const setRevealed = StateEffect.define<{ from: number; to: number } | null>()
const revealedLine = Decoration.line({ class: 'cm-revealed' })
const revealed = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    let next = marks.map(tr.changes)
    for (const effect of tr.effects) {
      if (!effect.is(setRevealed)) continue
      if (!effect.value) { next = Decoration.none; continue }
      const lines = []
      for (let n = effect.value.from; n <= effect.value.to; n++) lines.push(revealedLine.range(tr.state.doc.line(n).from))
      next = Decoration.set(lines)
    }
    return next
  },
  provide: (field) => EditorView.decorations.from(field),
})

/** Lines `from`–`to` in the middle of `scroller` (from their start, when taller than it), by the editor's own measure. */
function centerLines(view: EditorView, from: number, to: number, scroller: HTMLElement) {
  const place = () => {
    const doc = view.state.doc
    const top = view.lineBlockAt(doc.line(from).from).top
    const bottom = view.lineBlockAt(doc.line(to).from).bottom
    const offset = view.documentTop - scroller.getBoundingClientRect().top + scroller.scrollTop
    const height = bottom - top
    scroller.scrollTop = offset + top - (height < scroller.clientHeight ? (scroller.clientHeight - height) / 2 : 24)
  }
  place()
  // Again once the lines around are measured (the editor guesses the height of those it hasn't drawn).
  requestAnimationFrame(() => { place(); requestAnimationFrame(place) })
}

/** Where each text's cursor was left, by `place`, for as long as the window lives. */
const cursors = new Map<string, { anchor: number; head: number }>()
/**
 * The editor's keys: typing's own (moving, selecting, deleting, Enter, select all, macOS's Ctrl ones), undo and redo,
 * and find. Not CodeMirror's other defaults (⌘/ comment, ⌘L select line, ⌘I, ⌘[ ⌘], ⌥↑ ⌥↓, ⌘U ⌘⇧U undo and redo a
 * selection, …): those keys are the app's, and an editor with the focus would otherwise keep them from it. Nor the Ctrl
 * ones the app binds (⌃D scrolls, ⌃O lists links, ⌃T goes to the threads): pressed in an editor, they'd do both.
 */
const APP_CTRL_KEYS = new Set(['Ctrl-d', 'Ctrl-o', 'Ctrl-t'])
const EDITING_KEYS = [
  ...standardKeymap.filter((binding) => !binding.mac || !APP_CTRL_KEYS.has(binding.mac)), ...historyKeymap.filter((binding) => binding.run === undo || binding.run === redo),
  { key: 'Mod-f', run: openSearchPanel, scope: 'editor search-panel' },
  { key: 'Mod-g', run: findNext, shift: findPrevious, scope: 'editor search-panel', preventDefault: true },
  { key: 'Escape', run: closeSearchPanel, scope: 'editor search-panel' },
]

/** A change taken in from outside, not typed: not told to `onChange`. */
const fromOutside = Annotation.define<boolean>()

/** In live preview the syntax is quiet when shown, and code is monospace; the rest is the preview's own styling. */
const liveHighlight = HighlightStyle.define([
  { tag: tags.processingInstruction, color: 'var(--superego-faint)' },
  { tag: [tags.url, tags.labelName], color: 'var(--superego-muted)' },
  { tag: tags.monospace, fontFamily: 'var(--superego-mono)', fontSize: '0.92em' },
  { tag: tags.meta, color: 'var(--superego-muted)' },
])

/** The language by a file's name (or none): loaded on demand, as most texts need only one. */
const languageOf = (path: string) => LanguageDescription.matchFilename(languages, path.split('/').at(-1) ?? path)

/** Whether a file of this name is Markdown. */
export const isMarkdownPath = (path: string) => /\.(md|markdown|mdx)$/i.test(path)

/** `current` made `next` by only the part that differs, so the cursor stays put. */
export function minimalChange(current: string, next: string) {
  let start = 0
  while (start < current.length && start < next.length && current[start] === next[start]) start++
  let end = 0
  while (end < current.length - start && end < next.length - start && current[current.length - 1 - end] === next[next.length - 1 - end]) end++
  return { from: start, to: current.length - end, insert: next.slice(start, next.length - end) }
}

/**
 * The cursor at the start of `line` (1-based, kept in the text), and the line in the middle of `scroller` (the
 * editor's own scroll, around it), once the text is laid out.
 */
function goToLine(view: EditorView, line: number, scroller: HTMLElement | null) {
  const at = view.state.doc.line(Math.min(Math.max(1, line), view.state.doc.lines)).from
  view.dispatch({ selection: { anchor: at } })
  const center = () => {
    const coords = view.coordsAtPos(at)
    if (!coords || !scroller) return
    const box = scroller.getBoundingClientRect()
    scroller.scrollTop += coords.top - box.top - box.height / 2
  }
  requestAnimationFrame(() => { center(); requestAnimationFrame(center) })
}

/** What's selected in `state`: its main range's lines and text; none for a bare cursor. */
export function selectionOf(state: EditorState): { from: number; to: number; text: string } | undefined {
  const range = state.selection.main
  if (range.empty) return undefined
  const end = state.doc.lineAt(range.to)
  // Whole lines selected to the start of the next: the next isn't in it.
  const to = end.from === range.to && range.to > range.from ? end.number - 1 : end.number
  return { from: state.doc.lineAt(range.from).number, to: Math.max(to, state.doc.lineAt(range.from).number), text: state.sliceDoc(range.from, range.to) }
}

/** Text to edit (see the top of this file). */
export function TextEditor({
  value, onChange, revision = 0, markdown, mode = 'live', path, line, place, links = {}, images, onSave, onProblem, placeholder, readOnly = false, children, onSelection, control, resumes = false,
}: TextEditorProps) {
  const isMarkdown = markdown ?? (path ? isMarkdownPath(path) : true)
  /** The editor in live preview: shown, or kept behind the rendered text. */
  const live = isMarkdown && mode !== 'source'
  const rendered = isMarkdown && mode === 'rendered'
  /** The text rendered: the editor's, as it changes. */
  const [text, setText] = useState(value)
  const host = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView>(undefined)
  const modeSlot = useRef(new Compartment())
  const languageSlot = useRef(new Compartment())
  const darkSlot = useRef(new Compartment())
  const readOnlySlot = useRef(new Compartment())
  const readOnlyOf = (on: boolean) => [EditorState.readOnly.of(on), EditorView.editable.of(!on)]
  const registry = useRegistry()
  // What its callbacks are now, for the editor made once.
  const latest = useRef({ onChange, onSave, onProblem, links, place, onSelection })
  latest.current = { onChange, onSave, onProblem, links, place, onSelection }
  // What was last taken in from outside: a `value` (and `revision`) seen already isn't taken in again.
  const taken = useRef({ value, revision })

  const modeExtensions = (liveMode: boolean): Extension => liveMode
    ? [markdownSupport({ base: markdownLanguage, codeLanguages: languages }), livePreview(), syntaxHighlighting(liveHighlight), syntaxHighlighting(codeHighlight), EditorView.editorAttributes.of({ class: 'is-live' })]
    : [lineNumbers(), highlightActiveLineGutter(), foldGutter(), highlightActiveLine(), syntaxHighlighting(codeHighlight), ...(isMarkdown ? [markdownSupport({ base: markdownLanguage, codeLanguages: languages })] : [])]
  // Light or dark as the window is, for CodeMirror's own styles (the active line and its number, the cursor, the
  // selection, the search panel): told, or it draws its light ones whatever the window.
  const dark = useAppDark()
  const darkRef = useRef(dark)
  darkRef.current = dark
  useEffect(() => { view.current?.dispatch({ effects: darkSlot.current.reconfigure(EditorView.darkTheme.of(dark)) }) }, [dark])

  // A link in live preview (a click on it, or ⌘-click while it's being edited; ⌘: beside), followed by its handler, as
  // in rendered text; one none claims, in the browser.
  const open = (href: string, beside: boolean) => {
    const where = latest.current.links
    const handler = linkHandler(registry, href, 'link', where)
    if (!handler) return void (/^[a-z][\w+.-]*:/i.test(href) && window.open(href, '_blank', 'noopener,noreferrer'))
    void follow(handler, href, 'link', where, beside).then((problem) => { if (problem) latest.current.onProblem?.(`${href}: ${problem}`) })
  }
  const openRef = useRef(open)
  openRef.current = open

  // The editor, made once.
  useEffect(() => {
    if (!host.current) return
    let alive = true
    const editor = view.current = new EditorView({
      parent: host.current,
      doc: value,
      extensions: [
        keymap.of([
          { key: 'Mod-s', run: () => { latest.current.onSave?.(); return true }, preventDefault: true },
          ...(isMarkdown ? markdownFormattingKeymap : []),
          ...EDITING_KEYS,
        ]),
        highlightSpecialChars(), history(), drawSelection(), syntaxHighlighting(codeHighlight, { fallback: true }),
        EditorView.lineWrapping,
        ...(placeholder ? [placeholderText(placeholder)] : []),
        modeSlot.current.of(modeExtensions(live)),
        languageSlot.current.of([]),
        darkSlot.current.of(EditorView.darkTheme.of(darkRef.current)),
        readOnlySlot.current.of(readOnlyOf(readOnly)),
        // What comes in from outside (the agent's edit, say) flashes as it arrives.
        arrivals(fromOutside),
        revealed,
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return
          const now = update.state.doc.toString()
          setText(now)
          if (update.transactions.every((t) => t.annotation(fromOutside))) return
          latest.current.onChange?.(now)
        }),
        // What's selected, told as it changes; and when an edit from outside moved the text under it.
        EditorView.updateListener.of((update) => {
          if (!update.selectionSet && !update.docChanged) return
          const outside = update.transactions.every((t) => t.annotation(fromOutside))
          latest.current.onSelection?.(selectionOf(update.state), outside)
        }),
        // The cursor, kept for when it opens again.
        EditorView.updateListener.of((update) => {
          const key = latest.current.place
          if (!update.selectionSet || !key) return
          const { anchor, head } = update.state.selection.main
          cursors.set(key, { anchor, head })
        }),
        EditorView.domEventHandlers({
          mousedown(event) {
            const hit = event.button === 0 ? linkAt(event.target) : undefined
            if (!hit || (hit.raw && !(event.metaKey || event.ctrlKey))) return false
            event.preventDefault()
            openRef.current(hit.href, event.metaKey || event.ctrlKey)
            return true
          },
        }),
      ],
    })
    const language = isMarkdown || !path ? undefined : languageOf(path)
    if (language) void language.load().then((support) => {
      if (alive && view.current) view.current.dispatch({ effects: languageSlot.current.reconfigure(support) })
    }, (error: Error) => console.error(`Loading the ${language.name} language`, error))
    // At the line asked for; else back where the cursor was left (scroll is restored by usePaneScroll).
    const was = place ? cursors.get(place) : undefined
    if (line) goToLine(editor, line, scroller.current)
    else if (was) {
      const length = editor.state.doc.length
      editor.dispatch({ selection: { anchor: Math.min(was.anchor, length), head: Math.min(was.head, length) } })
    }
    return () => {
      alive = false
      const key = latest.current.place
      if (key) {
        const { anchor, head } = editor.state.selection.main
        cursors.set(key, { anchor, head })
      }
      editor.destroy()
      view.current = undefined
    }
  }, [])

  // Moved from outside: its scroll and a mark, never its cursor or the keyboard.
  const renderedRef = useRef(rendered)
  renderedRef.current = rendered
  useEffect(() => {
    if (!control) return
    control.current = {
      reveal(from, to) {
        const editor = view.current
        const el = scroller.current
        if (!editor || !el) return
        const lines = editor.state.doc.lines
        const a = Math.min(Math.max(1, from), lines)
        const b = Math.min(Math.max(a, to), lines)
        editor.dispatch({ effects: setRevealed.of({ from: a, to: b }) })
        if (renderedRef.current) el.scrollTop = Math.max(0, (a - 1) / lines * el.scrollHeight - el.clientHeight / 3)
        else centerLines(editor, a, b, el)
      },
      unmark() { view.current?.dispatch({ effects: setRevealed.of(null) }) },
      seen() {
        const editor = view.current
        const el = scroller.current
        const lines = editor?.state.doc.lines ?? 0
        if (!editor || !el) return { lines, first: 1, last: lines, rendered: renderedRef.current }
        const picked = selectionOf(editor.state)
        const selected: [number, number] | undefined = picked && [picked.from, picked.to]
        if (renderedRef.current) {
          const through = (top: number) => Math.min(lines, Math.max(1, Math.round(top / Math.max(1, el.scrollHeight) * lines)))
          return { lines, first: through(el.scrollTop), last: through(el.scrollTop + el.clientHeight), ...(selected ? { selected } : {}), rendered: true }
        }
        const top = el.getBoundingClientRect().top - editor.documentTop
        const at = (height: number) => editor.state.doc.lineAt(editor.lineBlockAtHeight(Math.min(Math.max(0, height), editor.contentHeight - 1)).from).number
        return { lines, first: at(top), last: at(top + el.clientHeight - 1), ...(selected ? { selected } : {}), rendered: false }
      },
      scrollTop: () => scroller.current?.scrollTop ?? 0,
      scrollTo(top) { if (scroller.current) scroller.current.scrollTop = top },
      toLine(line) {
        const editor = view.current
        const el = scroller.current
        if (!editor || !el) return
        const lines = editor.state.doc.lines
        const at = Math.min(Math.max(1, line), lines)
        if (renderedRef.current) { el.scrollTop = Math.max(0, (at - 1) / lines * el.scrollHeight); return }
        const place = () => {
          const top = editor.lineBlockAt(editor.state.doc.line(at).from).top
          el.scrollTop = editor.documentTop - el.getBoundingClientRect().top + el.scrollTop + top
        }
        // Again as the lines around are measured (the editor guesses the height of those it hasn't drawn), until it
        // holds.
        holdScroll(el, () => { if (view.current) place() })
      },
      scroller: () => scroller.current,
    }
    return () => { control.current = null }
  }, [control])

  // `value` from outside, when it's new: as the least change, so the cursor stays put.
  useEffect(() => {
    const editor = view.current
    if (!editor || (taken.current.value === value && taken.current.revision === revision)) return
    taken.current = { value, revision }
    const mine = editor.state.doc.toString()
    if (mine !== value) editor.dispatch({ changes: minimalChange(mine, value), annotations: fromOutside.of(true) })
  }, [value, revision])

  useEffect(() => { view.current?.dispatch({ effects: readOnlySlot.current.reconfigure(readOnlyOf(readOnly)) }) }, [readOnly])

  // Asked for another line.
  useEffect(() => { if (line && view.current) goToLine(view.current, line, scroller.current) }, [line])

  // Live preview or source, without losing the cursor or undo.
  useEffect(() => { view.current?.dispatch({ effects: modeSlot.current.reconfigure(modeExtensions(live)) }) }, [live])

  // Rendered or the editor, each scrolled as far through the text as the other was. The editor stays as it was, only
  // hidden: its cursor, undo and search. Skip initial mount so it doesn't clobber restored scroll position.
  const through = useRef(0)
  const wasRendered = useRef(rendered)
  const setScroller = usePaneScroll<HTMLDivElement>({
    ref: scroller,
    ...(path ? { sub: path } : {}),
    ...(place ? { key: place } : {}),
    restore: !line,
    off: resumes,
    onRestore: (el) => { through.current = el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight) },
  })
  useLayoutEffect(() => {
    if (wasRendered.current === rendered) return
    wasRendered.current = rendered
    const el = scroller.current
    if (!el) return
    const at = through.current
    let set = 0
    const scroll = () => { el.scrollTop = at * (el.scrollHeight - el.clientHeight); set = el.scrollTop }
    scroll()
    // Again once the editor has measured itself, shown: unless it's been scrolled since (a frame can be long in coming,
    // in a window out of sight), when where it was scrolled to stands.
    const frame = requestAnimationFrame(() => { if (el.scrollTop === set) scroll() })
    return () => cancelAnimationFrame(frame)
  }, [rendered])

  return (
    <div className={`file-editor__scroll text-editor text-editor--${rendered ? 'rendered' : live ? 'live' : 'source'}`} ref={setScroller}
      onScroll={(e) => {
        const el = e.currentTarget
        through.current = el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight)
      }}>
      <div className="file-editor__host" ref={host} hidden={rendered} />
      {rendered && (
        <div className="file-editor__rendered" tabIndex={-1}>
          <LinkPlace.Provider value={links}>
            <Images.Provider value={images}>
              <Markdown text={text} html />
            </Images.Provider>
          </LinkPlace.Provider>
        </div>
      )}
      {children && <div className="file-editor__after">{children}</div>}
    </div>
  )
}
