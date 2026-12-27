// A diff's hunks grouped by intent, for a pane that shows changes (git's Changes, github's pull request): the quick
// model (`superego.complete`, tier `quick`) is shown the diff's hunks by id, bounded (each hunk cut to `HUNK_LINES`
// lines, the whole to `PROMPT_CHARS`; what's past that listed by file, with its ids and counts), and answers JSON
// groups of ids. Its answer is held strictly to the diff: every hunk exactly once, an id it doesn't know or names twice
// dropped, any it leaves out put in "Other changes". It only arranges the diff's own hunks, never writes a line of them.
// Groupings are kept by the diff, the prompt's version and the model choice: in memory, and as files in the extension's
// folder (`<dir>/intents/<hash>.json`, the newest `FILES` of them).
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { hunksOfDiff, OTHER_CHANGES, parseDiff, RpcError, type DiffHunk, type Intent, type IntentsAnswer } from '@superegotools/protocol'
import type { Completion, CompletionModelRequest, CompletionRequest, CompletionTarget } from './complete.ts'

/** The prompt's version: changing the prompt or how its answer is read changes it, so nothing kept from before is used. */
export const INTENTS_PROMPT_VERSION = 'intents-1'
/** A hunk is shown the model up to this many lines. */
export const HUNK_LINES = 120
/** The hunks shown in full come to at most this many characters; the rest are listed by file. */
export const PROMPT_CHARS = 120_000
/** The list of files past `PROMPT_CHARS` comes to at most this many characters; files past it are left to "Other changes". */
const OVERFLOW_CHARS = 16_000
/** A line of a hunk is shown up to this many characters (a minified file's line could fill the prompt alone). */
const LINE_CHARS = 300
/** At most this many groups are kept from an answer; the hunks of any after go to "Other changes". */
const MAX_GROUPS = 6

export const INTENTS_SYSTEM = `You group the hunks of a code change by intent, for a reviewer to read it one idea at a time.
You are shown the change's hunks, each under a heading "### <id> <path> (+added −removed)"; some may be listed only by file with their ids.
Answer with JSON only, no prose and no code fence: an array of 2 to 5 groups (1 if the change has a single purpose), each
{"title": "...", "why": "...", "hunks": ["<id>", ...]}
- title: what the group does, in at most 6 words, sentence case ("Parse hunks with stable ids").
- why: one plain sentence saying why it changed, for someone who hasn't seen the code.
- hunks: the ids of its hunks. Every id shown goes in exactly one group; never invent an id.
Order the groups as a reviewer should read them: foundations (types, helpers, data) before what uses them, tests and docs last.`

/** What the model is asked of `diff`: the system prompt, the prompt, and the diff's hunks the ids are of. */
export function intentRequest(diff: string): { system: string; prompt: string; hunks: DiffHunk[] } {
  const hunks = hunksOfDiff(parseDiff(diff))
  const shown: string[] = []
  let used = 0
  let at = 0
  for (; at < hunks.length; at++) {
    const hunk = hunks[at]!
    const lines = hunk.lines.slice(0, HUNK_LINES).map((line) => line.length > LINE_CHARS ? `${line.slice(0, LINE_CHARS)}…` : line)
    const more = hunk.lines.length - lines.length
    const block = [`### ${hunk.id} ${hunk.path} (+${hunk.added} −${hunk.removed})`, ...lines, ...more > 0 ? [`… ${more} more lines`] : []].join('\n')
    if (used + block.length > PROMPT_CHARS && shown.length) break
    shown.push(block)
    used += block.length + 2
  }
  // What didn't fit: each file by its path, its counts and its hunks' ids, while there's room for them.
  const rest = new Map<number, DiffHunk[]>()
  for (const hunk of hunks.slice(at)) (rest.get(hunk.file) ?? rest.set(hunk.file, []).get(hunk.file)!).push(hunk)
  const listed: string[] = []
  let listedChars = 0
  let unlisted = 0
  for (const group of rest.values()) {
    const added = group.reduce((n, h) => n + h.added, 0)
    const removed = group.reduce((n, h) => n + h.removed, 0)
    const line = `- ${group[0]!.path} (+${added} −${removed}): ${group.map((h) => h.id).join(', ')}`
    if (listedChars + line.length > OVERFLOW_CHARS) { unlisted++; continue }
    listed.push(line)
    listedChars += line.length + 1
  }
  const prompt = [
    `The change has ${hunks.length} hunk${hunks.length === 1 ? '' : 's'}.`,
    shown.join('\n\n'),
    ...listed.length ? [`These were too many to show; group them by their path:\n${listed.join('\n')}`] : [],
    ...unlisted ? [`(${unlisted} more file${unlisted === 1 ? '' : 's'} not listed.)`] : [],
  ].join('\n\n')
  return { system: INTENTS_SYSTEM, prompt, hunks }
}

/** A model's grouping held to the diff's hunks: the groups, and what was wrong with it (ids it made up, named twice, or left out). */
export type CheckedIntents = { intents: Intent[]; unknown: string[]; duplicate: string[]; missing: string[] }

/**
 * The groups in a model's answer (`text`), held to `hunks`: each group's title and why trimmed, its ids each the diff's
 * and in no group before it, in the diff's order; a group left with none dropped; every hunk named by none put in "Other
 * changes" (the answer's own group of that name, or one added last). Throws when there's no JSON array of groups in it.
 */
export function checkIntents(text: string, hunks: readonly DiffHunk[]): CheckedIntents {
  const order = new Map(hunks.map((h, i) => [h.id, i]))
  const groups = groupsIn(text)
  const placed = new Set<string>()
  const unknown: string[] = []
  const duplicate: string[] = []
  const intents: Intent[] = []
  const left: string[] = []
  for (const [i, group] of groups.entries()) {
    const ids: string[] = []
    for (const id of Array.isArray(group?.hunks) ? group.hunks : []) {
      if (typeof id !== 'string' || !order.has(id)) { unknown.push(String(id)); continue }
      if (placed.has(id)) { duplicate.push(id); continue }
      placed.add(id)
      ids.push(id)
    }
    ids.sort((a, b) => order.get(a)! - order.get(b)!)
    const title = typeof group?.title === 'string' ? group.title.trim().slice(0, 80) : ''
    if (!ids.length) continue
    // Past the most groups kept, or untitled: theirs go with what's left out.
    if (i >= MAX_GROUPS || !title) { left.push(...ids); continue }
    intents.push({ title, why: typeof group?.why === 'string' ? group.why.trim().slice(0, 300) : '', hunks: ids })
  }
  const missing = hunks.map((h) => h.id).filter((id) => !placed.has(id))
  const other = [...left, ...missing]
  if (other.length) {
    const own = intents.find((g) => g.title.toLowerCase() === OTHER_CHANGES.toLowerCase())
    const into = own ?? { title: OTHER_CHANGES, why: 'Changes not placed in a group above.', hunks: [] }
    into.hunks = [...into.hunks, ...other].sort((a, b) => order.get(a)! - order.get(b)!)
    if (!own) intents.push(into)
  }
  return { intents, unknown, duplicate, missing }
}

/** The array of groups in a model's answer: the JSON in it, fenced or not, bare or as `{ groups }` / `{ intents }`. */
function groupsIn(text: string): any[] {
  const unfenced = text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '')
  const from = unfenced.search(/[[{]/)
  const to = Math.max(unfenced.lastIndexOf(']'), unfenced.lastIndexOf('}'))
  let parsed: unknown
  try { parsed = from >= 0 && to > from ? JSON.parse(unfenced.slice(from, to + 1)) : undefined } catch { parsed = undefined }
  const array = Array.isArray(parsed) ? parsed
    : parsed && typeof parsed === 'object' ? ((parsed as { groups?: unknown }).groups ?? (parsed as { intents?: unknown }).intents) : undefined
  if (!Array.isArray(array)) throw new RpcError('model_failed', `The grouping wasn't JSON groups: ${text.slice(0, 120) || '(nothing)'}`)
  return array
}

/** A grouping kept: its groups, the model that wrote them, and when. */
export type KeptIntents = { intents: Intent[]; model: string; at: number }

/**
 * Groupings kept by key (`IntentCache.key`): the latest `memory` in memory, the latest `files` as JSON files in `dir`
 * (the oldest deleted as more are written). A file that doesn't read is a miss, logged.
 */
export class IntentCache {
  private readonly kept = new Map<string, KeptIntents>()
  private readonly dir: string
  private readonly memory: number
  private readonly files: number
  constructor(dir: string, { memory = 32, files = 200 }: { memory?: number; files?: number } = {}) {
    this.dir = dir
    this.memory = memory
    this.files = files
  }

  /** The key of `diff` grouped by `model` (the thread's, `provider/model`), with this prompt. */
  static key(model: string, diff: string) {
    return createHash('sha256').update(INTENTS_PROMPT_VERSION).update('\0').update(model).update('\0').update(diff).digest('hex')
  }

  async get(key: string): Promise<KeptIntents | undefined> {
    const held = this.kept.get(key)
    if (held) { this.remember(key, held); return held }
    const file = join(this.dir, `${key}.json`)
    let text: string
    try { text = await readFile(file, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`intents: reading ${file}:`, error)
      return undefined
    }
    try {
      const read = JSON.parse(text) as KeptIntents
      if (!Array.isArray(read.intents) || typeof read.model !== 'string') throw new Error('not a grouping')
      this.remember(key, read)
      // Read again: it's the newest, last to go.
      const now = new Date()
      await utimes(file, now, now).catch((error: unknown) => console.error(`intents: touching ${file}:`, error))
      return read
    } catch (error) {
      console.error(`intents: ${file} doesn't read; grouping again:`, error)
      return undefined
    }
  }

  /** Keep a grouping: in memory, and written to its file (written whole, then the oldest past `files` deleted). */
  async set(key: string, value: KeptIntents) {
    this.remember(key, value)
    await mkdir(this.dir, { recursive: true })
    const file = join(this.dir, `${key}.json`)
    const temp = `${file}.${process.pid}.tmp`
    await writeFile(temp, JSON.stringify(value))
    await rename(temp, file)
    await this.prune()
  }

  private remember(key: string, value: KeptIntents) {
    this.kept.delete(key)
    this.kept.set(key, value)
    while (this.kept.size > this.memory) this.kept.delete(this.kept.keys().next().value!)
  }

  private async prune() {
    const names = (await readdir(this.dir)).filter((name) => /^[0-9a-f]{64}\.json$/.test(name))
    if (names.length <= this.files) return
    const aged = await Promise.all(names.map(async (name) => ({ name, at: (await stat(join(this.dir, name)).catch(() => undefined))?.mtimeMs ?? 0 })))
    aged.sort((a, b) => a.at - b.at)
    for (const { name } of aged.slice(0, aged.length - this.files)) await unlink(join(this.dir, name)).catch((error: unknown) => console.error(`intents: deleting ${name}:`, error))
  }
}

/** What a grouping is asked: the diff, the model it's kept by (when not resolved via `resolve`), the thread it's for, and whether to ask the model now. */
export type IntentAsk = {
  diff: string
  /** The model it's grouped by, for the key when `resolve` isn't provided. */
  model?: string
  thread?: string
  /** The user said to (Group by intent): the model is asked when nothing is kept. Else nothing kept is `ungrouped`. */
  group?: boolean
  signal?: AbortSignal
}

/**
 * Groups diffs by intent for one extension: kept in `dir/intents`, asked of the model through `complete`
 * (`superego.complete`) only when the user says to. One grouping of a diff at a time: asked again meanwhile, it's the
 * same answer. When `resolve` (`superego.completeModel`) is supplied, it determines both the cache key and what
 * `ungrouped` reports upfront.
 */
export function intentGrouper({ complete, resolve, dir }: {
  complete(request: CompletionRequest): Promise<Completion>
  resolve?(request: CompletionModelRequest): Promise<CompletionTarget>
  dir: string
}) {
  const cache = new IntentCache(join(dir, 'intents'))
  const going = new Map<string, Promise<IntentsAnswer>>()
  return {
    cache,
    async group({ diff, model, thread, group, signal }: IntentAsk): Promise<IntentsAnswer> {
      const target = resolve ? await resolve({ ...thread ? { thread } : {}, tier: 'thread' }) : undefined
      if (target && 'unavailable' in target) {
        if (!intentRequest(diff).hunks.length) return { state: 'grouped', diff, intents: [], model: '', cached: false }
        if (!group) return { state: 'ungrouped', diff, unavailable: target.unavailable }
        throw new RpcError('no_model', target.unavailable.message, target.unavailable.hint ? { hint: target.unavailable.hint } : undefined)
      }
      const resolvedModel = target ? target.model : (model ?? 'default')
      const key = IntentCache.key(resolvedModel, diff)
      // A grouping under way is the answer, asked to group or not. Looked at before anything is awaited: a grouping
      // asked for first is under way (in `going`) from the moment it's asked, its own cache read included, so one asked
      // after it never answers `ungrouped` because its read came back first.
      const already = going.get(key)
      if (already) return already
      const keptOrEmpty = async (): Promise<IntentsAnswer | undefined> => {
        const kept = await cache.get(key)
        if (kept) return { state: 'grouped', diff, intents: kept.intents, model: kept.model, cached: true }
        if (!intentRequest(diff).hunks.length) return { state: 'grouped', diff, intents: [], model: '', cached: false }
        return undefined
      }
      const ungrouped = (): IntentsAnswer => target
        ? { state: 'ungrouped', diff, model: target.model, by: target.by }
        : { state: 'ungrouped', diff }
      if (!group) return keptOrEmpty().then((answer) => answer ?? going.get(key) ?? ungrouped())
      const work = (async (): Promise<IntentsAnswer> => {
        const known = await keptOrEmpty()
        if (known) return known
        const { system, prompt, hunks } = intentRequest(diff)
        const reply = await complete({ ...thread ? { thread } : {}, tier: 'thread', system, prompt, maxTokens: 4000, ...signal ? { signal } : {} })
        let checked: CheckedIntents
        try { checked = checkIntents(reply.text, hunks) } catch (error) {
          if (reply.truncated) throw new RpcError('model_failed', `${reply.model} ran out of room grouping ${hunks.length} hunks`)
          throw error
        }
        if (checked.unknown.length || checked.duplicate.length) console.warn(`intents: ${reply.model} named hunks it wasn't shown (${checked.unknown.join(', ') || 'none'}) or twice (${checked.duplicate.join(', ') || 'none'}): dropped`)
        // Kept for next time; a grouping that can't be written is still this answer, the failure logged.
        await cache.set(key, { intents: checked.intents, model: reply.model, at: Date.now() }).catch((error: unknown) => console.error('intents: keeping a grouping:', error))
        return { state: 'grouped', diff, intents: checked.intents, model: reply.model, cached: false }
      })().finally(() => going.delete(key))
      going.set(key, work)
      return work
    },
  }
}

/** The model a grouping is kept by: the thread's (which `tier: 'thread'` runs on), else `default` (this machine's). */
export const intentModel = (thread?: { provider?: string; model?: string }) =>
  thread?.model ? `${thread.provider ?? ''}/${thread.model}` : 'default'
