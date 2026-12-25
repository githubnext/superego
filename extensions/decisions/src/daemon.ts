// decisions, daemon half: the records (kept.ts), the agent's tools (`decide`, `decision_fix`), what a new thread is told
// stands, and what passes between the user and the threads that decide: an answer goes to the thread that asked, what a
// thread decided to the one that started it, a change to whoever made what it changes, and a decision the user points at
// into their message, whole. Who may do what is checked here, by who asks: an agent its own (and what the threads it
// started made), the user alone what's asked and what's theirs. What's told is told from the records as they come to
// stand, each under a key of its own, so once.
import { randomUUID } from 'node:crypto'
import { defineExtension, defineTool, section } from '@earendil-works/pi-durable'
import { arr, bool, int, lit, obj, oneOf, opt, str, union, unknown } from '@earendil-works/pi-schema'
import { defineAction, defineDaemonExtension } from '@superegotools/daemon'
import { currentDecision, decisionName, decisionWords, DECISION_WEIGHTS, linkTo, replacedBy, RpcError, type Decision, type DecisionOpen, type DecisionThread, type Json, type ThreadInfo } from '@superegotools/protocol'
import { createStore } from './kept.ts'
import * as records from './records.ts'
import { lineOf, nameOf, Refused, saidOf, standing, type Truth } from './records.ts'
import { about, ACTIONS, DECIDE, FIX, INSTEAD, isNew, leadingRefs, MADE, MENTION, named, newestFirst, refsIn, withoutLeadingRefs, type Made } from './shared.ts'

const DECIDE_DESCRIPTION = `Put a choice you made on record, for the user to see and later agents to follow. The test: would the user be surprised to find this out later, or might they have chosen the other way? If neither, don't. Most work has none.
- direction: it changes where the project goes, changes something for everyone beyond the task, or goes against something the user said or approved. ("Copying the user's setup starts off, though the approved mockup had it on.")
- notable: the user or others will notice it, it costs to undo, or it could well have gone the other way. ("Pull requests come from the app's bot, not the user." "An archived one can't be brought back.")
Not: how you built it (where data is kept, limits and numbers you picked, tests, how work was split), or what you were told to do.
What can't be undone, costs money or touches the user's accounts is asked (ask_user with \`decision\`), never just recorded.
Record it as you make it. It stands unless the user changes it: don't wait, and don't ask for approval.`

const FIX_DESCRIPTION = 'Reword a decision you or a thread you started recorded, or take it back (`take_back`: why). To choose differently, ' +
  `${DECIDE} with \`replaces\`. One of the user's is only theirs to change: ask.`

const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const text = (value: string) => ({ output: [{ type: 'text' as const, text: value }] })
const sentence = (value: string) => value.trim().replace(/\s+/g, ' ')
/**
 * What a thread was told stands as it first ran, kept with it so its prompt stays as it was; and since, each it knows of
 * and which wording. `next`: what the message under `request` tells it (`said`), true once that very message is in.
 */
type Told = { list: string; ids: Record<string, number>; next?: { request: string; said: string; ids: Record<string, number> } }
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
      if (d.by === 'user' || d.state === 'asked') {
        throw new Error(`${nameOf(d)} is the user's${d.state === 'asked' ? ' to answer' : ''}: you can't ${what}. Ask them (ask_user with \`decision: { weight, replaces: "${decisionName(d) ?? d.id}" }\`).`)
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
    /** The user's answer kept; or, what it would replace not being what they were shown, the question asked again (`stale`). */
    async function answerFor(scope: string, id: string, said: string, on?: 'board' | 'thread' | 'pane') {
      let stale: string | undefined
      await act(scope, (t) => { stale = records.staleOf(t, id); return stale ? records.askAgain(t, id) : records.answer(t, id, said, Date.now(), on) })
      if (stale) throw new RpcError('stale', stale)
    }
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
          weight: oneOf(DECISION_WEIGHTS),
          about: opt(arr(str({ minLength: 1 }), { maxItems: 8, description: 'Lanes it is about, if not your own.' })),
          replaces: opt(str({ minLength: 1, description: 'One of yours it replaces: D9.' })),
        }),
        // Asked again after a restart, the same call is the same record.
        replay: 'safe',
        async execute({ choice, instead, why, weight, about: lanes, replaces }, api) {
          await opened
          const thread = await threadOf(api.conversationId)
          const scope = await store.scopeOf(thread)
          const all = await store.all(scope)
          const id = `${thread.id}-${api.callId}`.replace(/[^A-Za-z0-9-]/g, '-') + `-${me.slice(0, 8)}`
          if (!all.some((d) => d.id === id)) {
            const old = replaces ? find(all, replaces, scope) : undefined
            if (old) await ownOrRefuse(thread, old, 'replace it')
            await store.edit(scope, (t) => records.decide(t, { id, at: Date.now(), weight, about: lanes ?? [], ...makerOf(thread), ...(old ? { replaces: old.id } : {}) }, { choice, instead, why }))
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
          id: str({ minLength: 1, description: 'D9' }), choice: opt(words.choice), instead: opt(words.instead), why: opt(words.why), weight: opt(oneOf(DECISION_WEIGHTS)),
          take_back: opt(str({ minLength: 1, maxLength: 200 })),
        }),
        async execute({ id: ref, choice, instead, why, weight, take_back: taken }, api) {
          await opened
          const thread = await threadOf(api.conversationId)
          const scope = await store.scopeOf(thread)
          const d = find(await store.all(scope), ref, scope)
          await ownOrRefuse(thread, d, taken ? 'take it back' : 'reword it')
          if (!taken && !choice && !instead && !why && !weight) throw new Error('Nothing to change: give new words, a weight, or `take_back`.')
          await store.edit(scope, (t) => taken ? records.takeBack(t, d.id, taken) : records.fix(t, d.id, { ...(choice ? { choice } : {}), ...(instead ? { instead } : {}), ...(why ? { why } : {}) }, weight))
          return { ...text(taken ? `${nameOf(d)} is taken back.` : `${nameOf(d)} is reworded.`), details: { scope, id: d.id } }
        },
      }),
    ]

    // ── What a new thread is told ─────────────────────────────────────────────────────────────────────────────────────
    const told = superego.state<Told>()
    const reading = new Map<string, Promise<Told>>()
    /** Read once, as the thread first runs. */
    const toldOf = (id: string): Promise<Told> => {
      let now = reading.get(id)
      if (!now) {
        now = (async () => {
          const kept = await told.get(id)
          if (kept) return kept
          await opened
          const stands = standing(await store.all(await store.scopeOf(await superego.threads.get(id))))
          const fresh: Told = { list: stands.map((d) => `- ${lineOf(d)}`).join('\n'), ids: Object.fromEntries(stands.map((d) => [d.id, d.words])) }
          await told.set(id, fresh)
          return fresh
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
          const { list } = await toldOf(id)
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
      const state = d.state === 'asked' ? 'waits on the user' : now.state === 'decided' ? now === d ? 'stands' : `no longer stands: ${saidOf(now)} does` : 'no longer stands'
      return [
        `${decisionName(d) ?? d.id} · ${d.choice}`,
        ...(d.options?.length ? [`  options: ${d.options.map((o, i) => `${i + 1}. ${o.label}${o.description ? ` (${sentence(o.description)})` : ''}`).join('; ')}`] : []),
        ...(d.answer ? [`  answer: ${d.answer.text}`] : []),
        ...(d.instead ? [`  instead of: ${d.instead}`] : []),
        ...(d.why ? [`  why: ${d.why}`] : []),
        ...(d.question && sentence(d.question) !== d.choice ? [`  asked: ${sentence(d.question).slice(0, 2_000)}`] : []),
        ...(d.about.length ? [`  about: ${d.about.join(', ')}`] : []),
        `  link: [${decisionName(d) ?? 'it'}](${MENTION}:${d.id})`,
        `  ${d.weight}, ${d.state === 'asked' ? 'asked' : 'decided'} by ${d.by === 'user' ? 'the user' : madeBy(d.thread, here)}${d.by === 'user' && d.thread ? `, asked by ${madeBy(d.thread, here)}` : ''}, ${at(d.answer?.at ?? d.at)}, ${state}`,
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
        if (said.length) blocks.push(`<decisions>\n${said.join('\n')}\n</decisions>`)
      }
      const moved = await changedSince(thread, requestId).catch((error: unknown) => { superego.problem(`Telling a thread what changed failed: ${message(error)}`); return undefined })
      if (moved) blocks.push(moved)
      if (blocks.length) return [...content, ...blocks.map((block) => ({ type: 'text' as const, text: block }))]
    })

    /** What a thread was told that has changed since, as it stands by now: said with its next message, and again until one is in. */
    async function changedSince(thread: ThreadInfo, request?: string): Promise<string | undefined> {
      let list = await told.get(thread.id)
      if (!list) return undefined
      await opened
      if (list.next && (await superego.threads.message(thread.id, list.next.request))?.includes(list.next.said)) list = { list: list.list, ids: list.next.ids }
      const all = await store.all(await store.scopeOf(thread))
      const ids = { ...list.ids }
      const lines = Object.entries(list.ids).flatMap(([id, words]) => {
        const d = all.find((o) => o.id === id)
        if (!d || (d.state !== 'changed' && d.words <= words)) return []
        if (d.state !== 'changed') { ids[id] = d.words; return [`Reworded: ${lineOf(d)}`] }
        delete ids[id]
        const now = currentDecision(all, d)
        if (now.state !== 'decided') return [`${nameOf(d)} no longer stands`]
        const known = ids[now.id] !== undefined
        ids[now.id] = now.words
        return [`${nameOf(d)} no longer stands${known ? `: ${nameOf(now)} does` : `. Instead, ${lineOf(now)}`}`]
      })
      if (!lines.length) return undefined
      const said = `<decisions_changed>\n${lines.join('\n')}\n</decisions_changed>`
      await told.set(thread.id, { list: list.list, ids: request ? list.ids : ids, ...(request ? { next: { request, said, ids } } : {}) })
      return said
    }

    // ── What each thread hears ────────────────────────────────────────────────────────────────────────────────────────
    const passing = new Set<string>()
    /** Done once for `what`, kept so once it's done: tried again as anything next changes, or in a minute. */
    function once(scope: string, what: string[], work: (last: boolean) => Promise<unknown>) {
      const key = `${scope}\n${what.join()}`
      if (passing.has(key)) return
      passing.add(key)
      void (async () => {
        for (const wait of [1_000, 10_000, 60_000, 0]) {
          try { await work(!wait); await store.tell(scope, what); return } catch (error) {
            if (superego.signal.aborted) return
            console.error(`decisions: passing on ${what.join()} failed:`, error)
            if (!wait) { superego.problem(`Telling a thread about a decision failed: ${message(error)}`); return }
            await new Promise((resolve) => { setTimeout(resolve, wait).unref() })
          }
        }
      })().finally(() => passing.delete(key))
    }
    const notFound = (error: unknown) => ['not_found', 'unknown_action'].includes(String((error as { kind?: unknown } | null)?.kind))

    /** Said by the extension that asked, in its own way and order, to its thread: whether it was. */
    async function byItsOwn(d: Decision, params: { answered: boolean; change?: { id: string; key: string; text: string } }, key: string, last: boolean): Promise<boolean> {
      if (!d.via || d.via === 'agent-ui') return false
      try { await superego.dispatch(`${d.via}.decision`, { thread: d.thread!.id, decision: d.id, ...params }); return true } catch (error) {
        // A profile's (Lead) starts after this one, and may have told it already: waited for, and told here only if it stays away.
        if (!notFound(error) || (!last && !superego.extensions().some((e) => e.name === d.via))) throw error
      }
      return superego.threads.sent(d.thread!.id, `${d.via}:${key}`)
    }
    /** The user's answer, to the thread that asked: the extension that asked says it its way, else as a message. One changed since says so. */
    async function tellAsker(scope: string, given: Decision, last: boolean) {
      const all = await store.all(scope)
      const d = all.find((o) => o.id === given.id) ?? given
      const now = currentDecision(all, d)
      const thread = await superego.threads.get(d.thread!.id).catch(() => undefined)
      if (!thread) return
      if (d.via === 'agent-ui') {
        // Its question holds it: answered there, unless that's where the answer came from.
        await superego.dispatch('agent-ui.answer', { id: d.call, text: now === d ? d.answer!.text : now.answer?.text ?? now.choice }).catch((error: unknown) => { if (!notFound(error)) throw error })
        return
      }
      if (await byItsOwn(d, { answered: true }, answerKey(d), last) || thread.archived) return
      await superego.threads.send(thread.id, `Decision ${nameOf(d)}: ${d.question ?? d.choice}\n→ ${d.answer!.text}${now === d ? '' : `\nIt no longer stands: ${decisionWords(now)} does.`}`, { whenBusy: 'followUp', key: answerKey(d) })
    }
    const answerKey = (d: Decision) => `answer:${d.id}:${d.answer!.at}`

    /** The one whose work a decision is: whoever made it, or of the user's own words, whoever made what they stand in place of. */
    function madeOf(d: Decision, byId: ReadonlyMap<string, Decision>, passed = new Set<string>()): Decision {
      if (d.by === 'agent' || d.question || passed.has(d.id)) return d
      passed.add(d.id)
      const old = (d.replaces ?? []).flatMap((id) => byId.get(id) ?? [])[0]
      return old ? madeOf(old, byId, passed) : d
    }
    /** A change made on a decision's own row, with no message: to the thread whose work it is, or who started that one, whole. */
    async function tellMaker(scope: string, d: Decision, old: Decision, byId: ReadonlyMap<string, Decision>, last: boolean) {
      const made = madeOf(old, byId)
      const key = `change:${d.id}:${old.id}`
      const text = `The user changed ${nameOf(old)} (“${old.answer?.text ?? old.choice}”): ${saidOf(d)}. It's on record already: don't record it. Do the work this changes${made.about.length ? `; it's about ${made.about.join(', ')}: a lane on another machine is sent it` : ''}.`
      // Behind the answer it changes, where that waits still.
      if (made.thread && await byItsOwn(made, { answered: false, change: { id: d.id, key, text } }, key, last)) return
      for (const id of [made.thread?.id, made.parent?.machine === me ? made.parent.id : undefined, conversationOf(scope)]) {
        const thread = id && await superego.threads.get(id).catch(() => undefined)
        if (!thread || thread.archived) continue
        await superego.threads.send(thread.id, text, { whenBusy: 'followUp', key })
        return
      }
    }

    /** The project's conversation here. */
    const conversationOf = (scope: string) => superego.projects.list().find((p) => p.id === scope)?.conversations?.[me]
    /** Who hears what a thread decided: who started it, or else its project's conversation. */
    const hearer = (scope: string, d: Decision): string | undefined => {
      if (d.parent) return d.parent.machine === me ? d.parent.id : undefined
      const conversation = conversationOf(scope)
      return conversation !== d.thread?.id ? conversation : undefined
    }
    const isMade = (d: Decision) => d.by === 'agent' && !d.question

    const unpassed = (error: unknown) => { if (!superego.signal.aborted) superego.problem(`Passing on what was decided failed: ${message(error)}`) }
    async function pass(scope: string, now: readonly Decision[], before: readonly Decision[]) {
      const byId = new Map(now.map((d) => [d.id, d]))
      const was = new Map(before.map((d) => [d.id, d.rev]))
      const told = store.told(scope)
      /** What an open question's answer would replace, and which wording of it: its asker draws that. */
      const over = (all: readonly Decision[], d: Decision) => { const it = d.replaces && replacedBy(all, d); return it && `${it.id} ${it.rev}` }
      for (const d of now) {
        if (d.by === 'user' && d.replaces && !d.question && !d.thread) {
          for (const id of d.replaces) {
            const old = byId.get(id), key = `change:${d.id}:${id}`
            if (old && !told(key)) once(scope, [key], (last) => tellMaker(scope, d, old, byId, last))
          }
        }
        if (!d.thread || !d.question) continue
        if (d.answer?.by === 'user' && !told(answerKey(d))) once(scope, [answerKey(d)], (last) => tellAsker(scope, d, last))
        else if (d.via && d.via !== 'agent-ui' && (was.get(d.id) !== d.rev || over(now, d) !== over(before, d))) {
          void superego.dispatch(`${d.via}.decision`, { thread: d.thread.id, decision: d.id, answered: false }).catch((error: unknown) => { if (!notFound(error)) console.error(`decisions: saying ${d.id} changed failed:`, error) })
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
            agent: `${who} decided:\n${group.map((d) => `- ${d.weight}, ${lineOf(d)}. ${d.why ?? ''}`).join('\n')}\nThey stand. Take back or reword what doesn't belong (${FIX}). When you report to the user, name the rest in a line, linked: ${group.slice(0, 2).map((d) => `[${nameOf(d)}](${MENTION}:${d.id})`).join(', ')}.`,
          })
        })
      }
    }
    store.onChange((scope, now, before) => {
      void pass(scope, now, before).catch(unpassed)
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
      for (const id of new Set(now.flatMap((d) => d.thread?.machine === me && isMade(d) && !d.ended ? [d.thread.id] : []))) {
        const thread = await superego.threads.get(id).catch(() => undefined)
        if (thread && !['working', 'blocked'].includes(thread.status.state)) await endedRun(scope, id)
      }
      await settleSent(scope)
      await pass(scope, await store.all(scope), now)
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
      id: ACTIONS.answer, title: 'Answer a decision', expose: ['ui', 'cli'], consent: true,
      params: obj({ id: str({ minLength: 1 }), text: str({ minLength: 1 }), on: opt(union([lit('board'), lit('thread'), lit('pane')])), ...SCOPE }),
      async run({ id, text: said, on, scope }) {
        const found = await findAnywhere(id, scope)
        await answerFor(found.scope, found.d.id, said, on)
        return null
      },
    }))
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
      description: 'Newest first. `show`: all, open, new, standing, changed, unseen (never on screen) or unopened (an agent’s, never opened by the user). `project`: its id or name; `thread`: the project of that thread. Neither: every project.',
      params: obj({ project: opt(str()), thread: opt(str()), show: opt(oneOf(['all', 'open', 'new', 'standing', 'changed', 'unseen', 'unopened'] as const)), weight: opt(oneOf(DECISION_WEIGHTS)) }),
      async run({ project, thread, show = 'all', weight }) {
        await opened
        const found = project && superego.projects.list().find((p) => p.id === project || p.name.toLowerCase() === project.toLowerCase())
        if (project && !found) throw new RpcError('not_found', `No project ${project}`, { hint: 'See superego project list.' })
        const scopes = found ? [found.id] : thread ? [await store.scopeOf(await superego.threads.get(thread))] : store.scopes()
        const shown = (d: Decision) => show === 'all' || (show === 'open' ? d.state === 'asked' : show === 'new' ? isNew(d) : show === 'standing' ? d.state === 'decided' : show === 'changed' ? d.state === 'changed'
          : d.by === 'agent' && d.state !== 'asked' && !(show === 'unseen' ? d.seen : d.opened))
        const lists = await Promise.all(scopes.map(async (scope) => {
          const all = await store.all(scope)
          return all.filter((d) => shown(d) && (!weight || d.weight === weight)).sort(newestFirst).map((d) => {
            const to = all.find((o) => o.id === d.to)
            return {
              name: decisionName(d) ?? null, id: d.id, in: store.nameOf(scope), state: d.state, weight: d.weight, by: d.by, choice: d.choice,
              ...(d.answer ? { answer: d.answer.text } : {}), ...(d.instead ? { instead: d.instead } : {}), ...(d.why ? { why: d.why } : {}),
              ...(to ? { now: nameOf(to), changedBy: d.changedBy ?? 'agent' } : {}), ...(d.taken ? { takenBack: d.taken } : {}),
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
    superego.action(defineAction({
      id: ACTIONS.ask, title: 'Put a question on record', expose: [], quiet: true,
      description: 'A question to the user as a decision of the project’s, for the extension that asks it: it hears of it by its own action `<extension>.decision` ({ thread, decision, answered, change }), which only Decisions may run. The same `call` again is the same one.',
      params: obj({
        thread: str(), call: str(), question: str({ minLength: 1 }), weight: opt(oneOf(DECISION_WEIGHTS)), about: opt(arr(str())), once: opt(bool()), replaces: opt(str()),
        options: opt(arr(obj({ label: str({ minLength: 1 }), description: opt(str()), image: opt(str()) }))),
        images: opt(arr(str())), open: opt(obj({ label: str({ minLength: 1 }), kind: str({ minLength: 1 }), params: opt(unknown()) })),
      }),
      async run({ thread: id, call, question, weight, about: lanes, once: only, replaces, options, images, open }, context) {
        const via = byExtension(context, 'put a question on record')
        await opened
        const thread = await superego.threads.get(id)
        const scope = await store.scopeOf(thread)
        const all = await store.all(scope)
        const had = all.find((d) => d.call === call && d.thread?.id === id && d.thread.machine === me)
        if (had) return had
        const old = replaces ? find(all, replaces, scope) : undefined
        const made = randomUUID().replaceAll('-', '')
        await store.edit(scope, (t) => records.ask(t, {
          id: made, at: Date.now(), question, options: options ?? [], weight: weight ?? 'notable', about: lanes ?? [], ...makerOf(thread), call, via, ...(only ? { once: true } : {}),
          ...(old ? { replaces: old.id } : {}), ...(images?.length ? { images } : {}), ...(open ? { open: open as DecisionOpen } : {}),
        })).catch(refused)
        return recordOf(scope, made)
      },
    }))
    // Agent UI's questions are answered in Agent UI, by the user: it alone may say so, before it tells its agent.
    superego.action(defineAction({
      id: ACTIONS.answered, title: 'Answer a question on record where it was asked', expose: [], quiet: true,
      params: obj({ id: str(), text: str({ minLength: 1 }) }),
      async run({ id, text: said }, context) {
        byExtension(context, 'say what the user answered', 'agent-ui')
        const { scope, d } = await findAnywhere(id)
        if (d.via !== 'agent-ui') throw new RpcError('forbidden', `${nameOf(d)} wasn't asked by Agent UI`)
        await answerFor(scope, d.id, said, 'thread')
        return null
      },
    }))
    superego.action(defineAction({
      id: ACTIONS.close, title: 'Close a question on record', expose: [], quiet: true,
      description: 'One settled elsewhere or moot: crossed out, with why. Its own extension’s only.',
      params: obj({ thread: str(), id: str(), note: str({ minLength: 1 }) }),
      async run({ thread: id, id: ref, note }, context) {
        const via = byExtension(context, 'close a question on record')
        await opened
        const scope = await store.scopeOf(await superego.threads.get(id))
        const d = find(await store.all(scope), ref, scope)
        if (d.via !== via || d.thread?.id !== id || d.thread.machine !== me) throw new RpcError('forbidden', `${nameOf(d)} wasn't asked by this thread`)
        if (d.state !== 'asked') return d
        await act(scope, (t) => records.close(t, d.id, note, Date.now()))
        return find(await store.all(scope), d.id, scope)
      },
    }))
    superego.action(defineAction({
      id: ACTIONS.about, title: 'Rename what questions on record are about', expose: [], quiet: true,
      description: 'A queued lane that started is its thread’s from then: the asking thread’s own questions, by the extension that asked them.',
      params: obj({ thread: str(), from: str(), to: str() }),
      async run({ thread: id, from, to }, context) {
        byExtension(context, 'rename what questions are about')
        await opened
        const scope = await store.scopeOf(await superego.threads.get(id))
        const ids = (await store.all(scope)).filter((d) => d.question && d.thread?.machine === me && d.thread.id === id && d.about.includes(from)).map((d) => d.id)
        if (ids.length) await store.edit(scope, (t) => records.rename(t, ids, from, to))
        return null
      },
    }))
    // Lead kept its board's decisions itself before: brought along whole, with their ids, once.
    superego.action(defineAction({
      id: ACTIONS.adopt, title: 'Bring decisions kept elsewhere along', expose: [], quiet: true,
      params: obj({ thread: str(), decisions: arr(unknown()), before: unknown() }),
      async run({ thread: id, decisions: given, before }, context) {
        const via = byExtension(context, 'bring decisions along', 'lead')
        await opened
        const thread = await superego.threads.get(id)
        const made = makerOf(thread)
        const brought = given.map((d) => d && typeof d === 'object' && !Array.isArray(d) ? { ...d, ...made, via } : d)
        // What was answered before was told then: kept so in the same write, before anyone hears of it.
        await store.adopt(await store.scopeOf(thread), brought, (d) => d.answer ? [answerKey(d)] : [], { thread: id, kept: before as Json })
        return null
      },
    }))
    /** The decisions a thread asked or made, each answered one with what stands in its place by `now`, by the extension that draws them (Lead's board). */
    superego.method('decisions.of', async ({ thread }) => {
      await opened
      const all = await store.all(await store.scopeOf(await superego.threads.get(thread)))
      return all.flatMap((d) => {
        if (d.thread?.machine !== me || d.thread.id !== thread) return []
        const over = replacedBy(all, d)
        if (over) return [{ ...d, replacing: { id: over.id, words: decisionWords(over) } }]
        const now = d.answer ? currentDecision(all, d) : d
        return [now === d ? d : { ...d, now: { ...(decisionName(now) ? { name: decisionName(now) } : {}), choice: now.answer?.text ?? now.choice } }]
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
