// The box a message is written in, wherever it goes: a thread's composer (composer-view.tsx) and the New thread
// dialog's prompt. What's typed (the caller keeps it), files to go with it (picked, dropped on it or pasted into it; dropped
// with ⌥ held, their paths typed instead: dropped-paths.ts),
// completions extensions offer for the word at the caret (`$co` → a skill, see composer.ts), and one button at its end.
// Under it, Attach at the left, then what the caller adds beside it, and at the right. On a phone, as Messages has it: Attach a + at the
// box's leading edge instead, the box a capsule.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import type { Attachment, PaneSelection } from '@superegotools/protocol'
import { ArrowUpIcon, Button, FileIcon, HoverCard, IconButton, PaperclipIcon, PlusIcon, shortcutAttributes, TextArea } from '@superegotools/ui'
import type { HeldItem } from './composer-items.ts'
import { TargetChip } from './pane-reference.tsx'
import { keyLabel } from './keys.ts'
import { useRegistry, useRegistryVersion } from './registry.tsx'
import { completionsIn } from './lookups.ts'
import { sayFailure } from './sidebar/state.ts'
import { awaitingDrop, usePromptDrop } from './sidebar/drop.ts'
import { readAttachment } from './attachments.ts'
import { insertWords, sortDrop } from './dropped-paths.ts'
import { askFor, complete, completing, menuFor, type Completion, type ComposerWhere, type Offered } from './composer.ts'
import { useNarrow } from './media.ts'

/** A number for each provider, to tell when the providers completing a word change. */
const ids = new WeakMap<object, number>()
let lastId = 0
const idOf = (provider: object) => {
  if (!ids.has(provider)) ids.set(provider, ++lastId)
  return ids.get(provider)!
}

const COMPLETIONS_GAP = 8
const COMPLETIONS_EDGE = 8

/**
 * Vertical room available for the completions menu, clear of fixed mobile header/tabs and the visible viewport
 * (above the on-screen keyboard). Measured live so resizing, keyboard height changes, attachments and multiline
 * input never push the menu behind the top bar or past the viewport's edge.
 */
export function availableCompletionsHeight(box: HTMLElement, menu: HTMLElement): number {
  const boxRect = box.getBoundingClientRect()
  const downward = getComputedStyle(menu).getPropertyValue('--completions-direction').trim() === 'down'
  const rootVvh = parseFloat(document.documentElement.style.getPropertyValue('--superego-viewport-height'))
  const vv = window.visualViewport
  const viewportHeight = Number.isFinite(rootVvh) && rootVvh > 0
    ? rootVvh
    : vv ? Math.round(vv.height * vv.scale) : window.innerHeight
  const container = box.closest<HTMLElement>('.superego-dialog__body, .thread, .thread-draft, .panes__column, .app__main')
  const containerRect = container?.getBoundingClientRect()

  if (downward) {
    const bottomLimit = containerRect ? Math.min(viewportHeight, containerRect.bottom) : viewportHeight
    return Math.max(0, Math.floor(bottomLimit - COMPLETIONS_EDGE - (boxRect.bottom + COMPLETIONS_GAP)))
  }

  let topLimit = containerRect ? Math.max(0, containerRect.top) : 0
  if (!box.closest('.superego-dialog')) {
    const app = box.closest('.app')
    if (app?.classList.contains('is-narrow')) {
      for (const chrome of app.querySelectorAll<HTMLElement>('.app__mobilebar, .strip--narrow')) {
        const rect = chrome.getBoundingClientRect()
        if (rect.height > 0) topLimit = Math.max(topLimit, rect.bottom)
      }
    }
  }
  return Math.max(0, Math.floor(boxRect.top - COMPLETIONS_GAP - (topLimit + COMPLETIONS_EDGE)))
}

// Start reads concurrently, but publish batches in drop order. The ref closes the gate
// synchronously; the rendered flag keeps it closed until the files render with it.
export function useAttachmentReads(target?: string) {
  const current = useRef<{ controller: AbortController; tail: Promise<void> } | null>(null)
  const [pending, setPending] = useState(false)
  const cancel = () => {
    const queue = current.current
    if (!queue) return
    current.current = null
    queue.controller.abort()
    setPending(false)
    sayFailure('Attachments', 'Couldn’t attach files', new Error('The destination changed while reading the files'))
  }
  const enqueue = (files: File[], add: (files: Attachment[]) => void, fail: (message: string) => void) => {
    const queue = current.current ??= { controller: new AbortController(), tail: Promise.resolve() }
    setPending(true)
    const batch = Promise.allSettled(files.map((file) => readAttachment(file, queue.controller.signal)))
    const done = queue.tail.then(async () => {
      const results = await batch
      if (current.current !== queue) return
      const read: Attachment[] = []
      for (const result of results) {
        if (result.status === 'fulfilled') read.push(result.value)
        else {
          console.error('Couldn’t attach file', result.reason)
          fail(result.reason instanceof Error ? result.reason.message : String(result.reason))
        }
      }
      if (read.length) add(read)
      if (queue.tail === done) {
        current.current = null
        setPending(false)
      }
    })
    queue.tail = done
  }
  return { target, pending, cancel, enqueue, blocked: () => pending || !!current.current || (target !== undefined && awaitingDrop(target)) }
}

export type ComposerBoxProps = {
  reads: ReturnType<typeof useAttachmentReads>
  where: ComposerWhere
  /** On the outermost element, which files are dropped on: `dock` under a thread. */
  className: string
  text: string
  setText(text: string | ((typed: string) => string)): void
  files: Attachment[]
  setFiles(files: Attachment[] | ((was: Attachment[]) => Attachment[])): void
  /** What panes put in it to go with the message (composer-items.ts), a chip each after the files; and taking one off. */
  items?: readonly HeldItem[]
  onRemoveItem?(id: string): void
  /** Lines selected beside the thread, to go with the message (pane-target.ts): a chip after the rest, to take off. */
  target?: { selection: PaneSelection; onRemove(): void }
  /** Whether it takes files and completes words now (not while something above claims what's typed). */
  open?: boolean
  disabled?: boolean
  placeholder: string
  /** Over the box, in it: what went wrong (sending, reading a file), with what fixes it. */
  error?: ReactNode
  /** A file that couldn't be read. */
  onError(message: string): void
  /** Keys the completions' menu didn't take. */
  onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void
  /** Send `text`, as a command taken from the menu (`Completion.submit`) asks; without it, a command is only put in. */
  onSubmit?(text: string): void
  inputRef: Ref<HTMLTextAreaElement>
  /** At the box's end: Send, say. */
  action?: ReactNode
  /** Drawn over the textarea inside `.composer` (e.g. Variant A dictation spectrum), hiding the textarea without layout jump. */
  overlay?: ReactNode
  /** Under the box: Attach, `start` beside it and `end` at the right; none, no footer. */
  footer?: { start?: ReactNode; end?: ReactNode } | false
  /** Above the box, inside what files are dropped on. */
  children?: ReactNode
  'aria-label'?: string
  autoFocus?: boolean
  /** The shortcut that focuses it (⌃I under a thread), as its label: for the hotkey hints and assistive tech. */
  shortcut?: string | undefined
}

export function ComposerBox({ reads, where, className, text, setText, files, setFiles, items = [], onRemoveItem, target, open = true, disabled, placeholder, error, onError, onKeyDown, onSubmit, inputRef, action, overlay, footer = {}, children, autoFocus, shortcut, ...aria }: ComposerBoxProps) {
  const registry = useRegistry()
  const input = useRef<HTMLTextAreaElement | null>(null)
  const setInput = (node: HTMLTextAreaElement | null) => {
    input.current = node
    if (typeof inputRef === 'function') inputRef(node)
    else if (inputRef) (inputRef as { current: HTMLTextAreaElement | null }).current = node
  }
  const [dragging, setDragging] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const narrow = useNarrow()
  useLayoutEffect(() => reads.cancel, [reads.target, where.machine.id, where.machine.machine?.id, where.cwd, open, disabled])
  const attach = (list: FileList | File[]) => reads.enqueue([...list], (read) => setFiles((was) => [...was, ...read]), onError)
  usePromptDrop(reads.target, input, open && !disabled, setText, attach)
  /** Files dropped on it: attached, or with ⌥ held, their paths typed in place of what's selected (where it has them). */
  const drop = (list: FileList, typePaths: boolean) => {
    const { paths, attach: rest } = sortDrop([...list], typePaths, window.superego.pathForFile)
    if (paths.length) {
      const box = input.current
      const at = box ? [box.selectionStart, box.selectionEnd] : [text.length, text.length]
      const next = insertWords(text, at[0]!, at[1]!, paths)
      setText(next.text)
      requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(next.caret, next.caret); setCaret(next.caret) })
    }
    if (rest.length) attach(rest)
  }

  // Completing a word as it's typed, as extensions offer: ↑↓ pick, ⇥ or ⏎ takes one (⏎ runs a command), esc leaves the
  // word as typed.
  useRegistryVersion(registry)
  const [caret, setCaret] = useState(0)
  // Wherever the text came from (typed, filled in, sent and emptied), the caret is where the box has it now.
  useLayoutEffect(() => { if (input.current) setCaret(input.current.selectionStart) }, [text])
  const [pick, setPick] = useState(0)
  const [dismissed, setDismissed] = useState<number>()
  const { machine, thread, cwd } = where
  const found = open ? completing(completionsIn(registry, thread ? { machine: machine.id, thread } : { machine: machine.id }), text, caret) : []
  const word = found[0]?.word
  // What the providers offered for the word, kept while they're asked again as the word grows (see menuFor).
  const [offered, setOffered] = useState<Offered>()
  useEffect(() => {
    if (!found.length) return setOffered(undefined)
    return askFor(found, where, setOffered)
  }, [JSON.stringify(found.map((f) => [idOf(f.provider), f.word])), machine.id, thread?.id, thread?.archived, thread?.hidden, cwd])
  const menu = menuFor(found, offered, dismissed)
  // The item the user moved to (↑↓, the pointer) for the word as typed now: kept picked as late items come in around
  // it, so the menu doesn't move under them. Typing on picks the first again.
  const moved = useRef<string | undefined>(undefined)
  useEffect(() => { setPick(0); moved.current = undefined }, [word?.query, word?.start])
  useEffect(() => {
    if (!menu) return
    const at = moved.current === undefined ? 0 : menu.findIndex((item) => item.insert === moved.current)
    setPick((was) => at >= 0 ? at : Math.min(was, menu.length - 1))
  }, [offered])
  // The picked item in sight, in a menu longer than it shows, and the menu itself capped to the space between the box
  // and the visible top/bottom (below a phone's fixed bar/tabs and above the keyboard).
  const dockBox = useRef<HTMLDivElement>(null)
  const menuBox = useRef<HTMLDivElement>(null)
  const hasMenu = Boolean(menu)
  useLayoutEffect(() => {
    const box = dockBox.current, node = menuBox.current
    if (!hasMenu || !box || !node) return
    const sync = () => {
      node.style.setProperty('--completions-max-height', `${availableCompletionsHeight(box, node)}px`)
      node.querySelector('.completions__item.is-active')?.scrollIntoView?.({ block: 'nearest' })
    }
    sync()
    const watch = new ResizeObserver(sync)
    watch.observe(box)
    const app = box.closest<HTMLElement>('.app')
    if (app) {
      watch.observe(app)
      for (const chrome of app.querySelectorAll<HTMLElement>('.app__mobilebar, .strip--narrow')) watch.observe(chrome)
    }
    const vv = window.visualViewport
    vv?.addEventListener('resize', sync)
    vv?.addEventListener('scroll', sync)
    window.addEventListener('resize', sync)
    return () => {
      watch.disconnect()
      vv?.removeEventListener('resize', sync)
      vv?.removeEventListener('scroll', sync)
      window.removeEventListener('resize', sync)
      node.style.removeProperty('--completions-max-height')
    }
  }, [hasMenu, narrow])
  useLayoutEffect(() => {
    const box = dockBox.current, node = menuBox.current
    if (box && node) node.style.setProperty('--completions-max-height', `${availableCompletionsHeight(box, node)}px`)
    node?.querySelector('.completions__item.is-active')?.scrollIntoView?.({ block: 'nearest' })
  }, [pick, menu, text, files.length, items.length, Boolean(error)])
  const choose = (index: number) => { setPick(index); moved.current = menu?.[index]?.insert }
  useEffect(() => { if (!word) setDismissed(undefined) }, [word === undefined])
  /** Put `item` in place of the word; `run`, a command (`submit`) is sent as it's taken. */
  const take = (item: Completion, run = false) => {
    if (!word) return
    const next = complete(text, caret, word.start, item.insert)
    if (run && item.submit && onSubmit) { setDismissed(undefined); onSubmit(next.text); return }
    setText(next.text)
    requestAnimationFrame(() => { input.current?.setSelectionRange(next.caret, next.caret); input.current?.focus(); setCaret(next.caret) })
  }
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && event.repeat && !event.shiftKey) { event.preventDefault(); event.stopPropagation(); return }
    if (menu && word && !event.metaKey && !event.altKey && !event.ctrlKey) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        choose((pick + (event.key === 'ArrowDown' ? 1 : -1) + menu.length) % menu.length)
        return
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) { event.preventDefault(); take(menu[pick] ?? menu[0]!, event.key === 'Enter'); return }
      // Only the menu closes: not a dialog the box is in.
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setDismissed(word.start); return }
    }
    onKeyDown(event)
  }

  // The action pinned in the box's bottom-right corner, over the words: they keep clear of it by its size (the textarea's
  // right padding, and its scrollbar stopping above it), so the scrollbar runs down the box's edge, not beside the action.
  const composer = useRef<HTMLDivElement>(null)
  const actionBox = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = composer.current, node = actionBox.current
    if (!box || !node) return
    const measure = () => {
      box.style.setProperty('--composer-action-width', `${node.offsetWidth}px`)
      box.style.setProperty('--composer-action-height', `${node.offsetHeight}px`)
    }
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(node)
    return () => {
      watch.disconnect()
      box.style.removeProperty('--composer-action-width')
      box.style.removeProperty('--composer-action-height')
    }
  }, [Boolean(action)])

  // The box: the words, what goes with them, and the one button at their end.
  const box = (
    <div className="dock__box" ref={dockBox}>
      {(files.length > 0 || items.length > 0 || target || reads.pending) && open && (
        <div className="composer__files">
          {files.map((file, index) => (
            <span key={`${file.name}-${index}`} className="attachment">
              {file.mimeType.startsWith('image/') ? <img src={`data:${file.mimeType};base64,${file.data}`} alt="" /> : <span className="attachment__icon"><FileIcon size={14} aria-hidden /></span>}
              <span className="attachment__name">{file.name}</span>
              <button type="button" className="attachment__remove" aria-label={`Remove ${file.name}`} onClick={() => setFiles((was) => was.filter((_, i) => i !== index))}>×</button>
            </span>
          ))}
          {reads.pending && <span className="composer__reading" role="status"><PaperclipIcon size={14} aria-hidden />Reading files…</span>}
          {items.map((item) => <ItemChip key={item.id} item={item} onRemove={() => onRemoveItem?.(item.id)} />)}
          {target && <TargetChip selection={target.selection} onRemove={target.onRemove} />}
        </div>
      )}
      {error && <div className="composer__error">{error}</div>}
      {menu && (
        <div className="completions" role="listbox" aria-label={offered!.title} ref={menuBox}>
          {menu.map((item, index) => (
            <div key={`${item.label}-${index}`} role="option" aria-selected={index === pick} className={`completions__item ${index === pick ? 'is-active' : ''}`}
              onMouseEnter={() => choose(index)} onMouseDown={(e) => { e.preventDefault(); take(item, true) }}>
              {item.icon && <span className="completions__icon" aria-hidden>{item.icon}</span>}
              <span className="completions__label">{item.label}</span>
              {item.detail && <span className="completions__detail">{item.detail}</span>}
              {item.end && <span className="completions__end">{item.end}</span>}
            </div>
          ))}
        </div>
      )}
      <div className={`composer ${overlay ? 'has-overlay' : ''}`} ref={composer}>
        <TextArea ref={setInput} {...shortcutAttributes(shortcut)} rows={1} value={text} disabled={disabled} aria-label={aria['aria-label']} autoFocus={autoFocus} autoComplete="off"
          onChange={(e) => setText(e.target.value)} onKeyDown={keyDown} onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onPaste={(e) => { if (open && !disabled && e.clipboardData.files.length) { e.preventDefault(); attach(e.clipboardData.files) } }}
          placeholder={placeholder} />
        {overlay && <div className="composer__overlay">{overlay}</div>}
        {action && <div className="composer__action" ref={actionBox}>{action}</div>}
      </div>
    </div>
  )

  return (
    <div className={`composer-box ${className} ${dragging ? 'is-dropping' : ''}`}
      onDragOver={(e) => { if (open && !disabled && e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setDragging(true) } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false) }}
      onDrop={(e) => { setDragging(false); if (open && !disabled && e.dataTransfer.files.length) { e.preventDefault(); drop(e.dataTransfer.files, e.altKey) } }}>
      {children}
      {narrow
        ? (
          <div className="dock__row">
            {open && footer && <IconButton label="Attach" className="composer__plus" disabled={disabled} onClick={() => picker.current?.click()}><PlusIcon size={20} aria-hidden /></IconButton>}
            {box}
          </div>
        )
        : box}
      {open && footer && <input ref={picker} type="file" multiple hidden onChange={(e) => { if (open && !disabled && e.target.files?.length) attach(e.target.files); e.target.value = '' }} />}
      {footer && (
        <div className="dock__footer">
          {open && !narrow && (
            <Button variant="ghost" className="dock__action composer__attach" disabled={disabled} onClick={() => picker.current?.click()}>
              <PaperclipIcon size={13} aria-hidden />Attach
            </Button>
          )}
          {footer.start}
          <span className="dock__footer-end">{footer.end}</span>
        </div>
      )}
    </div>
  )
}

/**
 * Send, at the box's end (`action`): an arrow in a round button, filled in once there's something to send; ⏎ does the
 * same. A thread's composer (Send, or Answer) and a draft's (starting it) both.
 */
export function SendButton({ label = 'Send', disabled, onClick }: { label?: string; disabled?: boolean; onClick(): void }) {
  return (
    <IconButton label={label} keys={keyLabel('enter')} side="top" className="composer__send" disabled={disabled} onClick={onClick}>
      <ArrowUpIcon size={15} weight="bold" aria-hidden />
    </IconButton>
  )
}

/** A pane's item in the composer: its icon (or image) and label, and on hover its image larger and its detail. */
function ItemChip({ item, onRemove }: { item: HeldItem; onRemove(): void }) {
  const image = item.files.find((file) => file.mimeType.startsWith('image/'))
  const src = image && `data:${image.mimeType};base64,${image.data}`
  const chip = (
    <span className={`attachment composer-item ${item.icon ? 'attachment--chip' : ''} ${item.words ? 'is-words' : ''}`}>
      {item.icon ? <span className="attachment__icon">{item.icon}</span> : src ? <img src={src} alt="" /> : <span className="attachment__icon"><FileIcon size={14} aria-hidden /></span>}
      <span className="attachment__name">{item.label}</span>
      <button type="button" className="attachment__remove" aria-label={`Remove ${item.label}`} onClick={onRemove}>×</button>
    </span>
  )
  if (!src && !item.detail) return chip
  return (
    <HoverCard side="top" className="composer-item__card" card={<>
      {src && <img src={src} alt="" />}
      {item.detail && <code>{item.detail}</code>}
    </>}>{chip}</HoverCard>
  )
}
