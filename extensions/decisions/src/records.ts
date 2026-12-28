// A project's decisions as the machine that has them keeps them (`Truth`), and everything that may happen to one: each a
// function from one truth to the next that checks what it's done to as it stands then, so kept.ts can run them one at a
// time in the write itself. Pure. Whatever can't be done is a `Refused`, in words for whoever asked.
import { currentDecision, decisionName, questionLine, standingFor, type Decision, type DecisionThread } from '@superegotools/protocol'
import { isLikeNumber, newestFirst } from './shared.ts'

export class Refused extends Error {}
const refuse = (why: string): never => { throw new Refused(why) }

/** A change the user sent with a message (its `request`), done once that very message is in its thread. */
export type Prepared = { request: string; ids: string[]; text: string; at: number; thread: DecisionThread }
/** `last`: the highest number given. */
export type Truth = { rev: number; last: number; decisions: Decision[]; prepared: Record<string, Prepared> }
export const NONE: Truth = { rev: 0, last: 0, decisions: [], prepared: {} }

export type Words = { choice: string; instead?: string; why?: string }
/** One as it's made: its number, revision and state are for here to say. */
export type Made = Pick<Decision, 'id' | 'at' | 'about'> & Partial<Pick<Decision, 'thread' | 'parent'>> & { replaces?: string }
/** The user's answer to a question that asked for a standing choice. `replaces`: what it was to replace (an id or a number). */
export type Answered = Made & { question: string; answer: string; on?: 'board' | 'thread' }

// ── Words ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export const MOST = { choice: 160, instead: 160, why: 400, question: 8_000, answer: 4_000, about: 160, title: 200, name: 200, prepared: 7 * 24 * 60 * 60_000, taken: 200, note: 400 }
const line = (value: string) => value.replace(/\s+/g, ' ').trim()

/** Words as they're kept: trimmed, a line each, no full stop on what's chosen; refused where nothing's left, or too much is. */
export function words(field: keyof Words, value: string): string {
  const said = field === 'why' ? line(value) : line(value).replace(/\.+$/, '').replace(field === 'instead' ? /^instead of /i : /$^/, '').trim()
  if (!/[\p{L}\p{N}]/u.test(said)) refuse(`\`${field}\` says nothing`)
  if (said.length > MOST[field]) refuse(`\`${field}\` is too long: ${MOST[field]} characters at most`)
  return said
}
const said = (value: string, most: number, what: string) => {
  const text = value.trim()
  if (!text) refuse(`${what} needs some words`)
  if (text.length > most) refuse(`${what} is too long: ${most} characters at most`)
  return text
}

// ── Whether it's one ──────────────────────────────────────────────────────────────────────────────────────────────
// Total: whatever it's given, an answer and no throw.
type Check = (value: unknown) => boolean
const isText: Check = (v) => typeof v === 'string' && v.trim() !== ''
const isString: Check = (v) => typeof v === 'string'
const isId: Check = (v) => typeof v === 'string' && /^[\w:.-]{1,200}$/.test(v)
const isOwnId: Check = (v) => isId(v) && !isLikeNumber(v as string)
const isTime: Check = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0
const isCount: Check = (v) => Number.isSafeInteger(v) && (v as number) > 0
const isTrue: Check = (v) => v === true
const among = (...all: unknown[]): Check => (v) => all.includes(v)
const listOf = (ok: Check): Check => (v) => Array.isArray(v) && v.every((one) => ok(one))
const shape = (must: Record<string, Check>, may: Record<string, Check> = {}): Check => (v) => Boolean(wrongIn(v, must, may) === undefined)
/** The first field that isn't as it must be; '' for what has no fields. */
function wrongIn(v: unknown, must: Record<string, Check>, may: Record<string, Check>): string | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return ''
  const has = v as Record<string, unknown>
  return Object.keys(must).find((key) => !must[key]!(has[key])) ?? Object.keys(may).find((key) => has[key] !== undefined && !may[key]!(has[key]))
}
const isThread = shape({ machine: isId, id: isId, title: isString })
const MUST = {
  id: isOwnId, choice: isText, state: among('decided', 'changed'), by: among('agent', 'user'), at: isTime, rev: isTime, words: isCount, about: listOf(isString),
}
const MAY = {
  // What the first version weighed one by, kept as it was: every decision weighs the same now.
  weight: among('direction', 'notable'),
  number: isCount, names: listOf(isText), instead: isText, why: isString, thread: isThread, parent: shape({ machine: isId, id: isId }), opened: isTrue,
  question: isText, answer: shape({ text: isText, at: isTime }, { on: among('board', 'thread') }),
  replaces: listOf(isId), to: isId, changedBy: among('agent', 'user'), taken: isString, seen: isTime, ended: isTime, clearedFrom: listOf(isId),
}
/** Why something isn't a decision this version can keep, if it isn't. */
export function problemOf(value: unknown): string | undefined {
  const wrong = wrongIn(value, MUST, MAY)
  return wrong === undefined ? undefined : wrong ? `its ${wrong} isn’t one` : 'it isn’t one'
}

/**
 * A record as the first version kept it, when what was asked of the user was a record too, numbered as a decision
 * (`asked`, a go-ahead `once`, or answered): `decision`, what it is now, unless it's no decision (open, closed, a
 * go-ahead); `asked`, whether it was a question, kept as it was among what was asked (`Kept.asked`). Anything else as it is.
 */
export function upgrade(old: unknown): { decision?: unknown; asked: boolean } {
  if (!old || typeof old !== 'object' || Array.isArray(old)) return { decision: old, asked: false }
  const { once, options: _o, images: _i, open: _p, call: _c, via: _v, over: _r, answer, ...rest } = old as Record<string, unknown> & { answer?: { text?: unknown; at?: unknown; by?: unknown; on?: unknown } }
  const asked = rest.question !== undefined
  // Open, a go-ahead (or the user's change of one), or closed by an agent: waiting on the user or gone by, never what stands.
  if (rest.state === 'asked' || once || (answer && answer.by !== 'user')) return { asked: true }
  return { decision: { ...rest, ...(answer ? { answer: { text: answer.text, at: answer.at, by: answer.by, ...(answer.on === 'board' || answer.on === 'thread' ? { on: answer.on } : {}) } } : {}) }, asked }
}
/** Whether it's a record only the first version kept so: a question, open or answered (`state: 'asked'`, `once`, `via`). */
const isOld = (d: unknown) => Boolean(d && typeof d === 'object' && ((d as { state?: unknown }).state === 'asked' || 'once' in d || 'via' in d))
/**
 * A list as this version keeps it (`upgrade`, each), where it still has what only the first version kept; else nothing,
 * so it's done once, whatever the file's version says. One that a dropped one replaced (a go-ahead over D3) stands again:
 * nothing stands in its place.
 */
export function upgradeAll(all: readonly unknown[]): { decisions: unknown[]; asked: unknown[] } | undefined {
  if (!all.some(isOld)) return undefined
  const now = all.map((d) => ({ was: d, ...upgrade(d) }))
  const dropped = new Set(now.flatMap((d) => d.decision === undefined ? [(d.was as { id?: unknown }).id] : []))
  const decisions = now.flatMap(({ decision: d }) => {
    if (d === undefined) return []
    const { to, changedBy: _, ...rest } = d as { to?: unknown; changedBy?: unknown; state?: unknown }
    return [to !== undefined && dropped.has(to) ? { ...rest, state: 'decided' } : d]
  })
  return { decisions, asked: now.filter((d) => d.asked).map((d) => d.was) }
}
export const isPrepared = shape({ request: isString, ids: listOf(isId), text: isText, at: isTime, thread: isThread })

// ── What happens to them ──────────────────────────────────────────────────────────────────────────────────────────
export const nameOf = (d: Decision) => decisionName(d) ?? `“${d.choice}”`
const find = (t: Truth, id: string): Decision => t.decisions.find((d) => d.id === id) ?? refuse('That decision is gone')
/** The truth with some of its records changed, each at the new revision, and more after them, numbered. */
function edit(t: Truth, change: (d: Decision) => Decision, add: Omit<Decision, 'rev' | 'number'>[] = []): Truth {
  const rev = t.rev + 1
  let { last } = t
  const decisions = t.decisions.map((d) => { const next = change(d); return next === d ? d : { ...next, rev } })
  for (const d of add) decisions.push({ ...d, number: ++last, rev })
  return { ...t, rev, last, decisions }
}
const replaced = (d: Decision, to: string, by: 'agent' | 'user'): Decision => ({ ...d, state: 'changed', to, changedBy: by })
const gone = (t: Truth, d: Decision) => { const now = currentDecision(t.decisions, d); return `${nameOf(d)} no longer stands${now.id !== d.id ? `: ${nameOf(now)} does` : ''}` }
/** One an agent may change, as it stands now: not the user's, nor one that's gone. */
function own(t: Truth, id: string, what: string): Decision {
  const d = find(t, id)
  if (d.by === 'user') refuse(`${nameOf(d)} is the user’s: you can’t ${what}`)
  if (d.state === 'changed') refuse(gone(t, d))
  return d
}
const about = (of: readonly string[]) => of.map(line).filter(Boolean).slice(0, 8)
const wordsOf = (w: Partial<Words>): Partial<Words> =>
  Object.fromEntries((['choice', 'instead', 'why'] as const).flatMap((field) => w[field] === undefined ? [] : [[field, words(field, w[field])]]))

/** An agent's choice, on record; the same `id` again is the same one. */
export function decide(t: Truth, { replaces, ...made }: Made, w: Words): Truth {
  if (t.decisions.some((d) => d.id === made.id)) return t
  const old = replaces === undefined ? undefined : own(t, replaces, 'replace it')
  return edit(t, (d) => d === old ? replaced(d, made.id, 'agent') : d, [{
    ...made, ...wordsOf(w) as Words, about: about(made.about), by: 'agent', state: 'decided', words: 1, ...(old ? { replaces: [old.id] } : {}),
  }])
}
/**
 * The user's answer to a question that asked for a standing choice, kept as theirs; the same `id` again is the same one.
 * It replaces what stands by now where `replaces` was: nothing, where that was taken back.
 */
export function keep(t: Truth, { replaces, question, answer, on, ...made }: Answered): Truth {
  if (t.decisions.some((d) => d.id === made.id)) return t
  const asked = said(question, MOST.question, 'A question')
  const old = replaces === undefined ? undefined : standingFor(t.decisions, replaces)
  return edit(t, (d) => d === old ? replaced(d, made.id, 'user') : d, [{
    ...made, about: about(made.about), by: 'user', state: 'decided', words: 1, seen: 1, question: asked, choice: questionLine(asked) || 'A question',
    answer: { text: said(answer, MOST.answer, 'An answer'), at: made.at, ...(on ? { on } : {}) }, ...(old ? { replaces: [old.id] } : {}),
  }])
}
export function fix(t: Truth, id: string, w: Partial<Words>): Truth {
  const d = own(t, id, 'reword it')
  const next = wordsOf(w)
  // Worded anew it's new to the user again: on every board, those it was cleared from too.
  return edit(t, (o) => { if (o !== d) return o; const { clearedFrom: _, ...rest } = o; return { ...rest, ...next, words: o.words + 1 } })
}
export function takeBack(t: Truth, id: string, why: string): Truth {
  const d = own(t, id, 'take it back')
  const taken = said(why, MOST.taken, 'Why it’s taken back')
  return edit(t, (o) => o === d ? { ...o, state: 'changed', taken, changedBy: 'agent' } : o)
}
/** What stands folded away on a board (its thread's id): every bit as decided as before. */
export function clearFrom(t: Truth, board: string): Truth {
  const inView = (d: Decision) => d.state === 'decided' && !d.clearedFrom?.includes(board)
  return t.decisions.some(inView) ? edit(t, (d) => inView(d) ? { ...d, clearedFrom: [...d.clearedFrom ?? [], board] } : d) : t
}
/** Those the user confirmed no longer stand, and nothing in their place: all of them as they were confirmed, or none. What was decided since stays. */
export function clear(t: Truth, confirmed: readonly { id: string; words: number }[]): Truth {
  const targets = confirmed.map(({ id, words }) => {
    const d = find(t, id)
    if (d.state === 'changed') refuse(`${gone(t, d)}. Nothing was cleared`)
    if (d.words !== words) refuse(`${nameOf(d)} was reworded meanwhile. Nothing was cleared`)
    return d
  })
  return edit(t, (d) => targets.includes(d) ? { ...d, state: 'changed', changedBy: 'user' } : d)
}
export const end = (t: Truth, ids: readonly string[], now: number): Truth => edit(t, (d) => ids.includes(d.id) && !d.ended ? { ...d, ended: now } : d)

/** What a change is of, as they stand now, and what it says. */
function changing(t: Truth, ids: readonly string[], text: string): { targets: Decision[]; choice: string } {
  const targets = [...new Set(ids)].map((id) => find(t, id))
  if (!targets.length) refuse('Nothing to change')
  for (const d of targets) if (d.state !== 'decided') refuse(gone(t, d))
  return { targets, choice: said(line(text), MOST.note, 'What to do instead') }
}
/** The user's words in place of others, under `id`: the same `id` again is the same change. `thread`: where they said it. */
export function change(t: Truth, id: string, ids: readonly string[], text: string, now: number, thread?: DecisionThread): Truth {
  if (t.decisions.some((d) => d.id === id)) return t
  const { targets, choice } = changing(t, ids, text)
  return edit(t, (d) => targets.includes(d) ? replaced(d, id, 'user') : d, [{
    id, state: 'decided', choice: choice.charAt(0).toUpperCase() + choice.slice(1),
    why: `You changed ${targets.map((d) => `${nameOf(d)} (“${d.choice}”)`).join(' and ')}.`, about: [...new Set(targets.flatMap((d) => d.about))].slice(0, 8), by: 'user', at: now, words: 1, seen: 1,
    replaces: targets.map((d) => d.id), ...(thread ? { thread } : {}),
  }])
}
/**
 * What a message will change once it's in its thread, under the id the change will go by, which the message carries: so
 * it's done by that very message, and by no other sent under the same request.
 */
export function prepare(t: Truth, id: string, given: Omit<Prepared, 'at'>, now: number): Truth {
  if (t.prepared[id]) return t
  changing(t, given.ids, given.text)
  // Those whose message never came: a week is far past anyone sending it again.
  const waiting = Object.fromEntries(Object.entries(t.prepared).filter(([, p]) => now - p.at < MOST.prepared))
  return { ...t, prepared: { ...waiting, [id]: { ...given, at: now } } }
}
const without = (t: Truth, ids: readonly string[]): Truth => ({ ...t, prepared: Object.fromEntries(Object.entries(t.prepared).filter(([id]) => !ids.includes(id))) })
/** What came of a request, now that its message is in: the change it carried is done, once, to what stands by now; others sent under it never were. */
export function settle(t: Truth, thread: string, request: string, carried: (id: string) => boolean, now: number): Truth {
  const all = Object.entries(t.prepared).filter(([, p]) => p.thread.id === thread && p.request === request)
  return all.filter(([id]) => carried(id)).reduce((at, [id, p]) => {
    const ids = p.ids.flatMap((of) => { const d = at.decisions.find((o) => o.id === of); const stands = d && currentDecision(at.decisions, d); return stands?.state === 'decided' ? [stands.id] : [] })
    // Taken back meanwhile: there's nothing left it could stand in place of, and the user's words are in the thread.
    return ids.length ? change(at, id, ids, p.text, now, p.thread) : at
  }, without(t, all.map(([id]) => id)))
}

/** The wording the user had on screen: seen, unless it's been reworded since. */
export function see(t: Truth, seen: readonly { id: string; words: number }[]): Truth {
  const at = new Map(seen.map((s) => [s.id, s.words]))
  const now = (d: Decision) => at.has(d.id) && at.get(d.id)! <= d.words && at.get(d.id)! > (d.seen ?? 0)
  return t.decisions.some(now) ? edit(t, (d) => now(d) ? { ...d, seen: at.get(d.id)! } : d) : t
}
export const open = (t: Truth, id: string): Truth => find(t, id).opened ? t : edit(t, (d) => d.id === id ? { ...d, opened: true } : d)

/**
 * Another list's records, whole: into an empty one as they are, else with new numbers, what they were called kept as
 * names for them. One that's here already stays as it is here.
 */
export function join(t: Truth, from: Omit<Truth, 'rev'> & { rev?: number }): Truth {
  const prepared = { ...from.prepared, ...t.prepared }
  if (!t.decisions.length && !t.last && from.last) return { ...from, rev: Math.max(from.rev ?? 0, t.rev) + 1, prepared }
  const news = from.decisions.filter((d) => !t.decisions.some((o) => o.id === d.id))
  if (!news.length) return Object.keys(from.prepared).every((key) => t.prepared[key]) ? t : { ...t, prepared }
  return { ...edit(t, (d) => d, news.map(({ number, rev: _, names = [], ...d }) => {
    const all = [...new Set([...names, ...(number === undefined ? [] : [`D${number}`])])]
    return { ...d, ...(all.length ? { names: all } : {}) }
  })), prepared }
}

// ── What's told of them ───────────────────────────────────────────────────────────────────────────────────────────
/** The standing list's limits: how many, how long each, and all told. */
export const STANDING = { most: 12, line: 320, chars: 2_000 }
const short = (text: string, most: number) => text.length > most ? `${text.slice(0, Math.max(0, most - 1))}…` : text
/** One as an agent reads it, whole: what was chosen, or asked and answered, and whose word it is. */
export const saidOf = (d: Decision) => `${decisionName(d) ? `${decisionName(d)}: ` : ''}${line(d.choice)}${d.answer ? ` → ${line(d.answer.text)}` : d.instead ? ` (instead of ${d.instead})` : ''}${d.by === 'user' ? ' [the user’s]' : ''}`
/** The same in a line of the list: the answer and whose it is kept, the question cut first. */
export function lineOf(d: Decision): string {
  const whole = saidOf(d)
  if (whole.length <= STANDING.line) return whole
  if (!d.answer) return short(whole, STANDING.line)
  const answer = short(line(d.answer.text), 220)
  const rest = saidOf({ ...d, choice: '', answer: { ...d.answer, text: answer } })
  return saidOf({ ...d, choice: short(line(d.choice), STANDING.line - rest.length), answer: { ...d.answer, text: answer } })
}
/** The standing ones a new thread is told: the newest first. */
export function standing(decisions: readonly Decision[]): Decision[] {
  let left = STANDING.chars
  const kept: Decision[] = []
  for (const d of decisions.filter((o) => o.state === 'decided')
    .sort(newestFirst)) {
    const long = lineOf(d).length + 3
    if (long > left) continue
    left -= long
    kept.push(d)
    if (kept.length === STANDING.most) break
  }
  return kept
}
