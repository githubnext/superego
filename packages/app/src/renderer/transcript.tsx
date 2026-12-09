// What a thread's transcript shows: your messages (and extensions' entries), the agent's answers, and its work folded
// into runs and tasks, each tool call drawn as its tool's row describes it or as an extension draws it.
import { createContext, Fragment, memo, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import type { ConversationView, EntryRecord, LiveState } from '@earendil-works/pi-durable'
import { MESSAGE_ENTRY, NOTE_ENTRY, stuck, unsigned, waitingForSignIn, type MessageData, type MessageOrigin, type Note, type NoticeAction, type Result, type ThreadInfo } from '@superego/protocol'
import { ArrowCounterClockwiseIcon, Button, ChatTextIcon, CheckIcon, ContextMenu, CornersInIcon, FileIcon, Menu, type Icon as PhosphorIcon, MinusIcon, PauseIcon, StatusGlyph, Tooltip, XIcon } from '@superego/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import { keyLabel } from '../shared/shortcuts.ts'
import type { ToolGroup, ToolRowCall, WorkBlock as Block, WorkPart, WorkStatus } from './extension-api.ts'
import { useRegistry } from './registry.tsx'
import { useShortcut } from './keys.ts'
import { divideWork, entryOwner, entryView, extensionTitle, noticeView, sentWithIn, toolGroup, toolOwner, toolRow, toolView, unfoldedTool } from './lookups.ts'
import { useRejections, useSelection, useShell } from './state.tsx'
import { Markdown } from './Markdown.tsx'
import { Chevron, DescribedCall, describeRun, mainKind, RowIcon, statOf } from './tool-rows.tsx'
import { DiffStat } from './diff.tsx'
import { splitMessage } from './attachments.ts'
import { readSent, sentWords, type SentBlock } from './composer.ts'
import { Contained } from './contained.tsx'
import { plainLine } from './asks.tsx'
import { ThreadRef } from './thread-ref.tsx'
import { ImageFrame, type ImageItem } from './images.tsx'
import { Lightbox } from './lightbox.tsx'
import { RevealCall } from './reveal.ts'
import { has } from './client.ts'
import { copyText } from './copy-text.ts'
import { writeInComposer } from './composer-items.ts'
import { composerOf, isReached, navStop, reach, stopKey } from './message-nav.ts'

/** A message in the conversation, as the model sees it. */
export type Message = { role: string; content: string | Block[]; toolCallId?: string; isError?: boolean; details?: unknown; timestamp?: number }

/** The thread a transcript belongs to, for extension renderers. */
const Here = createContext<{ machine: MachineEntry; thread: ThreadInfo }>(undefined as never)

const blocks = (message: Message | undefined): Block[] =>
  !message ? [] : typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content
/** A tool call's result, as tool rows and extensions' views of the call see it (`ToolCallProps.result`). */
type ToolResult = NonNullable<ToolRowCall['result']>
type Results = Map<string, ToolResult>

/**
 * The tool results in `entries`, by call. Each reads as the user should see it: the output's text, then what went
 * wrong (an error's message comes as a diagnostic), and the harness's other notes apart. The model is shown those
 * diagnostics wrapped (`<harness>[error] …</harness>`, the content's last text); the entry keeps them apart as its
 * data, so here they're their messages alone.
 */
export function toolResults(entries: readonly EntryRecord[]): Map<string, ToolResult> {
  const results = new Map<string, ToolResult>()
  for (const entry of entries) {
    const message = entry.model?.[0] as Message | undefined
    if (message?.role !== 'toolResult' || !message.toolCallId) continue
    const diagnostics = diagnosticsOf(entry.data)
    const content = blocks(message)
    const wrapped = diagnostics.length ? content.findLastIndex((b) => b.type === 'text') : -1
    const text = [
      ...content.flatMap((b, index) => b.type === 'text' && index !== wrapped ? [b.text ?? ''] : []),
      ...diagnostics.flatMap((d) => d.severity === 'error' ? [d.message] : []),
    ].join('\n')
    const notes = diagnostics.flatMap((d) => d.severity === 'error' ? [] : [{ severity: d.severity, message: d.message }])
    results.set(message.toolCallId, { text, isError: Boolean(message.isError), details: message.details, ...notes.length ? { notes } : {}, ...imagesOf(content, Number(entry.id)) })
  }
  return results
}

/** A tool result entry's diagnostics (`{ diagnostics: [{ severity, message }] }`); one of no known severity is an error. */
const diagnosticsOf = (data: unknown): { severity: 'info' | 'warn' | 'error'; message: string }[] => {
  const list = (data as { diagnostics?: unknown } | undefined)?.diagnostics
  return Array.isArray(list) ? list.flatMap((d) => {
    const { severity, message } = (d ?? {}) as { severity?: unknown; message?: unknown }
    if (typeof message !== 'string') return []
    return [{ severity: severity === 'info' || severity === 'warn' ? severity : 'error' as const, message }]
  }) : []
}

/** A tool result's images (those of its entry's first message), as the model was shown them: `{ images }`, or nothing when it has none. */
const imagesOf = (content: Block[], entry: number) => {
  const images = content.flatMap((b, block) => b.type === 'image' ? [imageIn(b as ImageBlock, entry, block, 'Image')] : [])
  return images.length ? { images } : {}
}

/**
 * An image block of an entry's first message, to show: read from its machine by where it is, or from its pixels when
 * its daemon sent them (one from before `image.read`).
 */
type ImageBlock = { mimeType?: string; width?: number; height?: number; data?: string }
function imageIn(block: ImageBlock, entry: number, index: number, name: string): ImageItem {
  const size = block.width && block.height ? { width: block.width, height: block.height } : {}
  const mimeType = block.mimeType ?? 'image/png'
  return block.data
    ? { name, url: `data:${mimeType};base64,${block.data}`, mimeType, ...size }
    : { name, entry: { id: entry, message: 0, block: index }, mimeType, ...size }
}

/**
 * Fields of `ThreadInfo` that transcript items actually inspect (profile/without for extension lookups, owner for
 * relayed messages, agent/hidden/archived for fork/reuse actions). Reactive churn like `cost`, `activeAt`, `unread`,
 * or `status` ticks shouldn't invalidate `Here` for every historical item in the transcript.
 */
function transcriptThreadKey(thread: ThreadInfo): string {
  return `${thread.id}\0${thread.profile?.dir ?? ''}\0${thread.profile?.scope ?? ''}\0${thread.profile?.name ?? ''}\0${thread.without?.join(',') ?? ''}\0${thread.owner ?? ''}\0${thread.agent ?? ''}\0${thread.hidden ? 1 : 0}\0${thread.archived ? 1 : 0}`
}

/** A thread's transcript: `view` as watched (scrolled back), and the run going on (`live`). */
export const Transcript = memo(function Transcript({ machine, thread, view, live }: { machine: MachineEntry; thread: ThreadInfo; view: ConversationView; live: LiveState | undefined }) {
  // Stabilize `Here` across `thread.cost` / `activeAt` / `status` updates that don't affect how committed items render.
  const threadKey = transcriptThreadKey(thread)
  const stableThread = useMemo(() => thread, [threadKey])
  const machineKey = `${machine.id}\0${machine.state}\0${machine.features?.join(',') ?? ''}`
  const stableMachine = useMemo(() => machine, [machineKey])
  const here = useMemo(() => ({ machine: stableMachine, thread: stableThread }), [stableMachine, stableThread])
  const registry = useRegistry()
  // Tool results render inside the call that asked for them.
  const results = useMemo(() => toolResults(view.entries), [view.entries])
  const running = useMemo(() => new Map((live?.tools ?? []).map((slot) => [slot.callId, slot])), [live?.tools])
  const partial = live?.generation?.message as Message | undefined
  const liveRun = Boolean(live?.run)
  const working = liveRun && thread.status.state === 'working'
  const blocked = thread.status.state === 'blocked'
  // The message the thread was started with (its brief, from the thread that started it), once scrolled back to.
  const opening = useMemo(() => view.before === undefined ? view.entries.find((entry) => entry.kind === MESSAGE_ENTRY)?.id : undefined, [view.entries, view.before])

  // Committed history (`view.entries`) is flattened and batched independently of `partial` so streaming tokens never
  // re-run `flatten()`/`batched()` over historical entries or re-render committed items.
  const drawnCommitted = useRef(new Map<string, Item>())
  const hasPartial = Boolean(partial)
  const committed = useMemo(() => {
    const reuse = (item: Item): Item => {
      const was = drawnCommitted.current.get(item.key)
      return was && sameItem(was, item) ? was : item
    }
    const { items: rawFlat, turn, since, boundaries } = flattenEntries(view.entries)
    // When idle (no working run, no streaming partial), include the final `end` item inside `rawFlat` so `batched`
    // folds a trailing routine turn's `end` inside the batch (matching original `flatten()` behavior).
    if (!working && !hasPartial && turn.some((b) => b.type === 'toolCall')) {
      rawFlat.push({ type: 'end', key: 'end:last', blocks: turn })
    }
    if (!working && !hasPartial && boundaries.length) {
      rawFlat.push(...boundaries)
    }
    const flat = rawFlat.map(reuse)
    const where = { machine: stableMachine.id, thread: stableThread }
    const shown = (tool: string) => unfoldedTool(registry, tool, where)
    const next = batched(flat, { opening, shown, blocked, activeTail: working || hasPartial }).map(reuse)
    drawnCommitted.current = new Map([...flat, ...next].map((item) => [item.key, item]))
    return {
      items: next,
      turn: working || hasPartial ? turn : [],
      since,
      boundaries: working || hasPartial ? boundaries : [],
    }
  }, [view.entries, opening, registry, stableMachine.id, stableThread, blocked, working, hasPartial])

  // If `partial` appends work blocks onto a trailing committed `work` item, keep that single trailing item in the live
  // tail instead of mutating or re-rendering the committed history prefix.
  const partialBlocks = useMemo(() => partial ? blocks(partial) : [], [partial])
  const partialIsWork = partialBlocks.length > 0 && (partialBlocks.some((b) => b.type === 'toolCall') || partialBlocks.some((b) => b.type === 'thinking' && b.thinking))
  const mergeLastWork = Boolean(partial && partialIsWork && committed.boundaries.length === 0 && committed.items.at(-1)?.type === 'work')
  const historyItems = useMemo(
    () => mergeLastWork ? committed.items.slice(0, -1) : committed.items,
    [committed.items, mergeLastWork],
  )
  const mergedWork = mergeLastWork ? committed.items.at(-1) as Extract<Item, { type: 'work' }> : undefined
  const historyHasActiveWork = liveRun && !partial && historyItems.at(-1)?.type === 'work'
  const historyRunning = historyHasActiveWork ? running : NO_SLOTS

  return (
    <Here.Provider value={here}>
    <div className="transcript">
      {view.before !== undefined && <div className="transcript__more">Loading earlier messages…</div>}
      <CommittedHistory items={historyItems} results={results} running={historyRunning} liveRun={historyHasActiveWork} opening={opening} />
      <LiveTail
        mergedWork={mergedWork}
        boundaries={committed.boundaries}
        turn={committed.turn}
        since={committed.since}
        partial={partial}
        working={working}
        liveRun={liveRun}
        waiting={thread.status.msg}
        results={results}
        running={running}
        opening={opening}
      />
      {waitingForSignIn(thread.status) ? <WaitingForSignIn machine={machine} thread={thread} /> : live?.runFailure && !live.run && live.runFailure.reason !== 'aborted' && (
        <div className="transcript__error">Run failed: {thread.failure?.kind === 'too_large' ? 'request too large' : live.runFailure.reason}{live.runFailure.detail ? ` — ${live.runFailure.detail}` : ''}</div>
      )}
      {!live?.run && stuck(thread) && !thread.continuedIn && !thread.archived && <Stuck machine={machine} thread={thread} />}
      {/* Compacting (asked for, or as the context filled), else the last compacting that failed since one last worked. */}
      {live?.compactions?.length
        ? <Compacting retry={live.compactions.find((c) => c.retry)?.retry?.error} />
        : live?.compactionFailure && !live.run && <div className="transcript__error">Compacting failed: {live.compactionFailure.error}</div>}
    </div>
    </Here.Provider>
  )
})

/** A single item in the transcript, memoized so unchanged historical items don't re-render when new items arrive. */
const TranscriptItem = memo(function TranscriptItem({ item, last, liveRun, results, running, opening }: {
  item: Item; last: boolean; liveRun: boolean; results: Results; running: Slots; opening: string | number | undefined
}) {
  const here = useContext(Here)
  const registry = useRegistry()
  const result = (id: string) => results.get(id)
  switch (item.type) {
    case 'batch': return (
      <Batch items={item.items} results={results}>
        {item.items.map((inner) => <TranscriptItem key={inner.key} item={inner} last={false} liveRun={false} results={results} running={NO_SLOTS} opening={opening} />)}
      </Batch>
    )
    case 'entry': return <Entry entry={item.entry} opening={item.entry.id === opening} />
    case 'text': return (
      <div className={`msg msg__text ${item.narration ? 'msg__text--narration' : ''} ${item.streaming ? 'is-streaming' : ''}`}><Markdown text={item.text} streaming={item.streaming} /></div>
    )
    case 'work': {
      // Extensions may divide a run into parts (an agent's reported tasks); the last part is the one going on, and a
      // task still running is only ever that one (one left open when its run ends is interrupted).
      const active = last && liveRun
      const parts = divideWork(registry, { machine: here.machine.id, thread: here.thread }, { blocks: item.blocks, active, answered: Boolean(item.answered), result })
      return parts.map((part, i) => part.title !== undefined
        ? <Task key={`${item.key}:${i}`} part={part} results={results} running={active ? running : NO_SLOTS} />
        : part.blocks.length ? <Work key={`${item.key}:${i}`} blocks={part.blocks} results={results} running={active ? running : NO_SLOTS} active={active && i === parts.length - 1} /> : null)
    }
    case 'end': {
      const parts = divideWork(registry, { machine: here.machine.id, thread: here.thread }, { blocks: item.blocks, active: false, result })
      return <TurnEnd blocks={parts.length === 1 ? parts[0]!.blocks : parts.flatMap((part) => part.blocks)} results={results} />
    }
    case 'working': return <Working steps={item.blocks.filter((b) => b.type === 'toolCall').length} since={item.since} waiting={item.waiting} />
  }
})

/** Committed transcript items: isolated from `partial` and `live.tools` streaming updates. */
const CommittedHistory = memo(function CommittedHistory({ items, results, running, liveRun, opening }: {
  items: readonly Item[]; results: Results; running: Slots; liveRun: boolean; opening: string | number | undefined
}) {
  return (
    <>
      {items.map((item, index) => {
        const last = index === items.length - 1
        return <TranscriptItem key={item.key} item={item} last={last} liveRun={last && liveRun} results={results} running={last && liveRun ? running : NO_SLOTS} opening={opening} />
      })}
    </>
  )
})

/** The streaming tail (`partial`, trailing `Working`, or final `TurnEnd`), isolated from committed history. */
const LiveTail = memo(function LiveTail({ mergedWork, boundaries, turn, since, partial, working, liveRun, waiting, results, running, opening }: {
  mergedWork: Extract<Item, { type: 'work' }> | undefined
  boundaries: readonly Item[]
  turn: readonly Block[]
  since: number | undefined
  partial: Message | undefined
  working: boolean
  liveRun: boolean
  waiting: string | undefined
  results: Results
  running: Slots
  opening: string | number | undefined
}) {
  const tailItems = useMemo(() => {
    const items: Item[] = []
    if (mergedWork) items.push({ type: 'work', key: mergedWork.key, blocks: [...mergedWork.blocks] })
    const allTurn = [...turn]
    let pendingBoundaries: Item[] = [...boundaries]
    const pass = () => { if (pendingBoundaries.length) { items.push(...pendingBoundaries); pendingBoundaries = [] } }
    if (partial) {
      pass()
      appendAssistant(items, partial, 'live', true)
      allTurn.push(...blocks(partial))
    }
    if (working) {
      pass()
      items.push({ type: 'working', key: 'working', blocks: allTurn, since, waiting })
    }
    pass()
    return items
  }, [mergedWork, boundaries, turn, since, partial, working, waiting])

  if (!tailItems.length) return null
  return (
    <>
      {tailItems.map((item, index) => {
        const last = index === tailItems.length - 1
        return <TranscriptItem key={item.key} item={item} last={last} liveRun={liveRun} results={results} running={running} opening={opening} />
      })}
    </>
  )
})

/**
 * Under a failure more of the same won't fix (its request too large for its provider, or the same failure again): the
 * ways on, each an action (`thread.retry`, `thread.handoff`).
 */
function Stuck({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const registry = useRegistry()
  const { select } = useSelection()
  const [doing, setDoing] = useState<string>()
  const [error, setError] = useState<string>()
  const failure = thread.failure!
  const run = async (what: string, act: () => Promise<unknown>) => {
    setDoing(what)
    setError(undefined)
    try { await act() } catch (e) {
      console.error(`${what} failed`, e)
      setError((e as Error).message)
    } finally { setDoing(undefined) }
  }
  const dispatch = (id: string, params: Record<string, unknown> = {}) => registry.router.dispatch(id, { thread: thread.id, ...params }, { machine: machine.id, source: 'transcript' })
  return (
    <div className="transcript__waiting transcript__stuck">
      <span>{failure.kind === 'too_large'
        ? `This thread's request is too large for ${thread.provider ?? 'its provider'}: sending more fails the same way.`
        : `Its last ${failure.times} runs failed the same way.`}</span>
      <span className="transcript__stuck-actions">
        <Button disabled={Boolean(doing)} onClick={() => void run('Retrying without old images', () => dispatch('thread.retry', { lean: true }))}>Retry without old images</Button>
        <Button disabled={Boolean(doing)} onClick={() => void run('Compacting', () => dispatch('thread.retry', { compact: true }))}>Compact and retry</Button>
        <Button disabled={Boolean(doing)} onClick={() => void run('Starting a fresh thread', async () => {
          const { thread: fresh } = await dispatch('thread.handoff') as { thread: string }
          select({ machine: machine.id, thread: fresh })
        })}>Start fresh thread</Button>
      </span>
      {doing && <span>{doing}…</span>}
      {error && <span className="transcript__error">{error}</span>}
    </div>
  )
}

/** In place of its failure: the provider rejected the credentials, and the thread goes on once they're fixed. */
function WaitingForSignIn({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const { signIn } = useShell()
  const rejection = useRejections()[machine.id]?.find((r) => r.threads.includes(thread.id))
  return (
    <div className="transcript__waiting" title={rejection?.detail}>
      <span>{thread.status.msg}. It goes on once you sign in again.</span>
      {rejection && <Button onClick={() => signIn(machine.id, rejection.provider)}>Sign in again</Button>}
    </div>
  )
}

/**
 * A message you sent: your words, whole, and what went with them below: what extensions put in it (a skill it named,
 * drawn by the extension that sent it along), then its files. One from another thread or an extension (`origin`) folds
 * to a line saying whose it is, opened to read it whole; but the one the thread was started with (`opening`), one an
 * extension sends its own thread (asking the Superego agent), or one whose words a reader draws itself (taking every text block),
 * shows whole, saying whose it is over it. Its last `context` blocks are what the agent alone was told with it
 * (`threads.send`'s `context`): read by extensions (a schedule's firing, for its chip), never drawn as its words.
 */
function Sent({ entry, blocks, context = 0, className, origin = {}, opening = false, children }: { entry: number; blocks: SentBlock[]; context?: number; className: string; origin?: MessageOrigin; opening?: boolean; children?: ReactNode }) {
  const here = useContext(Here)
  const registry = useRegistry()
  const read = readSent(sentWithIn(registry, { machine: here.machine.id, thread: here.thread }), blocks, origin)
  const { found } = read
  const at = read.at.filter((index) => index < blocks.length - context)
  const rest = at.map((index) => blocks[index]!)
  const { text: written, files } = splitMessage(rest, at)
  const { by, from } = origin
  // Who it's from is said over it or on its line: its signature for the agent ("From [Lead](thread:7):") goes.
  const text = from ? unsigned(written, from) : written
  const drawn = found.filter(({ reader }) => reader.component)
  if (!text && !drawn.length && !files.length && !children) return null
  const said = (
    <>
      {text && <Markdown text={sentWords(found, text, { machine: here.machine, thread: here.thread })} breaks />}
      {(drawn.length > 0 || files.length > 0) && (
        <Files files={files} entry={entry}>
          {drawn.map(({ reader: { component: Component, owner }, items }) => <Contained key={`${owner.profile ?? ''}/${owner.extension}`} name={owner.extension} scope={owner.profile} inline>{Component && <Component {...here} items={items} />}</Contained>)}
        </Files>
      )}
      {children}
    </>
  )
  if (!by && !from) return <YourMessage className={className} entry={entry} text={text}>{said}</YourMessage>
  const who = from
    ? <>From <ThreadRef machine={here.machine.id} id={from} /></>
    : extensionTitle(registry, by!, here.machine.id)
  // In an extension's own thread (the Superego agent's), what it sends there is someone's question to it, relayed: shown whole too.
  const relayed = !from && by !== undefined && here.thread.owner === by
  if (opening || relayed || (!text.trim() && drawn.length > 0)) {
    // Yours, but not typed by you: an outlined bubble, whose it is over it.
    return (
      <div className={`${className} msg--by`}>
        <div className="msg__by">{who}</div>
        <div className="msg__bubble">{said}</div>
      </div>
    )
  }
  return <FoldedMessage who={who} line={foldedLine(text) || files.map((file) => file.name).join(', ')}>{said}</FoldedMessage>
}

/**
 * A message you sent, as its bubble; ↑ and ↓ from the composer reach it (message-nav.ts). Right-clicked, or reached and
 * a key pressed: Fork & edit (e: a new thread up to just before it, its words in the new thread's composer to change
 * and send), Fork from here (f: a new thread up to it), Reuse in composer (r or ⏎: its words in this thread's composer)
 * and Copy (c; ⌘C copies what's selected, as ever). Forking is the daemon's (`thread-fork`), on threads of Superego's own
 * agent that a list shows. Its words, as written: not what extensions put in, nor its files.
 */
function YourMessage({ className, entry, text, children }: { className: string; entry: number; text: string; children: ReactNode }) {
  const { machine, thread } = useContext(Here)
  const registry = useRegistry()
  const select = (id: string) => registry.router.dispatch('thread.select', { machine: machine.id, thread: id }, { source: 'transcript' })
  const bubble = useRef<HTMLDivElement>(null)
  const [said, setSaid] = useState<string>()
  const [problem, setProblem] = useState<string>()
  const words = text.trim()
  const forkable = has(machine, 'thread-fork') && !thread.agent && !thread.hidden
  const reusable = !thread.archived
  const run = async (what: string, act: () => Promise<unknown>) => {
    setProblem(undefined)
    try { await act() } catch (error) {
      console.error(`${what} failed`, error)
      setProblem(`${what} failed: ${(error as Error).message}`)
    }
  }
  const fork = (edit: boolean) => run(edit ? 'Fork & edit' : 'Fork', async () => {
    const { thread: fresh } = await registry.router.dispatch('thread.fork', { thread: thread.id, ...edit ? { before: entry } : { at: entry } }, { machine: machine.id, source: 'transcript' }) as Result<'thread.fork'>
    // Its words wait in the new thread's draft, taken as its composer shows.
    if (edit && words) writeInComposer({ machine: machine.id, thread: fresh }, words)
    await select(fresh)
  })
  const reuse = () => run('Reuse', async () => {
    if (!words) return
    writeInComposer({ machine: machine.id, thread: thread.id }, words)
    // Shown without its composer (a thread pane), the thread itself shows, its composer taking the words.
    if (!bubble.current || !composerOf(bubble.current)) await select(thread.id)
  })
  const copy = () => run('Copy', async () => {
    // Copying selects its words elsewhere for a moment: reached, it's reached again after.
    const was = bubble.current && isReached(bubble.current) ? bubble.current : undefined
    await copyText(words)
    if (was) reach(was)
    setSaid('Copied')
    setTimeout(() => setSaid(undefined), 1200)
  })
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const key = stopKey(event)
    const take = (act: () => unknown) => { event.preventDefault(); void act() }
    if (key === 'e' && forkable) take(() => fork(true))
    else if (key === 'f' && forkable) take(() => fork(false))
    else if ((key === 'r' || key === 'enter') && reusable) take(reuse)
    else if (key === 'c') take(copy)
  }
  const keys = [forkable && `${keyLabel('e')} Fork & edit`, forkable && `${keyLabel('f')} Fork`, reusable && `${keyLabel('r')} Reuse`, `${keyLabel('c')} Copy`, keyLabel('escape')].filter(Boolean).join(' · ')
  return (
    // Its keys (or what was just done) in a pill under it while it's reached (app.css): drawn, not part of its words.
    <div ref={bubble} className={`${className} ${said ? 'is-said' : ''}`} {...navStop} data-keys={said ?? keys} onKeyDown={onKeyDown}>
      <ContextMenu.Root>
        <ContextMenu.Trigger>{children}</ContextMenu.Trigger>
        <ContextMenu.Popup className="msg__menu">
          {forkable && <Menu.Item hint={keyLabel('e')} onClick={() => void fork(true)}>Fork & edit</Menu.Item>}
          {forkable && <Menu.Item hint={keyLabel('f')} onClick={() => void fork(false)}>Fork from here</Menu.Item>}
          {forkable && <Menu.Separator />}
          {reusable && <Menu.Item hint={keyLabel('r')} onClick={() => void reuse()}>Reuse in composer</Menu.Item>}
          <Menu.Item hint={keyLabel('c')} onClick={() => void copy()}>Copy</Menu.Item>
        </ContextMenu.Popup>
      </ContextMenu.Root>
      {problem && <div className="msg__problem" role="alert">{problem}</div>}
    </div>
  )
}

/**
 * A message from another thread or an extension, folded to a line: whose it is, then its first line ("From Lane ·
 * finished."). Opened, the whole of it, drawn only then.
 */
function FoldedMessage({ who, line, children }: { who: ReactNode; line: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="steps msg-from">
      <details className="step step--from" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary className="row"><ChatTextIcon className="row__icon" size={14} aria-hidden /><span className="row__label msg-from__who">{who}</span>{line && <span className="row__summary msg-from__line" title={line}>{line}</span>}<Chevron /></summary>
        {open && <div className="step__context msg-from__said">{children}</div>}
      </details>
    </div>
  )
}

/** A message's first line, as plain words for a folded one's line: links as their text, without Markdown's marks. */
export function foldedLine(text: string): string {
  const first = text.split('\n').map((line) => line.trim()).find((line) => line && !/^(-{3,}|\*{3,}|_{3,})$/.test(line)) ?? ''
  return plainLine(first.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^(>\s*)+|^[-*+]\s+|^\d+[.)]\s+/, ''))
}

/**
 * The files that went with a message (its `entry`), under what extensions drew of it (`marks`): those and its other files
 * as chips on a row of their own, its images on the next, so a chip never stands as tall as an image beside it.
 */
function Files({ files, entry, children: marks }: { files: ReturnType<typeof splitMessage>['files']; entry: number; children: ReactNode[] }) {
  const { machine, thread } = useContext(Here)
  const [open, setOpen] = useState<number>()
  const images = useMemo(() => files.flatMap((file) => file.image ? [imageIn(file.image, entry, file.image.block, file.name)] : []), [files, entry])
  const others = files.filter((file) => !file.image)
  return (
    <>
      {(marks.length > 0 || others.length > 0) && (
        <div className="msg__files">
          {marks}
          {others.map((file, index) => (
            <span key={`${file.path}-${index}`} className="attachment" title={file.path}>
              <span className="attachment__icon"><FileIcon size={14} aria-hidden /></span>
              <span className="attachment__name">{file.name}</span>
            </span>
          ))}
        </div>
      )}
      {/* An image shows as itself, its name on hover, and opens in the lightbox. */}
      {images.length > 0 && (
        <div className="msg__files msg__files--images">
          {images.map((image, at) => <ImageFrame key={at} machine={machine} thread={thread.id} image={image} className="image-frame--inline image-frame--attachment" cropTall onOpen={() => setOpen(at)} />)}
        </div>
      )}
      {open !== undefined && <Lightbox machine={machine} thread={thread.id} images={images} start={open} onClose={() => setOpen(undefined)} />}
    </>
  )
}

type Slots = Map<string, NonNullable<LiveState['tools']>[number]>

/**
 * What a transcript shows, in order: your messages (and extensions' entries), the agent's text, and runs of work
 * (thinking and tool calls back to back, even across the agent's turns). Text in a turn that goes on to call tools is
 * narration; the text that ends a turn is the answer.
 */
type Item =
  | { type: 'batch'; key: string; items: Item[] }
  | { type: 'entry'; key: string; entry: EntryRecord }
  | { type: 'text'; key: string; text: string; narration: boolean; streaming?: boolean }
  // \`answered\`: the agent's answer follows it.
  | { type: 'work'; key: string; blocks: Block[]; answered?: boolean }
  | { type: 'end'; key: string; blocks: Block[] }
  | { type: 'working'; key: string; blocks: Block[]; since: number | undefined; waiting?: string | undefined }

function appendAssistant(items: Item[], message: Message, key: string, streaming = false) {
  const list = blocks(message)
  const narration = list.some((b) => b.type === 'toolCall')
  list.forEach((block, index) => {
    const last = items.at(-1)
    if (block.type === 'text' && !narration) {
      // An answer: what the agent says, outside the work, which it ends.
      if (!block.text?.trim()) return
      if (last?.type === 'work') last.answered = true
      items.push({ type: 'text', key: `${key}:${index}`, text: block.text, narration, streaming })
    } else if (block.type === 'toolCall' || (block.type === 'thinking' && block.thinking) || (block.type === 'text' && block.text?.trim())) {
      // Work, and what the agent says along the way (text beside tool calls): one fold from a message to the answer.
      if (last?.type === 'work') last.blocks.push(block)
      else items.push({ type: 'work', key: `${key}:${index}`, blocks: [block] })
    }
  })
}

/** Flatten committed `entries` only, returning trailing open-turn state (`turn`, `since`, `boundaries`) for `LiveTail`. */
function flattenEntries(entries: readonly EntryRecord[]): { items: Item[]; turn: Block[]; since: number | undefined; boundaries: Item[] } {
  const items: Item[] = []
  // A turn that did work ends with a line saying what it did: the anchor between one turn and the next.
  let turn: Block[] = []
  // When the turn began: the message that started it.
  let since: number | undefined
  const end = (key: string) => {
    if (turn.some((b) => b.type === 'toolCall')) items.push({ type: 'end', key: `end:${key}`, blocks: turn })
    turn = []
  }
  // A new context (a compaction, a handoff) starts no turn: it waits for what comes next, so a turn's work goes on
  // past it, or its end line comes before it.
  let boundaries: Item[] = []
  const pass = () => { items.push(...boundaries); boundaries = [] }
  for (const entry of entries) {
    const message = entry.model?.[0] as Message | undefined
    if (message?.role === 'assistant') { pass(); appendAssistant(items, message, String(entry.id)); turn.push(...blocks(message)) }
    else if (message?.role === 'toolResult' || entry.kind === 'pi.system') continue
    else if (contextOf(entry)) boundaries.push({ type: 'entry', key: String(entry.id), entry })
    else {
      // A notice the agent was told of (placed mid-run, say) starts no turn, unless it woke the agent.
      if (message?.role === 'user' && (entry.kind !== NOTE_ENTRY || (entry.data as Partial<Note> | undefined)?.wake)) { end(String(entry.id)); since = message.timestamp }
      pass()
      items.push({ type: 'entry', key: String(entry.id), entry })
    }
  }
  return { items, turn, since, boundaries }
}

/**
 * Routine folded away: each stretch of turns something other than the user started (another thread's report, an
 * extension's message, a notice that woke the agent) that ended without a word, with the quiet notices among them
 * (`Note.quiet`), as one item, drawn as a line saying what it did. Quiet notices with no such turn stay lines of their own. A turn the user started, one that said something
 * (or is still going), one started by a failure (`Note.failed`, `MessageData.failed`: a lane errored, checks failed),
 * and any other notice stand as they are, between stretches. Not the message the thread was started with (`opening`),
 * which shows whole.
 */
export function batched(items: Item[], { opening, shown = () => false, blocked = false, activeTail = false }: { opening?: string | number; shown?: (tool: string) => boolean; blocked?: boolean; activeTail?: boolean } = {}): Item[] {
  type Turn = { routine: boolean }
  // `input`: a turn's start (its message or waking notice), so a stretch of notices alone, with no turn, isn't folded.
  const units: { items: Item[]; turn: Turn; input?: true }[] = []
  let turn: Turn | undefined
  for (const item of items) {
    if (item.type === 'entry') {
      const { entry } = item
      const note = entry.kind === NOTE_ENTRY ? entry.data as Partial<Note> | undefined : undefined
      const message = entry.model?.[0] as Message | undefined
      const input = message?.role === 'user' && (entry.kind === MESSAGE_ENTRY || Boolean(note?.wake))
      if (input) {
        const { by, from, failed } = entry.kind === MESSAGE_ENTRY ? (entry.data ?? {}) as MessageData : { failed: note?.failed }
        turn = { routine: entry.id !== opening && !failed && (Boolean(note?.wake) || by !== undefined || from !== undefined) }
        units.push({ items: [item], turn, input: true })
        continue
      }
      // A notice, or a new context: its own; work after it goes on with the turn it came in.
      const quiet = Boolean(note?.by && note.quiet && !note.wake && !note.held && !note.failed && !note.actions?.length)
      units.push({ items: [item], turn: { routine: quiet } })
      continue
    }
    // What a turn says or still does keeps it out, and so does a call it shows the user (a question, a form: one drawn unfolded).
    if (item.type === 'text' && !item.narration || item.type === 'working') { if (turn) turn.routine = false }
    if (item.type === 'work' && item.blocks.some((b) => b.type === 'toolCall' && shown(b.name ?? ''))) { if (turn) turn.routine = false }
    const last = units.at(-1)
    if (last && last.turn === turn) last.items.push(item)
    else units.push({ items: [item], turn: turn ?? { routine: false } })
  }
  // The turn the thread waits on the user in (a question, a permission) or is still working on is theirs to see.
  if ((blocked || activeTail) && turn && units.at(-1)?.turn === turn) turn.routine = false
  const out: Item[] = []
  let stretch: Item[] = []
  let turns = 0
  const close = () => {
    if (turns) out.push({ type: 'batch', key: `batch:${stretch[0]!.key}`, items: stretch })
    else out.push(...stretch)
    stretch = []
    turns = 0
  }
  for (const unit of units) {
    if (unit.turn.routine) { stretch.push(...unit.items); if (unit.input) turns++ }
    else { close(); out.push(...unit.items) }
  }
  close()
  return out
}

/** Whether two items draw the same: the same entry, text or blocks (each the same object). */
function sameItem(a: Item, b: Item): boolean {
  if (a.type !== b.type) return false
  if (a.type === 'batch') { const t = (b as typeof a).items; return a.items.length === t.length && a.items.every((item, i) => item === t[i]) }
  if (a.type === 'entry') return a.entry === (b as typeof a).entry
  if (a.type === 'text') { const t = b as typeof a; return a.text === t.text && a.narration === t.narration && a.streaming === t.streaming }
  const blocksOf = (b as typeof a).blocks
  if (a.type === 'working' && a.since !== (b as typeof a).since) return false
  if (a.type === 'work' && a.answered !== (b as typeof a).answered) return false
  return a.blocks.length === blocksOf.length && a.blocks.every((block, i) => block === blocksOf[i])
}

/**
 * A stretch of routine turns (`batched`), folded to a line: what it did, as its tools' rows say it (`ToolRow.done`:
 * "Landed Docs, Icons · Started Tests"), else as its run's line would; how many messages and notices woke it or came
 * with it; how many of its steps failed ("1 failed", as a turn's end line says it), so what went wrong isn't folded
 * out of sight; when. Opened, the turns themselves, as they'd show unfolded.
 */
const Batch = memo(function Batch({ items, results, children }: { items: Item[]; results: Results; children: ReactNode }) {
  const here = useContext(Here)
  const [open, setOpen] = useState(false)
  const { rowOf } = useRows()
  const blocks = items.flatMap((item) => item.type === 'work' ? item.blocks : [])
  const done = new Map<string, ReactNode[]>()
  for (const block of blocks) {
    if (block.type !== 'toolCall') continue
    const row = rowOf(block.name ?? '')
    const result = results.get(block.id ?? '')
    if (!row.done || !result || result.isError) continue
    const what = row.done.what(callOf(here, block, result))
    if (what === undefined || what === null) continue
    done.set(row.done.verb, [...done.get(row.done.verb) ?? [], what])
  }
  const entries = items.flatMap((item) => item.type === 'entry' ? [item.entry] : [])
  const messages = entries.filter((e) => e.kind === MESSAGE_ENTRY).length
  const notices = entries.filter((e) => e.kind === NOTE_ENTRY).length
  const came = [messages && (messages === 1 ? '1 message' : `${messages} messages`), notices && (notices === 1 ? '1 notice' : `${notices} notices`)].filter(Boolean).join(', ')
  const failed = blocks.filter((b) => b.type === 'toolCall' && results.get(b.id ?? '')?.isError).length
  const times = entries.map((e) => (e.model?.[0] as Message | undefined)?.timestamp).filter((t): t is number => typeof t === 'number')
  const when = times.length ? [Math.min(...times), Math.max(...times)].map((t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })) : []
  const said = done.size ? undefined : blocks.some((b) => b.type === 'toolCall') ? describeRun(blocks, rowOf).join('') : undefined
  // After what it did: what came (unless the line says it already: "Handled 2 messages"), and what failed.
  const aside = [done.size || said ? came : '', failed ? `${failed} failed` : ''].filter(Boolean).join(' · ')
  return (
    <div className="steps msg-from transcript__batch">
      <details className="step step--from" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary className="row">
          <CheckIcon className="row__icon" size={14} aria-hidden />
          <span className="row__label transcript__batch-done">
            {done.size ? [...done].map(([verb, whats], i) => (
              <Fragment key={verb}>{i > 0 && ' · '}<b>{verb}</b> {whats.map((what, j) => <Fragment key={j}>{j > 0 && ', '}{what}</Fragment>)}</Fragment>
            )) : said ?? `Handled ${came || 'it'}`}
          </span>
          {aside && <span className="row__summary transcript__batch-came">{aside}</span>}
          <Chevron />
          {when.length > 0 && <span className="row__meta transcript__batch-when">{when[0] === when[1] ? when[0] : `${when[0]}–${when[1]}`}</span>}
        </summary>
        {open && <div className="transcript__batch-items">{children}</div>}
      </details>
    </div>
  )
})

/** "Working · 5 steps · 1m 12s" at the end of the turn going on; what it waits on instead of "Working", when it does. */
function Working({ steps, since, waiting }: { steps: number; since: number | undefined; waiting?: string | undefined }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = since === undefined ? undefined : Math.max(0, Math.floor((now - since) / 1000))
  return (
    <div className="transcript__working" role="status">
      <StatusGlyph status={{ state: 'working' }} />
      <span>{waiting ?? 'Working'}</span>
      {steps > 0 && <span>{steps === 1 ? '1 step' : `${steps} steps`}</span>}
      {seconds !== undefined && <span>{seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`}</span>}
    </div>
  )
}

/** The conversation being summarized, as a turn's work is shown going on: what failed, if it's trying again. */
function Compacting({ retry }: { retry: string | undefined }) {
  return (
    <div className="transcript__working transcript__compacting" role="status">
      <StatusGlyph status={{ state: 'working' }} />
      <span>Compacting conversation</span>
      {retry && <span>trying again: {retry}</span>}
    </div>
  )
}

/** "6 steps · +11 −2 · 1 failed" under a finished turn. */
const TurnEnd = memo(function TurnEnd({ blocks, results }: { blocks: Block[]; results: Results }) {
  const rows = useRows()
  const calls = blocks.filter((b) => b.type === 'toolCall')
  const failed = calls.filter((b) => results.get(b.id!)?.isError).length
  const stats = rows.stats(calls, results)
  return (
    <div className="turn-end">
      <span>{calls.length === 1 ? '1 step' : `${calls.length} steps`}</span>
      {(stats.added > 0 || stats.removed > 0) && <span><DiffStat {...stats} /></span>}
      {failed > 0 && <span>{failed} failed</span>}
    </div>
  )
})

/** The rows of this thread's tools: each tool's, and the lines a run of calls added and removed, summed. */
function useRows() {
  const here = useContext(Here)
  const registry = useRegistry()
  const where = { machine: here.machine.id, thread: here.thread }
  const rowOf = (name: string) => toolRow(registry, name, where)
  const stats = (calls: Block[], results: Results) => calls.reduce((sum, b) => {
    const stat = statOf(rowOf(b.name ?? ''), callOf(here, b, results.get(b.id!)))
    return stat ? { added: sum.added + stat.added, removed: sum.removed + stat.removed } : sum
  }, { added: 0, removed: 0 })
  return { rowOf, stats }
}

const Entry = memo(function Entry({ entry, opening = false }: { entry: EntryRecord; opening?: boolean }) {
  const here = useContext(Here)
  const registry = useRegistry()
  const where = { machine: here.machine.id, thread: here.thread }
  const custom = entryView(registry, entry.kind, where)
  if (custom) { const Custom = custom; const owner = entryOwner(registry, entry.kind, where); return <Contained name={owner?.extension ?? entry.kind} scope={owner?.profile}><Custom {...here} entry={{ id: entry.id, kind: entry.kind, data: entry.data }} /></Contained> }
  const context = contextOf(entry)
  if (context) return <NewContext {...context} />
  const note = entry.kind === NOTE_ENTRY ? entry.data as Partial<Note> | undefined : undefined
  // An extension's notice: whose, what it says (drawn by it, or as text), and its buttons.
  if (note?.by && typeof note.text === 'string') return <Notice id={Number(entry.id)} note={{ ...note, by: note.by, text: note.text }} />
  const message = entry.model?.[0] as Message | undefined
  if (message?.role === 'user') {
    // Sent by an extension (`threads.send`) or from another thread: it says so, so it doesn't read as the user's own words.
    const { context = 0, ...origin } = entry.kind === MESSAGE_ENTRY ? (entry.data ?? {}) as MessageData : {}
    // What the agent alone was told with it (`threads.send`'s `context`) isn't the message's words: only extensions read it.
    return <Sent className="msg msg--user" entry={Number(entry.id)} blocks={blocks(message)} context={context} origin={origin} opening={opening} />
  }
  // Superego's own lines (a self-archive that couldn't be done); else the kind, for an entry nothing draws.
  return <div className="msg msg--note">{typeof note?.text === 'string' ? note.text : entry.kind}</div>
})

/**
 * An extension's notice (`threads.notice`): a card with its name over it, drawn by its entry component for the notice's
 * `kind` (given its `data`), else its text as Markdown; why it didn't wake the agent, when its wake was held; its
 * buttons under it. A button that fails says so there. A quiet one (routine: a lane started from a queue, a machine
 * back) that nothing draws and that has no buttons folds to a line, as a message from an extension does.
 */
function Notice({ id, note }: { id: number; note: Note & { by: string } }) {
  const here = useContext(Here)
  const registry = useRegistry()
  const [problem, setProblem] = useState<string>()
  const [busy, setBusy] = useState<number>()
  const drawn = note.kind ? noticeView(registry, note.by, note.kind, { machine: here.machine.id, thread: here.thread }) : undefined
  const press = async (action: NoticeAction, index: number) => {
    setProblem(undefined)
    setBusy(index)
    try {
      const options = { machine: here.machine.id, source: 'notice' }
      if ('send' in action) await registry.router.dispatch('thread.send', { thread: here.thread.id, text: action.send }, options)
      else await registry.router.dispatch(action.action, { ...action.params }, options)
    } catch (error) {
      console.error(`Notice from ${note.by}: ${action.label} failed:`, error)
      setProblem(`${action.label} failed: ${(error as Error).message}`)
    } finally {
      setBusy(undefined)
    }
  }
  const Drawn = drawn?.component
  if (note.quiet && !Drawn && !note.actions?.length && !note.held) {
    return <FoldedMessage who={extensionTitle(registry, note.by, here.machine.id)} line={foldedLine(note.text)}><Markdown text={note.text} /></FoldedMessage>
  }
  return (
    <div className="msg notice" data-by={note.by}>
      <div className="msg__by">{extensionTitle(registry, note.by, here.machine.id)}</div>
      {Drawn
        ? <Contained name={drawn.owner.extension} scope={drawn.owner.profile}><Drawn {...here} entry={{ id, kind: note.kind!, data: note.data }} /></Contained>
        : <Markdown text={note.text} />}
      {note.held && <div className="notice__held">{note.held}</div>}
      {note.actions?.length ? (
        <div className="notice__actions">
          {note.actions.map((action, index) => (
            <NoticeButton key={index} action={action} machine={here.machine.id} disabled={busy !== undefined} onClick={() => void press(action, index)} />
          ))}
        </div>
      ) : null}
      {problem && <div className="notice__problem" role="alert">{problem}</div>}
    </div>
  )
}

/** A notice's button: one that runs an action with keys shows them, as keycaps in its tooltip. */
function NoticeButton({ action, machine, disabled, onClick }: { action: NoticeAction; machine: string; disabled: boolean; onClick(): void }) {
  const keys = useShortcut('action' in action ? action.action : '', machine)
  const button = <Button variant={action.style ?? 'default'} disabled={disabled} onClick={onClick}>{action.label}</Button>
  return keys ? <Tooltip content={action.label} keys={keys} side="bottom">{button}</Tooltip> : button
}

/**
 * Where the model's context started over, as the transcript shows it: a compaction (its summary of what came before)
 * or a reset (the handoff it carried, if any). Both are user messages to the model, but nobody sent them.
 */
type NewContextOf = { kind: 'compaction' | 'reset'; text: string }
function contextOf(entry: Pick<EntryRecord, 'kind' | 'model'>): NewContextOf | undefined {
  if (entry.kind !== 'pi.compaction' && entry.kind !== 'pi.reset') return undefined
  const text = blocks(entry.model?.[0] as Message | undefined).flatMap((b) => b.type === 'text' && b.text ? [b.text] : []).join('\n')
  return entry.kind === 'pi.compaction' ? { kind: 'compaction', text: compactionSummary(text) } : { kind: 'reset', text: text.trim() }
}

/** What pi-durable wraps a compaction's summary in, for the model. */
const COMPACTED = 'The conversation history before this point was compacted into the following summary:'
/** A compaction's summary, as written: without its wrapper (`COMPACTED`, then `<summary>…</summary>`). */
export function compactionSummary(text: string): string {
  let summary = text.trim()
  if (summary.startsWith(COMPACTED)) summary = summary.slice(COMPACTED.length).trimStart()
  if (summary.startsWith('<summary>')) summary = summary.slice('<summary>'.length).replace(/<\/summary>\s*$/, '')
  return summary.trim()
}

/** A new context: a row that opens to its summary or handoff; one with neither, a row alone. */
function NewContext({ kind, text }: NewContextOf) {
  const Glyph = kind === 'compaction' ? CornersInIcon : ArrowCounterClockwiseIcon
  const label = kind === 'compaction' ? 'Compacted conversation' : 'Conversation reset'
  const icon = <Glyph className="row__icon" size={14} aria-hidden />
  if (!text) return <div className="steps"><div className="step"><div className="row">{icon}<span className="row__label">{label}</span></div></div></div>
  return (
    <div className="steps">
      <details className="step step--context">
        <summary className="row">{icon}<span className="row__label">{label}</span><Chevron /></summary>
        <div className="step__context"><Markdown text={text} compact /></div>
      </details>
    </div>
  )
}

/** A run's blocks as rows: thinking, what the agent said along the way, tool calls. */
const steps = (blocks: Block[], results: Results, running: Slots) => blocks.map((block, index) => block.type === 'thinking'
  ? <Thinking key={index} text={block.thinking ?? ''} />
  : block.type === 'text'
    ? <div key={index} className="step__note"><Markdown text={block.text ?? ''} /></div>
    : <ToolCall key={block.id ?? index} block={block} result={results.get(block.id!)} slot={running.get(block.id!)} />)

/** No live slots: what `ToolSteps` draws ran elsewhere. */
const NO_SLOTS: Slots = new Map()

/**
 * Tool calls (and what was said between them) drawn as a run's steps are, each by its tool's row, in `thread` on
 * `machine`: for an extension's row of a call whose own steps ran elsewhere (a subagent's, under its call).
 */
export function ToolSteps({ machine, thread, steps: blocks, results }: { machine: MachineEntry; thread: ThreadInfo; steps: Block[]; results: Record<string, { text: string; isError: boolean }> }) {
  const here = useMemo(() => ({ machine, thread }), [machine, thread])
  const map = useMemo(() => new Map(Object.entries(results)), [results])
  return <Here.Provider value={here}><div className="run__steps">{steps(blocks, map, NO_SLOTS)}</div></Here.Provider>
}

/**
 * A run of work. One step shows as itself; more fold into one line saying what was done ("Read 2 files and ran a
 * command"), opened by hand. Its steps are drawn only while it's open: a long run holds thousands.
 *
 * Rows share one anatomy: an icon at the text's edge, then the label, and a fold's chevron after it. What a row
 * opens to sits under its icon; inside a run, rows sit under the run's label.
 */
const Work = memo(function Work({ blocks: all, results, running, active }: { blocks: Block[]; results: Results; running: Slots; active: boolean }) {
  const [open, setOpen] = useState<boolean>()
  const { rowOf, stats: sum } = useRows()
  const { blocks, shown } = useUnfolded(all, results, running)
  // Asked to show a call in it: open, and left open.
  const revealing = useRevealed(blocks)
  useEffect(() => { if (revealing) setOpen(true) }, [revealing])
  if (!blocks.length) return shown
  // One step, or only what the agent said beside what it shows: as itself.
  if ((blocks.length === 1 && blocks[0]!.type !== 'text') || (shown && blocks.every((b) => b.type === 'text'))) return <><div className="steps">{steps(blocks, results, running)}</div>{shown}</>
  const calls = blocks.filter((b) => b.type === 'toolCall')
  const failed = calls.filter((b) => results.get(b.id!)?.isError).length
  const stats = sum(calls, results)
  const main = mainKind(blocks, rowOf)
  const said = describeRun(blocks, rowOf)
  // Folded, while it works too; opened only by hand (or to show a call in it).
  const folded = open ?? revealing
  return (
    <>
      <details className="steps steps--run" open={folded} onToggle={(e) => { const next = e.currentTarget.open; if (next !== folded) setOpen(next) }}>
        <summary className="row">
          {active ? <StatusGlyph status={{ state: 'working' }} /> : <RowIcon row={rowOf(main)} thinking={!calls.length} />}
          <span className="row__label row__summary" title={said.join('')}>{said.map((part, i) => i % 2 ? <code key={i} className="row__path">{part}</code> : part)}</span>
          <Chevron />
          {(stats.added > 0 || stats.removed > 0) && <span className="row__meta"><DiffStat {...stats} /></span>}
          {failed > 0 && <span className="row__failed">{failed} failed</span>}
        </summary>
        {folded && <div className="run__steps">{steps(blocks, results, running)}</div>}
      </details>
      {shown}
    </>
  )
})

/**
 * A run's blocks without the calls an extension shows unfolded (`tool(name, component, { fold: false })`: images the
 * agent showed, say), and those calls drawn on their own, to go under the fold.
 */
function useUnfolded(all: Block[], results: Results, running: Slots) {
  const registry = useRegistry()
  const here = useContext(Here)
  const where = { machine: here.machine.id, thread: here.thread }
  const out = all.filter((b) => b.type === 'toolCall' && unfoldedTool(registry, b.name ?? '', where))
  if (!out.length) return { blocks: all, shown: null }
  return { blocks: all.filter((b) => !out.includes(b)), shown: <div className="steps steps--unfolded">{grouped(out, results, running, (name) => toolGroup(registry, name, where))}</div> }
}

/**
 * Unfolded calls drawn as their tools say: those whose tools name a group (`tool(…, { group })`), together once there
 * are more than it waits for, at the first one's place; the rest one by one.
 */
function grouped(blocks: Block[], results: Results, running: Slots, groupOf: (name: string) => ToolGroup | undefined) {
  const groups = new Map<ToolGroup['component'], { group: ToolGroup; blocks: Block[] }>()
  for (const block of blocks) {
    const group = groupOf(block.name ?? '')
    if (!group) continue
    const found = groups.get(group.component) ?? { group, blocks: [] }
    found.blocks.push(block)
    groups.set(group.component, found)
  }
  const together = [...groups.values()].filter((g) => g.blocks.length > g.group.after)
  if (!together.length) return steps(blocks, results, running)
  return blocks.flatMap((block, index) => {
    const mine = together.find((g) => g.blocks.includes(block))
    if (!mine) return steps([block], results, running).map((node) => <Fragment key={block.id ?? index}>{node}</Fragment>)
    if (mine.blocks[0] !== block) return []
    return [<CallGroup key={`group-${block.id ?? index}`} group={mine.group} blocks={mine.blocks} results={results} running={running} />]
  })
}

/** Calls drawn together by an extension's group (`ToolGroup`), each as its tool's view would get it. */
function CallGroup({ group, blocks, results, running }: { group: ToolGroup; blocks: Block[]; results: Results; running: Slots }) {
  const here = useContext(Here)
  const registry = useRegistry()
  const where = { machine: here.machine.id, thread: here.thread }
  const calls = blocks.map((block) => { const { state: _state, ...call } = callOf(here, block, results.get(block.id!), running.get(block.id!)); return call })
  const owner = toolOwner(registry, blocks[0]!.name ?? '', where)
  const Group = group.component
  return <><RevealMark ids={blocks.map((b) => b.id)} /><Contained name={owner?.extension ?? blocks[0]!.name ?? 'tools'} scope={owner?.profile}><Group machine={here.machine} thread={here.thread} calls={calls} /></Contained></>
}

/**
 * A titled part of a run (a task the agent reported): how it went, its title, and its outcome under it, all shown
 * folded; its steps under that, opened by hand (and drawn only then).
 */
const Task = memo(function Task({ part, results, running }: { part: WorkPart; results: Results; running: Slots }) {
  const [opened, setOpen] = useState(false)
  const status = part.status ?? 'success'
  const { stats: sum } = useRows()
  const { blocks, shown } = useUnfolded(part.blocks, results, running)
  const revealing = useRevealed(blocks)
  useEffect(() => { if (revealing) setOpen(true) }, [revealing])
  const open = opened || revealing
  const calls = blocks.filter((b) => b.type === 'toolCall')
  const stats = sum(calls, results)
  const summary = (
    <>
      {status === 'running' ? <StatusGlyph status={{ state: 'working' }} /> : <TaskIcon status={status} />}
      <span className="task__body">
        <span className="task__head">
          <span className="row__label row__summary task__title" title={part.title}>{part.title}</span>
          {blocks.length > 0 && <Chevron />}
          {(stats.added > 0 || stats.removed > 0) && <span className="row__meta"><DiffStat {...stats} /></span>}
        </span>
        {part.outcome && <span className="task__outcome">{part.outcome}</span>}
      </span>
    </>
  )
  if (!blocks.length) return <><div className={`steps task task--${status}`}><div className="row task__row">{summary}</div></div>{shown}</>
  return (
    <>
      <details className={`steps steps--run task task--${status}`} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary className="row task__row" aria-label={`${part.title} — ${TASK_LABELS[status]}`}>{summary}</summary>
        {open && <div className="run__steps">{steps(blocks, results, running)}</div>}
      </details>
      {shown}
    </>
  )
})

const TASK_LABELS: Record<WorkStatus, string> = { running: 'Running', success: 'Done', failure: 'Failed', inconclusive: 'Inconclusive', interrupted: 'Interrupted' }
const TASK_ICONS: Record<Exclude<WorkStatus, 'running'>, PhosphorIcon> = { success: CheckIcon, failure: XIcon, inconclusive: MinusIcon, interrupted: PauseIcon }
function TaskIcon({ status }: { status: Exclude<WorkStatus, 'running'> }) {
  const Glyph = TASK_ICONS[status]
  return <Glyph className="row__icon task__icon" size={14} weight="bold" aria-label={TASK_LABELS[status]} />
}

function Thinking({ text }: { text: string }) {
  return (
    <details className="step step--thinking">
      <summary className="row"><RowIcon thinking /><span className="row__label">Thinking</span><Chevron /></summary>
      <div className="step__thinking">{text}</div>
    </details>
  )
}

/** A call as its tool's row describes it, or as an extension draws it whole. */
const ToolCall = memo(function ToolCall({ block, result, slot }: { block: Block; result: ToolResult | undefined; slot: ReturnType<Slots['get']> }) {
  const here = useContext(Here)
  const registry = useRegistry()
  const where = { machine: here.machine.id, thread: here.thread }
  const call = callOf(here, block, result, slot)
  const Custom = toolView(registry, call.call.name, where)
  // Its row's parts are the extension's code too: drawn apart, whole or described.
  const owner = toolOwner(registry, call.call.name, where)
  const name = owner?.extension ?? call.call.name
  const mark = <RevealMark ids={[block.id]} />
  if (Custom) { const { state: _state, ...props } = call; return <>{mark}<Contained name={name} scope={owner?.profile}><Custom {...props} /></Contained></> }
  return <>{mark}<Contained name={name} scope={owner?.profile}><DescribedCall row={toolRow(registry, call.call.name, where)} call={call} /></Contained></>
})

/** Whether the call the transcript is asked to show (`RevealCall`) is one of `blocks`. */
function useRevealed(blocks: Block[]) {
  const call = useContext(RevealCall)
  return call !== undefined && blocks.some((b) => b.type === 'toolCall' && b.id === call)
}

/**
 * Where the call asked to be shown is, if it's one of `ids`: an empty mark of no height just before its row, for the
 * thread to scroll to (and light what follows it). Nothing for any other call.
 */
function RevealMark({ ids }: { ids: (string | undefined)[] }) {
  const call = useContext(RevealCall)
  return call !== undefined && ids.includes(call) ? <span className="reveal-mark" data-call={call} aria-hidden /> : null
}

/** A call, its result and how it runs, as tool rows (and an extension's view of the call) see them. */
function callOf(here: { machine: MachineEntry; thread: ThreadInfo }, block: Block, result: ToolResult | undefined, slot?: ReturnType<Slots['get']>): ToolRowCall {
  return {
    ...here,
    call: { id: block.id ?? '', name: block.name ?? '', arguments: (block.arguments ?? {}) as Record<string, unknown> },
    ...(result ? { result } : {}),
    ...(slot ? { live: { status: slot.status, ...(slot.output !== undefined ? { output: slot.output } : {}), details: slot.details } } : {}),
    // A parked call (sleeping, waiting) is still under way.
    state: result ? (result.isError ? 'error' : 'done') : slot && slot.status !== 'pending' && slot.status !== 'done' ? 'working' : 'idle',
  }
}

