// agent-ui, daemon half: the agent's ways to ask the user things and show them UI of its own.
// - `ask_user` puts a question in words, `ask_ui` puts blocks; both wait. While they do, the thread shows as blocked
//   (needs you), and what it waits on is published in the thread's scope, oldest first, for every client: any of them
//   answers it (`agent-ui.answer`). The call is parked meanwhile, and its answer kept as it's given, so a restart loses
//   neither.
// - `show_ui` draws blocks in the transcript and returns at once; what's pressed later is the user's next message.
// - `open_ui` and `update_ui` draw blocks in a `ui` pane beside the thread, kept with the thread (this extension's
//   state in its document, so it survives a restart and goes with the thread when it's forked or archived) and
//   published from there (`state({ publish })`) for the pane to draw.
// The blocks are described once, in a prompt section the tools' descriptions point to.
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { defineExtension, defineSignal, defineTool, section, type ToolExecutionApi, type ToolPark } from '@earendil-works/pi-durable'
import { arr, bool, map, obj, opt, str, union, unknown, unsafe } from '@earendil-works/pi-schema'
import { canPark, defineAction, defineDaemonExtension } from '@superegotools/daemon'
import { answerOf, BLOCKS_GUIDE, blocksParameter, checkBlocks, decisionName, RpcError, type BlocksUse, type Decision, type Reply, type Value } from '@superegotools/protocol'
import {
  about, ANSWER, ASK, ASK_USER, GUIDE_SECTION, KIND, OPEN, PANES, SHOW, UPDATE, WAITING,
  type AskDetails, type From, type Keep, type Option, type PaneSpec, type QuestionDetails, type Spec, type ThreadPanes, type Waiting,
} from './shared.ts'

/** The panes' UI a thread keeps: the newest this many, so its state (and the value sent to its windows) stays small. */
const KEPT = 20

/** What an ask waited for: the reply, and where it was given when that wasn't its thread. */
type Answer = { reply: Reply; from?: From }

/** An answer, as it's delivered to the call that waits for it. */
export const ANSWERED = defineSignal({
  name: 'agent-ui.answered', version: 1,
  schema: unsafe<Answer>(obj({
    reply: obj({ values: map(unknown()), button: opt(str()), text: opt(str()) }),
    from: opt(obj({ where: str({ minLength: 1 }) })),
  })),
})
/** The key a call waits on: each asks once. */
export const KEY = 'answer'

/** The blocks agents draw: their buttons answer, and never run an action. */
const AGENT: BlocksUse = { by: 'agent' }

const BLOCKS = `Blocks: see ${GUIDE_SECTION} in your instructions.`

const GUIDE = `${SHOW}, ${ASK}, ${OPEN} and ${UPDATE} draw the blocks you write, top to bottom.\n${BLOCKS_GUIDE}`

const ASK_USER_DESCRIPTION = 'Ask the user a question and wait for the answer: for decisions and facts only they have, not '
  + 'permission to do what was asked. The question is Markdown: any context first, the question itself as the last '
  + 'paragraph. Offer options when the likely answers are known (a short label each, a description where it needs '
  + 'one); they can still answer freely. `decision`: only when it asks for a staying, defining product decision or rule '
  + '(what the `decide` tool would record, were it yours to make): the answer is kept as the user\'s decision, shown in '
  + 'the thread and on the project\'s board; `replaces`, one their answer would replace. Never for a go-ahead ("Push '
  + 'now?"), a fact, or an implementation detail (which port, which library).'

const SHOW_DESCRIPTION = `Show UI in the transcript and return at once. A button pressed or choice picked later arrives as the user's next message ("→ Option B", with any inputs' values); don't wait for it.
For what's clearer seen than read: options side by side with previews, a comparison table, a small dashboard or chart, next steps as buttons. Not for ordinary answers, explanations, summaries or code: most replies need no UI. To wait for the answer, use ${ASK}. ${BLOCKS}`

const ASK_DESCRIPTION = `Ask through UI and wait for the answer: options with descriptions or previews, a short form, buttons. Returns JSON { values, button }: values by input id; button is the pressed button's id, or "submit" (the submit button, or a lone single choice picked); where it tunes (lengths, colours, a preview), also changed (the ids moved) and tokens (the labels of the stops and swatches the values sit on). An answer in words instead: { text }.
For a decision with several parts or options that need showing: looks side by side (choice style side, with previews), or values to dial in by eye against a live preview. A plain question goes to ${ASK_USER}: no form for one yes/no. "submit" labels the submit button. ${BLOCKS}`

const OPEN_DESCRIPTION = `Open a pane of UI beside the conversation, or redraw one (same id). Returns at once; what the user presses or picks there arrives as their next message ("→ Deploy", with any inputs' values). Change it later with ${UPDATE}.
For what the user keeps looking at or returns to while you work: a dashboard, checklist, control panel, comparison, live chart. A one-off answer is text; a question that needs an answer before you go on is asked in the conversation. ${BLOCKS}`

const UPDATE_DESCRIPTION = `Redraw a pane from ${OPEN}, by id: new blocks replace the old (and the title, if given). It doesn't reopen a pane the user closed; ${OPEN} with the same id does.`

/** An option as given (a label, or a label and a description), as the UI shows it. */
const optionOf = (option: string | Option): Option =>
  typeof option === 'string' ? { label: option } : { label: option.label, ...(option.description ? { description: option.description } : {}) }

const specOf = ({ title, blocks, submit }: { title?: string | undefined; blocks: unknown; submit?: string | undefined }): Spec =>
  ({ ...(title ? { title } : {}), blocks: checkBlocks(blocks, AGENT), ...(submit ? { submit } : {}) })

export default defineDaemonExtension({
  ...about,
  setup(superego) {
    /** The thread a call is in (a subagent's, its top thread's): where what it asks or draws is published. */
    const threadOf = (conversationId: number) => {
      const thread = superego.threads.of(conversationId)
      if (thread === undefined) throw new Error('Only a thread can ask the user or draw UI: this conversation is none.')
      return thread
    }

    // ── Waiting on the user: one queue for both asking tools, oldest first ────────────────────────────────────────
    const waiting = superego.scopedValue<Waiting[]>(WAITING, [])
    /** The calls that wait, each parked with what it asked: kept with its run, as its answer is, so over restarts. */
    const parked = superego.parked<Waiting, Answer>(ANSWERED, ({ thread }) => publish(thread))
    /** Those of another kind of agent's turn (Claude Agent's), which can't park: held here, for as long as the turn. */
    const held = new Set<{ entry: Waiting; resolve(answer: Answer): void }>()

    const publish = (thread: string) => {
      const list = [...parked.list().map((call) => call.checkpoint), ...[...held].map((h) => h.entry)].filter((w) => w.thread === thread)
      if (list.length) waiting.set(thread, list)
      else waiting.delete(thread)
      superego.invalidate()
    }
    for (const thread of new Set(parked.list().map((call) => call.checkpoint.thread))) publish(thread)

    /** Hold `entry` until it's answered, or its call withdrawn. */
    async function hold(entry: Waiting, signal: AbortSignal | undefined): Promise<Answer> {
      // Stopped before it was asked (while its details were kept): withdrawn at once, never published.
      if (signal?.aborted) throw new Error('The question was withdrawn')
      const holding = { entry, resolve: (_: Answer) => {} }
      try {
        return await new Promise<Answer>((resolve, reject) => {
          holding.resolve = resolve
          signal?.addEventListener('abort', () => reject(new Error('The question was withdrawn')), { once: true })
          held.add(holding)
          publish(entry.thread)
        })
      } finally {
        held.delete(holding)
        publish(entry.thread)
      }
    }

    /** The answer to what a call asks, or, not answered yet, the park its tool returns to wait for it. */
    async function ask(entry: Waiting, api: ToolExecutionApi, context: Parameters<ToolExecutionApi['getTask']>[1]): Promise<Answer | ToolPark> {
      if (!await canPark(api, context)) return hold(entry, context.abortSignal)
      const answered = await api.readSignal(ANSWERED, KEY, context)
      return answered?.kind === 'value' ? answered.value : { kind: 'sleep', signals: [ANSWERED.key(KEY)], checkpoint: entry }
    }

    superego.status((thread) => {
      const first = waiting.get(thread)[0]
      if (!first) return undefined
      return { kind: 'question', msg: first.tool === ASK_USER ? first.question : first.title ?? 'Waiting for your answer' }
    })

    superego.action(defineAction({
      id: ANSWER, title: 'Answer what the agent is waiting on', runs: 'machine', expose: ['ui', 'cli'],
      // `from`: where it was answered, when not in its thread (a lead's board): kept with the answer, and said there.
      // `thread`: whose question it is; ids are the models' own, so two threads may wait on the same one.
      params: obj({ id: str(), thread: opt(str()), text: opt(str()), values: opt(unknown()), button: opt(str()), from: opt(obj({ where: str({ minLength: 1 }) })) }),
      async run({ id, thread, text, values, button, from }) {
        const gone = () => new RpcError('not_found', 'That question is no longer waiting')
        const matches = [...parked.list().map((call) => ({ entry: call.checkpoint, call })), ...held].filter(({ entry }) => entry.id === id && (thread === undefined || entry.thread === thread))
        const asked = matches[0]
        if (!asked) throw gone()
        if (matches.some(({ entry }) => entry.thread !== asked.entry.thread)) throw new RpcError('invalid', `More than one thread waits on a question ${id}: say which (thread)`)
        const words = text?.trim()
        if (text !== undefined && !words) throw new RpcError('invalid', 'An answer in words needs some words')
        if (asked.entry.tool === ASK_USER && words === undefined) throw new RpcError('invalid', 'A question is answered in words (text)')
        if (values !== undefined && (typeof values !== 'object' || values === null || Array.isArray(values))) throw new RpcError('invalid', 'values must be an object')
        const answer: Answer = {
          reply: { values: (values ?? {}) as Record<string, Value>, ...(button ? { button } : {}), ...(words !== undefined ? { text: words } : {}) },
          ...(from ? { from: { where: from.where } } : {}),
        }
        // Taken once, so a second answer at the same moment (another window) is told it's no longer waiting.
        if ('call' in asked) {
          const taken = await parked.signal(asked.call, answer)
          if (taken === 'invalid') throw new RpcError('invalid', 'That answer can’t be kept')
          if (taken !== 'delivered') throw gone()
        } else {
          held.delete(asked)
          asked.resolve(answer)
        }
        return null
      },
    }))

    // ── A question that asks for a standing choice: its answer kept as the user's decision (the Decisions extension's;
    // without it, the answer comes all the same, and says it wasn't kept) ─────────────────────────────────────────────────
    async function kept(thread: string, { id, question }: QuestionDetails, answer: string, { replaces }: Keep, from: From | undefined, signal: AbortSignal | undefined): Promise<{ id?: string; said: string }> {
      // As the daemon stops, Decisions may be gone before this call is: that's not how it ends. Cut off with the daemon,
      // the call takes the answer in again once it's back.
      const stopping = async () => {
        if (!superego.signal.aborted || !signal) return
        if (!signal.aborted) await once(signal, 'abort')
        signal.throwIfAborted()
      }
      await stopping()
      if (!superego.extensions().some((e) => e.name === 'decisions' && e.on)) return { said: 'It isn’t kept as a decision: Decisions isn’t running here.' }
      try {
        const d = await superego.dispatch('decisions.keep', { thread, call: id, question, answer, on: from ? 'board' : 'thread', ...(replaces ? { replaces } : {}) }) as Decision
        const over = replaces && !d.replaces?.length ? ` Nothing stands where ${replaces} was, so it replaces nothing.` : ''
        return { id: d.id, said: `(kept as ${decisionName(d) ?? 'a decision'})${over}` }
      } catch (error) {
        await stopping()
        superego.problem(`Keeping an answer as a decision failed: ${error instanceof Error ? error.message : String(error)}`)
        return { said: `It isn't kept as a decision: ${error instanceof Error ? error.message : String(error)}` }
      }
    }

    // ── Panes: kept with each thread, and published in its scope for its panes ───────────────────────────────────────
    const panes = superego.state<ThreadPanes>({ publish: { key: PANES, empty: {} } })
    const keep = async (thread: string, spec: PaneSpec) => {
      await panes.update(thread, (current) => {
        const all: ThreadPanes = { ...current, [spec.id]: spec }
        for (const id of Object.keys(all).sort((a, b) => all[a]!.at - all[b]!.at).slice(0, Math.max(0, Object.keys(all).length - KEPT))) delete all[id]
        return all
      })
    }

    superego.agent(defineExtension({
      name: 'agent-ui',
      sections: [section(GUIDE_SECTION, () => GUIDE)],
      tools: [
        defineTool({
          name: ASK_USER,
          description: ASK_USER_DESCRIPTION,
          parameters: obj({
            question: str({ minLength: 1 }),
            options: opt(arr(union([str(), obj({ label: str({ minLength: 1 }), description: opt(str()) })]))),
            decision: opt(bool()),
            replaces: opt(str({ minLength: 1, description: 'With `decision`: the one their answer would replace, D9.' })),
          }),
          // Parked, it waits through a restart; one cut off before that, or as it takes the answer in, runs again.
          replay: 'safe',
          async execute(args, api, context) {
            const details: QuestionDetails = { id: api.callId, question: args.question, options: (args.options ?? []).map(optionOf) }
            await api.details(details, context)
            const thread = threadOf(api.conversationId)
            if (args.replaces && !args.decision) throw new Error('`replaces` is for a question that asks for a decision: give `decision: true` too.')
            const decision: Keep | undefined = args.decision ? { ...(args.replaces ? { replaces: args.replaces } : {}) } : undefined
            const answered = await ask({ id: details.id, question: details.question, options: details.options, tool: ASK_USER, thread, at: api.now(), ...(decision ? { decision } : {}) }, api, context)
            if ('kind' in answered) return answered
            const { reply: { text = '' }, from } = answered
            const record = decision && await kept(thread, details, text, decision, from, context.abortSignal)
            return { output: [{ type: 'text', text: `The user answered: ${text}${record ? ` ${record.said}` : ''}` }], details: { ...details, answer: text, ...(record && record.id ? { decision: record.id } : {}), ...(from ? { from } : {}) } }
          },
        }),
        defineTool({
          name: SHOW,
          description: SHOW_DESCRIPTION,
          parameters: obj({ title: opt(str()), blocks: blocksParameter() }),
          replay: 'safe',
          async execute(args) {
            return {
              output: [{ type: 'text', text: 'Shown. Whatever the user presses or picks arrives as their next message.' }],
              details: specOf(args),
            }
          },
        }),
        defineTool({
          name: ASK,
          description: ASK_DESCRIPTION,
          parameters: obj({ title: opt(str({ description: 'What you are asking, in a few words' })), blocks: blocksParameter(), submit: opt(str()) }),
          // As ask_user.
          replay: 'safe',
          async execute(args, api, context) {
            const details: AskDetails = { id: api.callId, ...specOf(args) }
            await api.details(details, context)
            const answered = await ask({ ...details, tool: ASK, thread: threadOf(api.conversationId), at: api.now() }, api, context)
            if ('kind' in answered) return answered
            const { reply: answer, from } = answered
            // Where the blocks tune something, which values changed and the tokens they sit on come with them.
            const result = answer.text !== undefined ? { text: answer.text } : answerOf(details.blocks, answer)
            return { output: [{ type: 'text', text: JSON.stringify(result) }], details: { ...details, answer, ...(from ? { from } : {}) } }
          },
        }),
        defineTool({
          name: OPEN,
          description: OPEN_DESCRIPTION,
          parameters: obj({
            id: opt(str({ minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9_.-]+$', description: 'Your name for the pane, to update it by; made up when left out' })),
            title: str({ minLength: 1, description: 'The pane’s tab title' }),
            blocks: blocksParameter(),
          }),
          replay: 'safe',
          async execute(args, api) {
            const blocks = checkBlocks(args.blocks, AGENT)
            const thread = threadOf(api.conversationId)
            const id = args.id ?? randomUUID().slice(0, 6)
            await keep(thread, { id, title: args.title, blocks, at: api.now() })
            await superego.dispatch('pane.open', { thread, kind: KIND, title: args.title, params: { id } })
            return {
              output: [{ type: 'text', text: `Opened the pane "${args.title}" (id: ${id}). What the user presses there arrives as their next message.` }],
              details: { id, title: args.title, blocks },
            }
          },
        }),
        defineTool({
          name: UPDATE,
          description: UPDATE_DESCRIPTION,
          parameters: obj({ id: str({ minLength: 1 }), title: opt(str({ minLength: 1 })), blocks: blocksParameter() }),
          replay: 'safe',
          async execute(args, api) {
            const blocks = checkBlocks(args.blocks, AGENT)
            const thread = threadOf(api.conversationId)
            const current = (await panes.get(thread))?.[args.id]
            if (!current) throw new Error(`No UI pane "${args.id}" in this conversation. Open it with ${OPEN} first.`)
            const title = args.title ?? current.title
            await keep(thread, { ...current, title, blocks, at: api.now() })
            // A new title names its open panes' tabs too.
            if (args.title && args.title !== current.title) {
              const { panes: open = [] } = await superego.threads.get(thread)
              for (const pane of open.filter((p) => p.kind === KIND && (p.params as { id?: string } | undefined)?.id === args.id)) {
                await superego.dispatch('pane.update', { thread, pane: pane.id, title })
              }
            }
            return { output: [{ type: 'text', text: `Updated the pane "${title}".` }], details: { id: args.id, title, blocks } }
          },
        }),
      ],
    }))
  },
})
