// decisions, daemon half: the records (kept.ts), the agent's tools (`decide`, `decision_fix`), what a new thread is told
// stands, and what passes between the user and the threads that decide: what a thread decided goes to the one that
// started it, a change to whoever made what it changes, and a decision the user points at into their message, whole.
// A question is its asker's (an ask), never a record here: where it asked for a standing choice, its asker keeps the
// user's answer as one (`decisions.keep`), and tells its agent itself. Who may do what is checked here, by who asks: an
// agent its own (and what the threads it started made), the user alone what's theirs. What's told is told from the
// records as they come to stand, each under a key of its own, so once.
import { randomUUID } from 'node:crypto'
import { defineExtension, defineTool, section } from '@earendil-works/pi-durable'
import { arr, int, lit, obj, oneOf, opt, str, union } from '@earendil-works/pi-schema'
import { defineAction, defineDaemonExtension } from '@superegotools/daemon'
import { currentDecision, decisionName, linkTo, RpcError, type Decision, type DecisionThread, type Json, type ThreadInfo } from '@superegotools/protocol'
import { createStore } from './kept.ts'
import * as records from './records.ts'
import { lineOf, nameOf, Refused, saidOf, standing, type Truth } from './records.ts'
import { about, ACTIONS, DECIDE, FIX, INSTEAD, isCleared, isNew, leadingRefs, MADE, MENTION, named, newestFirst, refsIn, withoutLeadingRefs, type Made } from './shared.ts'

const DECIDE_DESCRIPTION = `Put a defining decision you made on record: a staying product decision, or a rule that has to hold for a reason, that the user and every later agent should know. It shows in the thread as you make it and on the project's board.
- A decision: "Pull requests from a VM come from the App's bot, not the user" (a token acting as them can't be limited to one repository).
- Not one: "The dev server runs on port 5180." Implementation details (ports, file names, which library does what, limits and numbers you picked, tests, how work was split) aren't decisions, nor is what you were told to do. Smaller choices made along the way go in your words: your reply, a report's "Worth knowing". Never on record.
Most work has none. A choice that's the user's to make (it can't be undone, costs money or touches their accounts) is asked, with ask_user's \`decision\`, never just recorded.
Record it as you make it. It stands unless the user changes it: don't wait, and don't ask for approval.`

const FIX_DESCRIPTION = 'Reword a decision you or a thread you started recorded, or take it back (`take_back`: why). To choose differently, ' +
  `${DECIDE} with \`replaces\`. One of the user's is only theirs to change: ask.`

const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const text = (value: string) => ({ output: [{ type: 'text' as const, text: value }] })
const sentence = (value: string) => value.trim().replace(/\s+/g, ' ')
/**
 * What a thread was told stands as it first ran (`list`), kept with it so its prompt stays as it was; and `ids`, each it
 * knows of by now and which wording: told then or since, or its own. `next`: what the message under `request` tells it
 * (`said`), true once that very message is in.
 */
type Told = { list?: string; ids: Record<string, number>; next?: { request: string; said: string; ids: Record<string, number> } }
/** Whatever refuses, as a clean error for who asked. */
const refused = (error: unknown): never => { throw error instanceof Refused ? new RpcError('invalid', error.message) : error }

export default defineDaemonExtension({
  ...about,
  setup(superego) {
    const me = superego.machine.id
    const store = createStore(superego)
    const opened = store.opened.catch((error: unknown) => { superego.problem(`Reading the project's decisions failed: ${message(error)}`); throw error })
    // Said where the extension's problems are, and by whoever asks for them next.
    opened.catch(() => undefined)

    // ── Whose is it ───────────────────────────────────────────────────────────────────────────────────────────────────
    const threadOf = async (conversationId: number) => {
      const id = superego.threads.of(conversationId)
      if (!id) throw new Error('Only a thread keeps decisions: this conversation is none.')
      return superego.threads.get(id)
    }
    const makerOf = (thread: ThreadInfo): { thread: DecisionThread; parent?: NonNullable<Decision['parent']> } => ({
      thread: { machine: me, id: thread.id, title: thread.title },
      ...(thread.parent ? { parent: { machine: me, id: thread.parent } } : thread.parentAt ? { parent: { machine: thread.parentAt.machine, id: thread.parentAt.thread } } : {}),
    })
    /** Whether `thread` made it, or started the thread that did (or that one's, up). */
    async function answersFor(thread: string, d: Decision): Promise<boolean> {
      let at: string | undefined = d.thread?.machine === me ? d.thread.id : d.parent?.machine === me ? d.parent.id : undefined
      for (let i = 0; at && i < 50; i++) {
        if (at === thread) return true
        at = (await superego.threads.get(at).catch(() => undefined))?.parent
      }
      return false
    }
    async function ownOrRefuse(thread: ThreadInfo, d: Decision, what: string) {
      if (d.by === 'user') {
        throw new Error(`${nameOf(d)} is the user's: you can't ${what}. Ask them (ask_user with \`decision: true, replaces: "${decisionName(d) ?? d.id}"\`).`)
      }
      if (!await answersFor(thread.id, d)) throw new Error(`${nameOf(d)} was made by ${d.thread ? `"${d.thread.title}"` : 'another thread'}, not by you or a thread you started: you can't ${what}. Tell the user, or that thread.`)
    }
    const find = (all: readonly Decision[], ref: string, scope: string): Decision => {
      const d = named(all, ref)
      if (!d) throw new RpcError('not_found', `No decision ${ref} in ${store.nameOf(scope)}`)
      return d
    }
    /** An action's record: by its id wherever it's kept, by its number in `scope`, or where only one project has it. */
    async function findAnywhere(id: string, scope?: string): Promise<{ scope: string; d: Decision }> {
      await opened
      const found = (await Promise.all((scope ? [scope] : store.scopes()).map(async (at) => ({ scope: at, d: named(await store.all(at), id) })))).flatMap(({ scope: at, d }) => d ? [{ scope: at, d }] : [])
      const exact = found.find(({ d }) => d.id === id) ?? (found.length === 1 ? found[0] : undefined)
      if (exact) return exact
      if (found.length) throw new RpcError('invalid', `More than one project has a ${id}: ${found.map(({ scope: at }) => store.nameOf(at)).join(', ')}`, { hint: 'Say which with `scope`.' })
      throw new RpcError('not_found', `No decision ${id} here`)
    }
    const act = (scope: string, what: (truth: Truth) => Truth) => store.edit(scope, what).catch(refused)
    const recordOf = async (scope: string, id: string) => (await store.all(scope)).find((d) => d.id === id)!

    // ── What agents do ────────────────────────────────────────────────────────────────────────────────────────────────
    const words = { choice: str({ minLength: 1, maxLength: 160 }), instead: str({ minLength: 1, maxLength: 160 }), why: str({ minLength: 1, maxLength: 400 }) }
    const tools = [
      defineTool({
        name: DECIDE,
        description: DECIDE_DESCRIPTION,
        parameters: obj({
          choice: { ...words.choice, description: 'What holds now, as a sentence the user would understand.' },
          instead: { ...words.instead, description: 'What it was instead of, a few words.' },
          why: { ...words.why, description: 'A line or two.' },
          about: opt(arr(str({ minLength: 1 }), { maxItems: 8, description: 'Lanes it is about, if not your own.' })),
          replaces: opt(str({ minLength: 1, description: 'One of yours it replaces: D9.' })),
        }),
        // Asked again after a restart, the same call is the same record.
        replay: 'safe',
        async execute({ choice, instead, why, about: lanes, replaces }, api) {
          await opened
          const thread = await threadOf(api.conversationId)
          const scope = await store.scopeOf(thread)
          const all = await store.all(scope)
          const id = `${thread.id}-${api.callId}`.replace(/[^A-Za-z0-9-]/g, '-') + `-${me.slice(0, 8)}`
          if (!all.some((d) => d.id === id)) {
            const old = replaces ? find(all, replaces, scope) : undefined
            if (old) await ownOrRefuse(thread, old, 'replace it')
            await store.edit(scope, (t) => records.decide(t, { id, at: Date.now(), about: lanes ?? [], ...makerOf(thread), ...(old ? { replaces: old.id } : {}) }, { choice, instead, why }))
          }
          const d = await recordOf(scope, id)
          // The thread that started it keeps a list of its own, on its own machine: it goes by the report.
          const report = thread.parentAt ? ' The thread that started you doesn’t see it: right after your report’s first sentence, put “Decided:” and a line for each you recorded, what you chose and what it was instead of, without its number.' : ''
          return { ...text(`Recorded as ${nameOf(d)}. It stands unless the user changes it.${report}`), details: { scope, id } }
        },
      }),
      defineTool({
        name: FIX,
        description: FIX_DESCRIPTION,
        parameters: obj({
          id: str({ minLength: 1, description: 'D9' }), choice: opt(words.choice), instead: opt(words.instead), why: opt(words.why),
          take_back: opt(str({ minLength: 1, maxLength: 200 })),
        }),
        async execute({ id: ref, choice, instead, why, take_back: taken }, api) {
          await opened
          const thread = await threadOf(api.conversationId)
          const scope = await store.scopeOf(thread)
          const d = find(await store.all(scope), ref, scope)
          await ownOrRefuse(thread, d, taken ? 'take it back' : 'reword it')
          if (!taken && !choice && !instead && !why) throw new Error('Nothing to change: give new words, or `take_back`.')
          await store.edit(scope, (t) => taken ? records.takeBack(t, d.id, taken) : records.fix(t, d.id, { ...(choice ? { choice } : {}), ...(instead ? { instead } : {}), ...(why ? { why } : {}) }))
          await learn(thread.id, taken ? { gone: [d.id] } : { now: [await recordOf(scope, d.id)] })
          return { ...text(taken ? `${nameOf(d)} is taken back.` : `${nameOf(d)} is reworded.`), details: { scope, id: d.id } }
        },
      }),
    ]

    // ── What a new thread is told ─────────────────────────────────────────────────────────────────────────────────────
    const told = superego.state<Told>()
    let telling: Promise<unknown> = Promise.resolve()
    /** One at a time: what a thread learns as a message is worked out for it isn't lost, nor missed by it. */
    function inTurn<T>(work: () => Promise<T>): Promise<T> {
      const run = telling.then(work)
      telling = run.catch(() => undefined)
      return run
    }
    /**
     * What a thread knows from here on besides what it was told as it first ran: `now`, each as it's worded, which it's
     * been given; `made`, where it doesn't know them already; `gone`, those it knows no longer stand. So it's told as one
     * of them changes, however it came to know it. Never fails what taught it: said.
     */
    function learn(thread: string, { now = [], made = [], gone = [] }: { now?: readonly Decision[]; made?: readonly Decision[]; gone?: readonly string[] }): Promise<void> {
      const learned = (known: Record<string, number>) => {
        const ids = { ...known }
        for (const d of made) ids[d.id] ??= d.words
        for (const d of now) ids[d.id] = Math.max(ids[d.id] ?? 0, d.words)
        for (const id of gone) delete ids[id]
        return ids
      }
      return inTurn(() => told.update(thread, (was) => ({ ...was, ids: learned(was?.ids ?? {}), ...(was?.next ? { next: { ...was.next, ids: learned(was.next.ids) } } : {}) })))
        .catch((error: unknown) => { if (!superego.signal.aborted) superego.problem(`Keeping what a thread knows of the decisions failed: ${message(error)}`) })
    }
    const reading = new Map<string, Promise<string>>()
    /** Read once, as the thread first runs. */
    const toldOf = (id: string): Promise<string> => {
      let now = reading.get(id)
      if (!now) {
        now = (async () => {
          const kept = await told.get(id)
          if (kept?.list !== undefined) return kept.list
          await opened
          const stands = standing(await store.all(await store.scopeOf(await superego.threads.get(id))))
          const list = stands.map((d) => `- ${lineOf(d)}`).join('\n')
          await inTurn(() => told.update(id, (was) => ({ ...was, list, ids: { ...was?.ids, ...Object.fromEntries(stands.map((d) => [d.id, d.words])) } })))
          return list
        })()
        // Kept with the thread from here on.
        void now.then(() => reading.delete(id), () => reading.delete(id))
        reading.set(id, now)
      }
      return now
    }
    const part = defineExtension({
      name: 'decisions', tools,
      sections: [section('decisions', async ({ conversationId }) => {
        const id = superego.threads.of(conversationId)
        if (!id) return undefined
        try {
          const list = await toldOf(id)
          return list && `What's decided in this project. Follow these; don't reopen them. One that's wrong for your work: say so to the user.\n${list}`
        } catch (error) {
          superego.problem(`Telling a thread what's decided failed: ${message(error)}`)
          return undefined
        }
      })],
    })
    superego.agent(part, { always: false })
    // An extension's own hidden threads (the Superego agent's) work on no project.
    superego.agentParts(({ hidden }) => hidden ? undefined : [part])

    // ── What goes with a message ──────────────────────────────────────────────────────────────────────────────────────
    const at = (when: number) => new Date(when).toISOString().slice(0, 16).replace('T', ' ')
    const madeBy = (thread: DecisionThread | undefined, here: string) => !thread ? 'an agent' : thread.machine === me
      ? thread.id === here ? 'you' : linkTo({ id: thread.id, title: thread.title }) : `"${thread.title}" (thread ${thread.id} on ${superego.machines.list().find((m) => m.machine?.id === thread.machine)?.label ?? 'another machine'})`
    /** One whole, as the agent reads it: its first line is what the window draws its chip from. */
    function whole(d: Decision, all: readonly Decision[], here: string): string {
      const now = currentDecision(all, d)
      const state = now.state === 'decided' ? now === d ? 'stands' : `no longer stands: ${saidOf(now)} does` : 'no longer stands'
      return [
        `${decisionName(d) ?? d.id} · ${d.choice}`,
        ...(d.answer ? [`  answer: ${d.answer.text}`] : []),
        ...(d.instead ? [`  instead of: ${d.instead}`] : []),
        ...(d.why ? [`  why: ${d.why}`] : []),
        ...(d.question && sentence(d.question) !== d.choice ? [`  asked: ${sentence(d.question).slice(0, 2_000)}`] : []),
        ...(d.about.length ? [`  about: ${d.about.join(', ')}`] : []),
        `  link: [${decisionName(d) ?? 'it'}](${MENTION}:${d.id})`,
        `  decided by ${d.by === 'user' ? 'the user' : madeBy(d.thread, here)}${d.by === 'user' && d.thread ? `, asked by ${madeBy(d.thread, here)}` : ''}, ${at(d.answer?.at ?? d.at)}, ${state}`,
      ].join('\n')
    }

    /**
     * The user's "Do this instead: …" with decisions pointed at: prepared with the message, which carries the change's own
     * id, and done once that very message is in its thread. Sent again, it's the same one. What the agent reads of it.
     */
    async function changeWith(scope: string, targets: readonly Decision[], instead: string, thread: ThreadInfo, request: string): Promise<string> {
      const given = { request, ids: [...new Set(targets.map((d) => d.id))], text: sentence(instead), thread: { machine: me, id: thread.id, title: thread.title } }
      const same = (await store.prepared(scope)).find(([, p]) => p.request === request && p.thread.id === thread.id && p.text === given.text && p.ids.join() === given.ids.join())
      const id = same?.[0] ?? `change-${randomUUID()}`
      await act(scope, (t) => records.prepare(t, id, given, Date.now()))
      watchFor(scope, request, thread.id)
      const makers = [...new Set(targets.flatMap((d) => d.thread && d.thread.id !== thread.id ? [`${nameOf(d)} was made by ${madeBy(d.thread, thread.id)}`] : []))]
      return `The user changed ${targets.map(nameOf).join(' and ')}: [the words above](${MENTION}:${id}) stand instead, theirs. It's on record already: don't record it. ` +
        (makers.length ? `${makers.join('; ')}: send it the work this changes (or do it, if that thread is gone), and say so.` : 'Do the work this changes.')
    }
    /** What messages under way were to change, seen to for each that's in its thread by now. */
    async function settleSent(scope: string, thread?: string) {
      for (const { request, thread: { id } } of new Map((await store.prepared(scope)).map(([, p]) => [`${p.thread.id} ${p.request}`, p])).values()) {
        const said = !thread || id === thread ? await superego.threads.message(id, request) : undefined
        if (said !== undefined) await store.edit(scope, (t) => records.settle(t, id, request, (change) => said.includes(change), Date.now()))
      }
    }
    /** Looked for from as it's sent, as each run in its thread starts and ends, and at every start. */
    const watched = new Set<string>()
    function watchFor(scope: string, request: string, thread: string) {
      const key = `${thread} ${request}`
      if (watched.has(key)) return
      watched.add(key)
      void (async () => {
        for (let wait = 50; !superego.signal.aborted && wait < 60_000; wait = Math.ceil(wait * 1.3)) {
          if (await superego.threads.message(thread, request) !== undefined) { await settleSent(scope, thread); return }
          await new Promise((resolve) => { setTimeout(resolve, wait).unref() })
        }
      })().catch((error: unknown) => { if (!superego.signal.aborted) superego.problem(`Keeping a change to a decision failed: ${message(error)}`) }).finally(() => watched.delete(key))
    }

    superego.beforeSend(async ({ thread, text: typed, content, by, from, exposure, requestId }) => {
      if (thread.hidden) return
      const blocks: string[] = []
      const refs = refsIn(typed)
      if (refs.length) {
        await opened
        const scope = await store.scopeOf(thread)
        const all = await store.all(scope)
        // The user's own message: not an extension's, another thread's, an agent's shell's or an outside agent's.
        const theirs = !by && !from && exposure !== 'outside'
        const rest = withoutLeadingRefs(typed)
        const instead = theirs && rest.toLowerCase().startsWith(INSTEAD.trim().toLowerCase()) ? rest.slice(INSTEAD.trim().length).trim() : ''
        // Only what the message opens with is changed: one named in its words is there to go by.
        const targets = leadingRefs(typed).map((ref) => ({ ref, d: named(all, ref) }))
        // As they stood when the user pointed at them.
        const said = refs.flatMap((ref) => { const d = named(all, ref); return [d ? whole(d, all, thread.id) : `${ref}: no such decision in ${store.nameOf(scope)}`] })
        if (instead && targets.length) {
          const missing = targets.find(({ d }) => !d)
          if (missing) throw new RpcError('not_found', `No decision ${missing.ref} in ${store.nameOf(scope)}`)
          said.push(await changeWith(scope, targets.map(({ d }) => d!), instead, thread, requestId ?? randomUUID()))
        }
        await learn(thread.id, { now: refs.flatMap((ref) => named(all, ref) ?? []).filter((d) => d.state === 'decided') })
        if (said.length) blocks.push(`<decisions>\n${said.join('\n')}\n</decisions>`)
      }
      const moved = await inTurn(() => changedSince(thread, requestId)).catch((error: unknown) => { superego.problem(`Telling a thread what changed failed: ${message(error)}`); return undefined })
      if (moved) blocks.push(moved)
      if (blocks.length) return [...content, ...blocks.map((block) => ({ type: 'text' as const, text: block }))]
    })

    /** What a thread was told that has changed since, as it stands by now: said with its next message, and again until one is in. */
    async function changedSince(thread: ThreadInfo, request?: string): Promise<string | undefined> {
      let list = await told.get(thread.id)
      if (!list) return undefined
      await opened
      if (list.next && (await superego.threads.message(thread.id, list.next.request))?.includes(list.next.said)) list = { ...list, ids: list.next.ids }
      const all = await store.all(await store.scopeOf(thread))
      const ids = { ...list.ids }
      const lines = Object.entries(list.ids).flatMap(([id, words]) => {
        const d = all.find((o) => o.id === id)
        if (!d || (d.state !== 'changed' && d.words <= words)) return []
        if (d.state !== 'changed') { ids[id] = d.words; return [`Reworded: ${lineOf(d)}`] }
        delete ids[id]
        const now = currentDecision(all, d)
        if (now.state !== 'decided') return [`${nameOf(d)} no longer stands (it was “${sentence(d.answer?.text ?? d.choice).slice(0, 220)}”)`]
        ids[now.id] = now.words
        return [`${nameOf(d)} no longer stands. Instead, ${lineOf(now)}`]
      })
      if (!lines.length) return undefined
      const said = `<decisions_changed>\n${lines.join('\n')}\n</decisions_changed>`
      const { next: _, ...rest } = list
      await told.set(thread.id, { ...rest, ids: request ? list.ids : ids, ...(request ? { next: { request, said, ids } } : {}) })
      return said
    }

    // ── What each thread hears ────────────────────────────────────────────────────────────────────────────────────────
    const passing = new Set<string>()
    /** Done once for `what`, kept so once it's done: tried again as anything next changes, or in a minute. */
    function once(scope: string, what: string[], work: () => Promise<unknown>) {
      const key = `${scope}\n${what.join()}`
      if (passing.has(key)) return
      passing.add(key)
      void (async () => {
        for (const wait of [1_000, 10_000, 60_000, 0]) {
          try { await work(); await store.tell(scope, what); return } catch (error) {
            if (superego.signal.aborted) return
            console.error(`decisions: passing on ${what.join()} failed:`, error)
            if (!wait) { superego.problem(`Telling a thread about a decision failed: ${message(error)}`); return }
            await new Promise((resolve) => { setTimeout(resolve, wait).unref() })
          }
        }
      })().finally(() => passing.delete(key))
    }
    /** The one whose work a decision is: whoever made it, or of the user's own words, whoever made what they stand in place of. */
    function madeOf(d: Decision, byId: ReadonlyMap<string, Decision>, passed = new Set<string>()): Decision {
      if (d.by === 'agent' || d.question || passed.has(d.id)) return d
      passed.add(d.id)
      const old = (d.replaces ?? []).flatMap((id) => byId.get(id) ?? [])[0]
      return old ? madeOf(old, byId, passed) : d
    }
    /** The thread whose work a decision is, or who started that one, or the project's conversation: the first still here. */
    async function workerOf(scope: string, made: Decision) {
      for (const id of [made.thread?.id, made.parent?.machine === me ? made.parent.id : undefined, conversationOf(scope)]) {
        const thread = id && await superego.threads.get(id).catch(() => undefined)
        if (thread && !thread.archived) return thread.id
      }
      return undefined
    }
    /** A change made on a decision's own row, with no message: to the thread whose work it is (`workerOf`), whole. */
    async function tellMaker(scope: string, d: Decision, old: Decision, byId: ReadonlyMap<string, Decision>) {
      const made = madeOf(old, byId)
      const key = `change:${d.id}:${old.id}`
      const text = `The user changed ${nameOf(old)} (“${old.answer?.text ?? old.choice}”): ${saidOf(d)}. It's on record already: don't record it. Do the work this changes${made.about.length ? `; it's about ${made.about.join(', ')}: a lane on another machine is sent it` : ''}.`
      const thread = await workerOf(scope, made)
      if (!thread) return
      // First, so the message doesn't say it twice.
      await learn(thread, { now: [d], gone: [old.id] })
      await superego.threads.send(thread, text, { whenBusy: 'followUp', key })
    }

    /** The project's conversation here. */
    const conversationOf = (scope: string) => superego.projects.list().find((p) => p.id === scope)?.conversations?.[me]
    /** Who hears what a thread decided: who started it, or else its project's conversation. */
    const hearer = (scope: string, d: Decision): string | undefined => {
      if (d.parent) return d.parent.machine === me ? d.parent.id : undefined
      const conversation = conversationOf(scope)
      return conversation !== d.thread?.id ? conversation : undefined
    }
    const isMade = (d: Decision) => d.by === 'agent'

    const unpassed = (error: unknown) => { if (!superego.signal.aborted) superego.problem(`Passing on what was decided failed: ${message(error)}`) }
    async function pass(scope: string, now: readonly Decision[]) {
      const byId = new Map(now.map((d) => [d.id, d]))
      const told = store.told(scope)
      // A change the user made on its row, with no message: told whoever made what it changes. (An answer's asker tells its own.)
      for (const d of now) {
        if (d.by !== 'user' || !d.replaces || d.question || d.thread) continue
        for (const id of d.replaces) {
          const old = byId.get(id), key = `change:${d.id}:${id}`
          if (old && !told(key)) once(scope, [key], () => tellMaker(scope, d, old, byId))
        }
      }
      // What a thread decided, as its run ends: told once, all of a run's together.
      const made = new Map<string, Decision[]>()
      for (const d of now) if (isMade(d) && d.state === 'decided' && d.ended && d.thread && !told(`made:${d.id}`) && hearer(scope, d)) {
        const key = `made:${d.thread.machine}/${d.thread.id}:${d.ended}`
        made.set(key, [...made.get(key) ?? [], d])
      }
      for (const [key, group] of made) {
        const to = hearer(scope, group[0]!)!
        once(scope, group.map((d) => `made:${d.id}`), async () => {
          const starter = await superego.threads.get(to).catch(() => undefined)
          if (!starter || starter.archived) return
          const who = madeBy(group[0]!.thread, to)
          await superego.threads.notice(to, {
            kind: MADE, data: { scope, ids: group.map((d) => d.id), said: group.map(({ choice, instead }) => ({ choice, ...(instead ? { instead } : {}) })) } satisfies Made as Json, quiet: true, key,
            text: `${who} decided ${group.map(nameOf).join(', ')}`,
            agent: `${who} decided:\n${group.map((d) => `- ${lineOf(d)}. ${d.why ?? ''}`).join('\n')}\nThey stand. Take back what's no defining decision (an implementation detail: a port, a file name, a library), reword what's unclear (${FIX}). When you report to the user, name the rest in a line, linked: ${group.slice(0, 2).map((d) => `[${nameOf(d)}](${MENTION}:${d.id})`).join(', ')}.`,
          })
          await learn(to, { now: group })
        })
      }
    }
    /**
     * Who knows of one standing without having been told it first: the thread that made it or asked the user, whoever was
     * told it as that one's run ended, and whoever was told a change on its row.
     */
    async function knowersOf(scope: string, d: Decision, byId: ReadonlyMap<string, Decision>): Promise<string[]> {
      const told = store.told(scope)
      const old = (d.replaces ?? []).flatMap((id) => told(`change:${d.id}:${id}`) ? byId.get(id) ?? [] : [])[0]
      return [
        d.thread?.machine === me ? d.thread.id : undefined, told(`made:${d.id}`) ? hearer(scope, d) : undefined, old && await workerOf(scope, madeOf(old, byId)),
      ].filter((id) => id !== undefined)
    }
    store.onChange((scope, now, before) => {
      const had = new Set(before.map((d) => d.id))
      for (const d of now) {
        if (had.has(d.id) || d.state !== 'decided' || d.thread?.machine !== me) continue
        // What its own choice, or the answer to its question, stands in place of, it knows. A change the user sent it names no number: said next.
        void learn(d.thread.id, { made: [d], gone: d.by === 'agent' || d.question ? d.replaces ?? [] : [] })
      }
      void pass(scope, now).catch(unpassed)
    })
    /** What `thread` decided is for whoever started it, now that its run is over. */
    async function endedRun(scope: string, thread: string) {
      const targets = (await store.all(scope)).filter((d) => d.thread?.machine === me && d.thread.id === thread && isMade(d) && !d.ended && (d.parent || hearer(scope, d))).map((d) => d.id)
      if (targets.length) await store.edit(scope, (t) => records.end(t, targets, Date.now()))
    }
    // What an earlier daemon didn't get to: runs that ended as it was down, changes whose message is in, what's untold.
    // (The records not reading is said above.)
    void opened.then(() => { for (const scope of store.scopes()) void catchUp(scope).catch(unpassed) }, () => undefined)
    async function catchUp(scope: string) {
      const now = await store.all(scope)
      // What threads knew before an earlier daemon kept that, or that it stopped before keeping.
      const byId = new Map(now.map((d) => [d.id, d]))
      const known = new Map<string, Decision[]>()
      for (const d of now) if (d.state === 'decided') for (const id of await knowersOf(scope, d, byId)) known.set(id, [...known.get(id) ?? [], d])
      for (const [id, made] of known) if (await superego.threads.get(id).catch(() => undefined)) await learn(id, { made })
      for (const id of new Set(now.flatMap((d) => d.thread?.machine === me && isMade(d) && !d.ended ? [d.thread.id] : []))) {
        const thread = await superego.threads.get(id).catch(() => undefined)
        if (thread && !['working', 'blocked'].includes(thread.status.state)) await endedRun(scope, id)
      }
      await settleSent(scope)
      await pass(scope, await store.all(scope))
    }

    superego.thread({
      // One that waited its turn is in now.
      async turnStart(thread) { if (thread.hidden) return; await opened; await settleSent(await store.scopeOf(thread), thread.id) },
      async turnEnd(thread) {
        if (thread.hidden) return
        await opened
        const scope = await store.scopeOf(thread)
        await settleSent(scope, thread.id)
        await endedRun(scope, thread.id)
      },
    })

    // ── The user's ────────────────────────────────────────────────────────────────────────────────────────────────────
    const SCOPE = { scope: opt(str({ minLength: 1 })) }
    // `consent`: refused to a thread's shell and to every extension, here or through another machine.
    superego.action(defineAction({
      id: ACTIONS.change, title: 'Change a decision', expose: ['ui', 'cli'], consent: true,
      description: 'To what holds instead, in your words. Whoever made it is told, and does the work it changes.',
      params: obj({ id: str({ minLength: 1 }), text: str({ minLength: 1 }), ...SCOPE }),
      async run({ id, text: said, scope }) {
        const found = await findAnywhere(id, scope)
        await act(found.scope, (t) => records.change(t, `change-${randomUUID()}`, [found.d.id], said, Date.now()))
        return null
      },
    }))
    superego.action(defineAction({
      id: ACTIONS.clear, title: 'Clear decisions', expose: ['ui'], consent: true,
      description: 'Those confirmed, each as it was worded then: one decided since stays.',
      params: obj({ scope: str({ minLength: 1 }), confirmed: arr(obj({ id: str({ minLength: 1 }), words: int({ minimum: 1 }) }), { minItems: 1 }) }),
      async run({ scope, confirmed }) { await opened; await act(scope, (t) => records.clear(t, confirmed)); return null },
    }))
    superego.action(defineAction({
      id: ACTIONS.seen, title: 'Mark decisions seen', expose: ['ui'], consent: true, quiet: true,
      description: 'Each as it was worded on the screen (`words`): one reworded since is still new.',
      params: obj({ scope: str({ minLength: 1 }), seen: arr(obj({ id: str({ minLength: 1 }), words: int({ minimum: 1 }) }), { minItems: 1 }) }),
      async run({ scope, seen }) { await opened; await act(scope, (t) => records.see(t, seen)); return null },
    }))
    superego.action(defineAction({
      id: ACTIONS.opened, title: 'Open a decision', expose: ['ui'], consent: true, quiet: true,
      params: obj({ id: str({ minLength: 1 }), ...SCOPE }),
      async run({ id, scope }) {
        const found = await findAnywhere(id, scope)
        await act(found.scope, (t) => records.open(t, found.d.id))
        return null
      },
    }))
    superego.action(defineAction({
      id: ACTIONS.list, title: "List a project's decisions", expose: ['cli'],
      description: 'Newest first. `show`: all, new, standing, changed, unseen (never on screen) or unopened (an agent’s, never opened by the user). `project`: its id or name; `thread`: the project of that thread. Neither: every project.',
      params: obj({ project: opt(str()), thread: opt(str()), show: opt(oneOf(['all', 'new', 'standing', 'changed', 'unseen', 'unopened'] as const)) }),
      async run({ project, thread, show = 'all' }) {
        await opened
        const found = project && superego.projects.list().find((p) => p.id === project || p.name.toLowerCase() === project.toLowerCase())
        if (project && !found) throw new RpcError('not_found', `No project ${project}`, { hint: 'See superego project list.' })
        const scopes = found ? [found.id] : thread ? [await store.scopeOf(await superego.threads.get(thread))] : store.scopes()
        const shown = (d: Decision) => show === 'all' || (show === 'new' ? isNew(d) : show === 'standing' ? d.state === 'decided' : show === 'changed' ? d.state === 'changed'
          : d.by === 'agent' && !(show === 'unseen' ? d.seen : d.opened))
        const lists = await Promise.all(scopes.map(async (scope) => {
          const all = await store.all(scope)
          return all.filter(shown).sort(newestFirst).map((d) => {
            const to = all.find((o) => o.id === d.to)
            return {
              name: decisionName(d) ?? null, id: d.id, in: store.nameOf(scope), state: d.state, by: d.by, choice: d.choice,
              ...(d.answer ? { answer: d.answer.text } : {}), ...(d.instead ? { instead: d.instead } : {}), ...(d.why ? { why: d.why } : {}),
              ...(to ? { now: nameOf(to), changedBy: d.changedBy ?? 'agent' } : {}), ...(d.taken ? { takenBack: d.taken } : {}), ...(isCleared(d) ? { cleared: true } : {}),
              ...(d.thread ? { madeBy: d.thread.title } : {}), at: at(d.at), seen: Boolean(d.seen), opened: Boolean(d.opened),
            }
          })
        }))
        return lists.flat()
      },
    }))

    // ── Other extensions' ─────────────────────────────────────────────────────────────────────────────────────────────
    const byExtension = (context: { by?: string; from?: string }, what: string, only?: string) => {
      if (!context.by || context.from || (only && context.by !== only)) throw new RpcError('forbidden', `Only ${only ? `the ${only} extension` : 'an extension'} can ${what}`)
      return context.by
    }
    // What the user answered to a question that asked for a standing choice (ask_user's, board_ask's `decision`), kept as
    // theirs by the extension that asked it, once its answer is in: the same `call` again is the same one.
    superego.action(defineAction({
      id: ACTIONS.keep, title: 'Keep an answer as a decision', expose: [], quiet: true,
      params: obj({
        thread: str(), call: str({ minLength: 1 }), question: str({ minLength: 1 }), answer: str({ minLength: 1 }),
        about: opt(arr(str())), replaces: opt(str({ minLength: 1 })), on: opt(union([lit('board'), lit('thread')])),
      }),
      async run({ thread: id, call, question, answer, about: lanes, replaces, on }, context) {
        byExtension(context, 'keep an answer as a decision')
        await opened
        const thread = await superego.threads.get(id)
        const scope = await store.scopeOf(thread)
        const made = `${thread.id}-${call}`.replace(/[^A-Za-z0-9-]/g, '-') + `-${me.slice(0, 8)}`
        await act(scope, (t) => records.keep(t, { id: made, at: Date.now(), about: lanes ?? [], ...makerOf(thread), question, answer, ...(replaces ? { replaces } : {}), ...(on ? { on } : {}) }))
        return recordOf(scope, made)
      },
    }))
    // How many were in view. They stand as before, for every thread.
    superego.action(defineAction({
      id: ACTIONS.clearFrom, title: 'Fold decisions away on a cleared board', expose: [], quiet: true,
      params: obj({ thread: str({ minLength: 1 }) }),
      async run({ thread }, context) {
        byExtension(context, 'clear decisions from its board', 'lead')
        await opened
        let cleared = 0
        await act(await store.scopeOf(await superego.threads.get(thread)), (t) => {
          const next = records.clearFrom(t, thread)
          cleared = next.decisions.filter((d, i) => d !== t.decisions[i]).length
          return next
        })
        return cleared
      },
    }))
    /** What a thread asked of the user when that was a record here too, as it was, for its asker to take back (Lead's board); `kept`: a decision still. */
    superego.method('decisions.asked', async ({ thread }) => {
      await opened
      const scope = await store.scopeOf(await superego.threads.get(thread))
      const all = await store.all(scope)
      return (await store.asked(scope)).flatMap((d) => {
        const was = d as { id?: unknown; thread?: { machine?: unknown; id?: unknown } } | null
        return was?.thread?.machine === me && was.thread.id === thread ? [{ ...was as Record<string, Json>, kept: all.some((o) => o.id === was.id) }] : []
      })
    }, { params: obj({ thread: str() }) })
    /** Every one a thread's project has, for `@` to offer. */
    superego.method('decisions.all', async ({ thread }) => { await opened; return [...await store.all(await store.scopeOf(await superego.threads.get(thread)))] }, { params: obj({ thread: str() }) })
    /** What stands in a thread's project, as a new thread here is told it, for one on another machine: words alone, as a number is this machine's. */
    superego.method('decisions.standing', async ({ thread }) => {
      await opened
      return standing(await store.all(await store.scopeOf(await superego.threads.get(thread)))).map(({ number: _, ...d }) => `- ${lineOf(d)}`).join('\n')
    }, { params: obj({ thread: str() }) })
    /** Where a thread's records are: a window can't always tell (its project, or its conversation's top thread). */
    superego.method('decisions.scope', async ({ thread }) => { await opened; return store.scopeOf(await superego.threads.get(thread)) }, { params: obj({ thread: str() }) })
  },
})
