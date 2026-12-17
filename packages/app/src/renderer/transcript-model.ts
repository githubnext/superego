// Pure transcript item pipeline: turning committed entries and streaming partial messages into the list of items
// Transcript renders (detailed, standard/batched, quiet), plus tool-result extraction and entry classification.
import type { EntryRecord, LiveState } from '@earendil-works/pi-durable'
import { MESSAGE_ENTRY, NOTE_ENTRY, type MessageData, type Note } from '@superegotools/protocol'
import type { ToolRowCall, WorkBlock as Block, WorkPart } from './extension-api.ts'
import type { ImageItem } from './images.tsx'
import { plainLine } from './waiting.tsx'

/** A message in the conversation, as the model sees it. */
export type Message = { role: string; content: string | Block[]; stopReason?: string; toolCallId?: string; isError?: boolean; details?: unknown; timestamp?: number }

/** A tool call's result, as tool rows and extensions' views of the call see it (`ToolCallProps.result`). */
export type ToolResult = NonNullable<ToolRowCall['result']>
export type Results = Map<string, ToolResult>
export type Slots = Map<string, NonNullable<LiveState['tools']>[number]>

/**
 * What a transcript shows, in order: your messages (and extensions' entries), the agent's text, and runs of work
 * (thinking and tool calls back to back, even across the agent's turns). Text in a turn that goes on to call tools is
 * narration; the text that ends a turn is the answer.
 */
export type Item =
  | { type: 'batch'; quiet?: boolean; key: string; items: Item[]; updates: number; steps: number; title: string | undefined }
  | { type: 'error'; key: string; text: string }
  | { type: 'entry'; key: string; entry: EntryRecord }
  | { type: 'text'; key: string; text: string; narration: boolean; streaming?: boolean }
  // `answered`: the agent replied or committed a silent stop.
  | { type: 'work'; key: string; blocks: Block[]; answered?: boolean; part?: WorkPart }
  | { type: 'end'; key: string; blocks: Block[] }
  | { type: 'working'; key: string; blocks: Block[]; since: number | undefined; waiting?: string | undefined }

export const blocks = (message: Message | undefined): Block[] =>
  !message ? [] : typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content

/**
 * An image block of an entry's first message, to show: read from its machine by where it is, or from its pixels when
 * its daemon sent them (one from before `image.read`).
 */
export type ImageBlock = { mimeType?: string; width?: number; height?: number; data?: string }
export function imageIn(block: ImageBlock, entry: number, index: number, name: string): ImageItem {
  const size = block.width && block.height ? { width: block.width, height: block.height } : {}
  const mimeType = block.mimeType ?? 'image/png'
  return block.data
    ? { name, url: `data:${mimeType};base64,${block.data}`, mimeType, ...size }
    : { name, entry: { id: entry, message: 0, block: index }, mimeType, ...size }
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

/** A message's first line, as plain words for a folded one's line: links as their text, without Markdown's marks. */
export function foldedLine(text: string): string {
  const first = text.split('\n').map((line) => line.trim()).find((line) => line && !/^(-{3,}|\*{3,}|_{3,})$/.test(line)) ?? ''
  return plainLine(first.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^(>\s*)+|^[-*+]\s+|^\d+[.)]\s+/, ''))
}

/**
 * Where the model's context started over, as the transcript shows it: a compaction (its summary of what came before)
 * or a reset (the handoff it carried, if any). Both are user messages to the model, but nobody sent them.
 */
export type NewContextOf = { kind: 'compaction' | 'reset'; text: string }
export function contextOf(entry: Pick<EntryRecord, 'kind' | 'model'>): NewContextOf | undefined {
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

export function appendAssistant(items: Item[], message: Message, key: string, streaming = false) {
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

/** Flatten committed `entries` only, returning trailing open-turn state (`turn`, `since`, `boundaries`) for the streaming tail. */
export function flattenEntries(entries: readonly EntryRecord[]): { items: Item[]; turn: Block[]; since: number | undefined; boundaries: Item[] } {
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
    if (message?.role === 'assistant') {
      const content = blocks(message)
      // A committed silent stop completes the work. Its thinking (including redacted blocks)
      // isn't an answer or another step. Calls and interrupted runs never qualify.
      if (message.stopReason === 'stop' && content.every((b) => b.type === 'thinking' || (b.type === 'text' && !b.text?.trim()))) {
        const last = items.at(-1)
        if (last?.type === 'work') last.answered = true
        continue
      }
      pass()
      appendAssistant(items, message, String(entry.id))
      turn.push(...content)
    } else if (message?.role === 'toolResult' || entry.kind === 'pi.system') continue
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

/** Only known agent producers. `by` and even `from` can also accompany a person's instructions
 * (Lead's Send back). A report covering several children has no `from`, including in old histories. */
function backgroundMessage({ by, from, failed, exposure }: MessageData) {
  return !failed && !exposure && (by === 'thread-reports' || (by === 'thread-tools' && Boolean(from)))
}

/** A quiet, non-failing, non-interactive notice with no custom renderer. */
function isQuietNote(entry: EntryRecord, note: Partial<Note> | undefined, custom: (entry: EntryRecord) => boolean): boolean {
  return Boolean(note?.by && note.quiet === true && !note.held && !note.failed && !note.actions?.length && !custom(entry))
}

/** A background message from another agent (not the thread's opening brief, and not drawn by a custom reader). */
function isBackgroundEntry(entry: EntryRecord, opening: string | number | undefined, custom: (entry: EntryRecord) => boolean): boolean {
  return entry.kind === MESSAGE_ENTRY && entry.id !== opening && backgroundMessage((entry.data ?? {}) as MessageData) && !custom(entry)
}

// Tool progress belongs to calls, not to the last row (which owns the activity indicator).
export function hasRunningCall(item: Item, running: Slots): boolean {
  if (!running.size) return false
  if (item.type === 'batch') return item.items.some((child) => hasRunningCall(child, running))
  return item.type === 'work' && item.blocks.some((block) => block.id && running.has(block.id))
}

// Quiet shows what's the user's: answers, questions, prominent calls, a task that failed. A call that failed is the
// agent's to deal with, so it folds like any step. Divide before splitting so a question never cuts a task off from its finish marker.
export function quietItems(items: Item[], { opening, custom, parts }: {
  opening: string | number | undefined; results: Results; custom(entry: EntryRecord): boolean; parts(blocks: Block[], active: boolean, answered?: boolean): WorkPart[]
}, prominent: (name: string) => boolean, active: boolean, previous?: string) {
  const out: Item[] = []
  const fold = (item: Item, steps: number) => {
    let batch = out.at(-1)
    if (batch?.type !== 'batch') {
      batch = { type: 'batch', key: `quiet:${out.at(-1)?.key ?? previous ?? 'start'}`, items: [], steps: 0, updates: 0, title: undefined, quiet: true }
      out.push(batch)
    }
    batch.items.push(item)
    batch.steps += steps
    if (item.type === 'entry') batch.updates++
  }
  for (const item of items) {
    if (item.type === 'end') continue
    if (item.type === 'entry') {
      const { entry } = item
      const note = entry.kind === NOTE_ENTRY ? entry.data as Note | undefined : undefined
      const process = note?.by === 'processes' && note.kind === 'processes.report' && (note.data as { failed?: boolean } | undefined)?.failed === false
      const routine = note
        ? (!note.failed && !note.held && !note.actions?.length && process) || isQuietNote(entry, note, custom)
        : isBackgroundEntry(entry, opening, custom)
      if (routine) { fold(item, 0); continue }
    }
    if (item.type !== 'work') { out.push(item); continue }
    const divided = parts(item.blocks, active && item === items.at(-1), item.answered)
    for (const [i, part] of divided.entries()) {
      let routine: Block[] = []
      // Keep one title and verdict per task; later stretches are just its remaining steps.
      let first = true
      const flush = () => {
        if (!routine.length && !(first && part.title !== undefined)) return
        const key = `${item.blocks[0]?.id ?? item.key}:${i}:${first ? 'start' : out.at(-1)?.key}`
        const piece = first ? { ...part, blocks: routine } : { blocks: routine }
        fold({ type: 'work', key, blocks: routine, part: piece }, routine.filter((b) => b.type === 'toolCall').length)
        first = false
        routine = []
      }
      for (const block of part.blocks) {
        if (block.type === 'toolCall' && prominent(block.name ?? '')) {
          flush()
          out.push({ type: 'work', key: `call:${block.id}`, blocks: [block] })
          continue
        }
        routine.push(block)
      }
      flush()
      if (part.status === 'failure') out.push({ type: 'error', key: `failure:${item.key}:${i}`, text: part.outcome || part.title || 'Task failed' })
    }
  }
  return out
}

/** Fold only known background inputs and their routine prefix. Decide a turn as a whole before joining
 * neighbours: a question or failure can arrive after its work. An answer stays outside, with its turn's
 * step footer moved into the disclosure rather than repeated after the answer. */
export function batched(items: Item[], { opening, shown, results, blocked, parts, custom }: {
  custom(entry: EntryRecord): boolean
  opening: string | number | undefined; shown(tool: string): boolean; results: Results; blocked: boolean; parts(blocks: Block[]): WorkPart[]
}): Item[] {
  const out: Item[] = []
  let stretch: Item[] = []
  let updates = 0
  let steps = 0
  let title: string | undefined
  const close = () => {
    if (updates) out.push({ type: 'batch', key: `batch:${stretch[0]!.key}`, items: stretch, updates, steps, title })
    else out.push(...stretch)
    stretch = []
    updates = steps = 0
    title = undefined
  }
  let turn: Item[] = []
  let background = false
  const flush = (last = false) => {
    if (!turn.length) return
    if (!background) {
      close()
      out.push(...turn)
      turn = []
      return
    }
    let routine = !(last && blocked)
    let count = 0
    let task: string | undefined
    const answer = turn.findIndex((item) => item.type === 'text' && !item.narration)
    const visible: Item[] = []
    for (const [index, item] of turn.entries()) {
      visible.push(item)
      if (item.type !== 'work') continue
      if (answer >= 0 && index > answer) routine = false
      for (const block of item.blocks) {
        if (block.type !== 'toolCall') continue
        const unfolded = shown(block.name ?? '')
        if (unfolded) routine = false
        const result = results.get(block.id ?? '')
        if (result?.isError) {
          routine = false
          if (!unfolded) visible.push({ type: 'error', key: `error:${block.id}`, text: result.text || `${block.name} failed` })
        }
      }
      const divided = parts(item.blocks)
      if (divided.some((part) => part.status === 'failure')) routine = false
      task = divided.findLast((part) => part.status === 'running')?.title
      for (const part of divided) count += part.blocks.filter((b) => b.type === 'toolCall').length
    }
    if (routine) {
      updates++
      steps += count
      title = task
      if (answer < 0) stretch.push(...turn)
      else {
        stretch.push(...turn.slice(0, answer))
        const rest = turn.slice(answer)
        if (rest.at(-1)?.type === 'end') stretch.push(rest.pop()!)
        close()
        out.push(...rest)
      }
    } else {
      close()
      out.push(...visible)
    }
    turn = []
    background = false
  }
  for (const item of items) {
    if (item.type === 'entry') {
      const { entry } = item
      const note = entry.kind === NOTE_ENTRY ? entry.data as Partial<Note> | undefined : undefined
      const message = entry.model?.[0] as Message | undefined
      // Waking is independent of quiet: Lead also wakes for problems without setting `failed`.
      const quiet = isQuietNote(entry, note, custom)
      if (message?.role === 'user' && (entry.kind === MESSAGE_ENTRY || note?.wake)) {
        flush()
        background = note ? quiet : isBackgroundEntry(entry, opening, custom)
      } else if (!quiet || note?.wake) {
        flush()
        close()
      } else if (!turn.length || !background) {
        flush()
        stretch.push(item)
        continue
      }
    }
    turn.push(item)
  }
  flush(true)
  close()
  return out
}

export type BatchItem = Extract<Item, { type: 'batch' }>
export type WorkItem = Extract<Item, { type: 'work' }>

export type QuietOptions = {
  opening: string | number | undefined
  results: Results
  custom(entry: EntryRecord): boolean
  parts(blocks: Block[], active: boolean, answered?: boolean): WorkPart[]
}

/**
 * How the streaming tail attaches to the end of committed history:
 * - `append`: committed history renders as-is; `visible` items follow it.
 * - `extend-batch`: quiet mode's trailing committed batch absorbs live quiet work (`batch` replaces it, active while
 *   nothing has surfaced past it); `visible` items follow it.
 * - `stream-batch`: standard mode's trailing committed batch stays active and receives any leading live `work` run as
 *   its `partial`; `visible` items follow it.
 */
export type StreamingTail =
  | { kind: 'append'; visible: Item[] }
  | { kind: 'extend-batch'; batch: BatchItem; active: boolean; visible: Item[] }
  | { kind: 'stream-batch'; partial: WorkItem | undefined; visible: Item[] }

/** Build the streaming tail (merged trailing work, live partial message, pending boundaries and Working row) and how it joins committed history. */
export function streamingTail({
  quiet,
  liveRun,
  working,
  waiting,
  since,
  previous,
  mergedWork,
  boundaries,
  turn,
  partial,
  partialBlocks,
  options,
  prominent,
}: {
  quiet: boolean
  liveRun: boolean
  working: boolean
  waiting: string | undefined
  since: number | undefined
  previous: Item | undefined
  mergedWork: WorkItem | undefined
  boundaries: Item[]
  turn: Block[]
  partial: Message | undefined
  partialBlocks: Block[]
  options: QuietOptions
  prominent: (name: string) => boolean
}): StreamingTail {
  const items: Item[] = []
  if (mergedWork) items.push({ type: 'work', key: mergedWork.key, blocks: [...mergedWork.blocks] })
  let pendingBoundaries = [...boundaries]
  const pass = () => { if (pendingBoundaries.length) { items.push(...pendingBoundaries); pendingBoundaries = [] } }
  if (partial) {
    pass()
    appendAssistant(items, partial, 'live', true)
  }
  const trailingBatch = (working || Boolean(partial)) && !boundaries.length && previous?.type === 'batch' ? previous : undefined
  if (quiet) {
    pass()
    // Only reclassify the streaming tail. Extend the last disclosure rather than adding one per generation.
    const visible = quietItems(items, options, prominent, liveRun, previous?.key)
    if (trailingBatch) {
      const first = visible[0]
      const batch = first?.type === 'batch'
        ? { ...trailingBatch, items: [...trailingBatch.items, ...first.items], steps: trailingBatch.steps + first.steps, updates: trailingBatch.updates + first.updates }
        : trailingBatch
      if (first?.type === 'batch') visible.shift()
      return { kind: 'extend-batch', batch, active: !visible.length, visible }
    }
    if (working && !visible.length) visible.push({ type: 'working', key: 'working', blocks: [], since, waiting })
    return { kind: 'append', visible }
  }
  if (trailingBatch) {
    pass()
    const partialWork = items[0]?.type === 'work' ? items[0] : undefined
    return { kind: 'stream-batch', partial: partialWork, visible: partialWork ? items.slice(1) : items }
  }
  if (working) {
    pass()
    items.push({ type: 'working', key: 'working', blocks: [...turn, ...partialBlocks], since, waiting })
  }
  pass()
  return { kind: 'append', visible: items }
}

const sameBlocks = (a: Block[], b: Block[]) => a.length === b.length && a.every((block, i) => block === b[i])

const samePart = (a: WorkPart | undefined, b: WorkPart | undefined) =>
  a === b || (a !== undefined && b !== undefined && a.title === b.title && a.status === b.status && a.outcome === b.outcome && sameBlocks(a.blocks, b.blocks))

/** Whether two items draw the same: the same entry, text or blocks (each the same object). */
export function sameItem(a: Item, b: Item): boolean {
  if (a === b) return true
  if (a.type !== b.type) return false
  switch (a.type) {
    case 'batch': {
      const t = b as typeof a
      return a.quiet === t.quiet && a.steps === t.steps && a.title === t.title && a.updates === t.updates &&
        a.items.length === t.items.length && a.items.every((item, i) => sameItem(item, t.items[i]!))
    }
    case 'error': return a.text === (b as typeof a).text
    case 'entry': return a.entry === (b as typeof a).entry
    case 'text': {
      const t = b as typeof a
      return a.text === t.text && a.narration === t.narration && a.streaming === t.streaming
    }
    case 'work': {
      const t = b as typeof a
      return a.answered === t.answered && sameBlocks(a.blocks, t.blocks) && samePart(a.part, t.part)
    }
    case 'working': {
      const t = b as typeof a
      return a.since === t.since && a.waiting === t.waiting && sameBlocks(a.blocks, t.blocks)
    }
    case 'end': return sameBlocks(a.blocks, (b as typeof a).blocks)
  }
}
