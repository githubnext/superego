// A project's decisions as the machine that has them keeps them (`Truth`), and everything that may happen to one: each a
// function from one truth to the next that checks what it's done to as it stands then, so kept.ts can run them one at a
// time in the write itself. Pure. Whatever can't be done is a `Refused`, in words for whoever asked.
import { currentDecision, DECISION_WEIGHTS, decisionName, decisionWords, questionLine, replacedBy, type Decision, type DecisionThread, type DecisionWeight } from '@superegotools/protocol'
import { isLikeNumber } from './shared.ts'

export class Refused extends Error {}
const refuse = (why: string): never => { throw new Refused(why) }

/** A change the user sent with a message (its `request`), done once that very message is in its thread. */
export type Prepared = { request: string; ids: string[]; text: string; at: number; thread: DecisionThread }
/** `last`: the highest number given. */
export type Truth = { rev: number; last: number; decisions: Decision[]; prepared: Record<string, Prepared> }
export const NONE: Truth = { rev: 0, last: 0, decisions: [], prepared: {} }

export type Words = { choice: string; instead?: string; why?: string }
/** One as it's made: its number, revision and state are for here to say. */
export type Made = Pick<Decision, 'id' | 'at' | 'weight' | 'about'> & Partial<Pick<Decision, 'thread' | 'parent' | 'once'>> & { replaces?: string }
export type Asked = Made & Required<Pick<Decision, 'question' | 'options' | 'call' | 'via'>> & Partial<Pick<Decision, 'images' | 'open'>>

// ── Words ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export const MOST = { choice: 160, instead: 160, why: 400, question: 8_000, answer: 4_000, option: 300, about: 160, title: 200, name: 200, prepared: 7 * 24 * 60 * 60_000, taken: 200, note: 400, options: 20 }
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
const isOption = shape({ label: isText }, { description: isString, image: isString })
const MUST = {
  id: isOwnId, choice: isText, state: among('asked', 'decided', 'changed'), weight: among(...DECISION_WEIGHTS), by: among('agent', 'user'), at: isTime, rev: isTime, words: isCount, about: listOf(isString),
}
const MAY = {
  number: isCount, names: listOf(isText), instead: isText, why: isString, thread: isThread, parent: shape({ machine: isId, id: isId }), once: isTrue, opened: isTrue,
  question: isText, options: listOf(isOption), images: listOf(isString), open: shape({ label: isText, kind: isText }), call: isString, via: isString,
  answer: shape({ text: isText, at: isTime, by: among('agent', 'user') }, { on: among('board', 'thread', 'pane') }),
  replaces: listOf(isId), over: shape({ id: isId, words: isCount }), to: isId, changedBy: among('agent', 'user'), taken: isString, seen: isTime, ended: isTime,
}
/** Why something isn't a decision this version can keep, if it isn't. */
export function problemOf(value: unknown): string | undefined {
  const wrong = wrongIn(value, MUST, MAY)
  if (wrong !== undefined) return wrong ? `its ${wrong} isn’t one` : 'it isn’t one'
  return (value as Decision).state === 'asked' && !isText((value as Decision).question) ? 'it asks nothing' : undefined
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
  if (d.state === 'asked' || d.by === 'user') refuse(`${nameOf(d)} is the user’s${d.state === 'asked' ? ' to answer' : ''}: you can’t ${what}`)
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
    ...made, ...wordsOf(w) as Words, about: about(made.about), by: 'agent', state: 'decided', words: 1, ...(old ? { replaces: [old.id], ...(old.once ? { once: true as const } : {}) } : {}),
  }])
}
/** A question to the user. One that would replace a go-ahead is one. */
export function ask(t: Truth, { replaces, ...made }: Asked): Truth {
  if (t.decisions.some((d) => d.id === made.id)) return t
  const question = said(made.question, MOST.question, 'A question')
  if (made.options.length > MOST.options) refuse(`Too many options: ${MOST.options} at most`)
  const options = made.options.map((o) => ({ ...o, label: said(o.label, MOST.option, 'An option') }))
  const old = replaces === undefined ? undefined : find(t, replaces)
  if (old && old.state !== 'decided') refuse(gone(t, old))
  return edit(t, (d) => d, [{ ...made, about: about(made.about), by: 'agent', state: 'asked', words: 1, question, options, choice: questionLine(question) || 'A question', ...(old ? { replaces: [old.id], over: { id: old.id, words: old.words }, ...(old.once ? { once: true as const } : {}) } : {}) }])
}
export function fix(t: Truth, id: string, w: Partial<Words>, weight?: DecisionWeight): Truth {
  const d = own(t, id, 'reword it')
  const next = wordsOf(w)
  return edit(t, (o) => o === d ? { ...o, ...next, ...(weight ? { weight } : {}), words: o.words + 1 } : o)
}
export function takeBack(t: Truth, id: string, why: string): Truth {
  const d = own(t, id, 'take it back')
  const taken = said(why, MOST.taken, 'Why it’s taken back')
  return edit(t, (o) => o === d ? { ...o, state: 'changed', taken, changedBy: 'agent' } : o)
}
/** A question settled elsewhere: not one the user answered first. */
export function close(t: Truth, id: string, note: string, now: number): Truth {
  const d = find(t, id)
  if (d.state !== 'asked') refuse(d.answer ? `${nameOf(d)} is answered already: ${d.answer.text}` : gone(t, d))
  const text = said(note, MOST.note, 'Why it’s closed')
  return edit(t, (o) => o === d ? { ...o, state: 'changed', changedBy: 'agent', answer: { text, at: now, by: 'agent' } } : o)
}
export const rename = (t: Truth, ids: readonly string[], from: string, to: string): Truth =>
  edit(t, (d) => ids.includes(d.id) ? { ...d, about: d.about.map((a) => a === from ? to : a) } : d)
export const end = (t: Truth, ids: readonly string[], now: number): Truth => edit(t, (d) => ids.includes(d.id) && !d.ended ? { ...d, ended: now } : d)

/** Why an open question is to be asked again, if it is: what its answer replaces isn't what it was, or isn't worded so. */
export function staleOf(t: Truth, id: string): string | undefined {
  const d = t.decisions.find((o) => o.id === id)
  if (d?.state !== 'asked') return undefined
  const now = replacedBy(t.decisions, d)
  if (now ? now.id === d.over?.id && now.words === d.over.words : !d.over) return undefined
  return now ? `What this replaces has changed: it’s ${decisionWords(now)} now. Answer again if that’s what you mean` : 'What this was to replace doesn’t stand any more. Answer again if that’s what you mean'
}
/** The same question, over what it would replace by now. */
export function askAgain(t: Truth, id: string): Truth {
  return edit(t, (d) => {
    if (d.id !== id) return d
    const { over: _, ...rest } = d
    const now = replacedBy(t.decisions, d)
    return { ...rest, ...(now ? { over: { id: now.id, words: now.words } } : {}) }
  })
}
/**
 * The user's answer to what's asked: the first one stands, and whoever comes after is told what it was. What it replaces
 * is what they were shown, and nothing else (`staleOf`).
 */
export function answer(t: Truth, id: string, text: string, now: number, on?: NonNullable<Decision['answer']>['on']): Truth {
  const d = find(t, id)
  if (d.state !== 'asked') refuse(d.answer ? `${nameOf(d)} is ${d.answer.by === 'user' ? 'answered' : 'closed'} already: ${d.answer.text}` : gone(t, d))
  const stale = staleOf(t, id)
  if (stale) refuse(stale)
  const given = said(text, MOST.answer, 'An answer')
  const old = replacedBy(t.decisions, d)
  const { over: _, ...rest } = d
  return edit(t, (o) => o === d ? { ...rest, state: 'decided', by: 'user', answer: { text: given, at: now, by: 'user', ...(on ? { on } : {}) }, seen: o.words, ...(old ? { replaces: [...new Set([...d.replaces!, old.id])] } : {}) }
    : o === old ? replaced(o, d.id, 'user') : o)
}

/** What a change is of, as they stand now, and what it says. */
function changing(t: Truth, ids: readonly string[], text: string): { targets: Decision[]; choice: string } {
  const targets = [...new Set(ids)].map((id) => find(t, id))
  if (!targets.length) refuse('Nothing to change')
  for (const d of targets) if (d.state !== 'decided') refuse(d.state === 'asked' ? `${nameOf(d)} is a question: answer it on its row` : gone(t, d))
  const [once, rule] = [targets.find((d) => d.once), targets.find((d) => !d.once)]
  if (once && rule) refuse(`${nameOf(once)} was for one occasion and ${nameOf(rule)} holds from here on: change them one at a time`)
  return { targets, choice: said(line(text), MOST.note, 'What to do instead') }
}
/** The user's words in place of others, under `id`: the same `id` again is the same change. `thread`: where they said it. */
export function change(t: Truth, id: string, ids: readonly string[], text: string, now: number, thread?: DecisionThread): Truth {
  if (t.decisions.some((d) => d.id === id)) return t
  const { targets, choice } = changing(t, ids, text)
  return edit(t, (d) => targets.includes(d) ? replaced(d, id, 'user') : d, [{
    id, state: 'decided', weight: targets.some((d) => d.weight === 'direction') ? 'direction' : 'notable', choice: choice.charAt(0).toUpperCase() + choice.slice(1),
    why: `You changed ${targets.map((d) => `${nameOf(d)} (“${d.choice}”)`).join(' and ')}.`, about: [...new Set(targets.flatMap((d) => d.about))].slice(0, 8), by: 'user', at: now, words: 1, seen: 1,
    replaces: targets.map((d) => d.id), ...(thread ? { thread } : {}), ...(targets[0]!.once ? { once: true as const } : {}),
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
/** The standing ones a new thread is told: `direction` first, then the newest. A go-ahead for one occasion isn't one. */
export function standing(decisions: readonly Decision[]): Decision[] {
  let left = STANDING.chars
  const kept: Decision[] = []
  for (const d of decisions.filter((o) => o.state === 'decided' && !o.once)
    .sort((a, b) => DECISION_WEIGHTS.indexOf(a.weight) - DECISION_WEIGHTS.indexOf(b.weight) || (b.answer?.at ?? b.at) - (a.answer?.at ?? a.at))) {
    const long = lineOf(d).length + 3
    if (long > left) continue
    left -= long
    kept.push(d)
    if (kept.length === STANDING.most) break
  }
  return kept
}
