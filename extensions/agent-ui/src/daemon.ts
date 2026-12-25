// agent-ui, daemon half: the agent's ways to ask the user things and show them UI of its own.
// - `ask_user` puts a question in words, `ask_ui` puts blocks; both wait. While they do, the thread shows as blocked
//   (needs you), and what it waits on is published in the thread's scope, oldest first, for every client: any of them
//   answers it (`agent-ui.answer`).
// - `show_ui` draws blocks in the transcript and returns at once; what's pressed later is the user's next message.
// - `open_ui` and `update_ui` draw blocks in a `ui` pane beside the thread, kept with the thread (this extension's
//   state in its document, so it survives a restart and goes with the thread when it's forked or archived) and
//   published from there (`state({ publish })`) for the pane to draw.
// The blocks are described once, in a prompt section the tools' descriptions point to.
import { randomUUID } from 'node:crypto'
import { defineExtension, defineTool, section } from '@earendil-works/pi-durable'
import { arr, lit, obj, opt, str, union, unknown } from '@earendil-works/pi-schema'
import { defineAction, defineDaemonExtension } from '@superegotools/daemon'
import { answerOf, BLOCKS_GUIDE, blocksParameter, checkBlocks, decisionName, RpcError, type BlocksUse, type Decision, type Reply, type Value } from '@superegotools/protocol'
import {
  about, ANSWER, ASK, ASK_USER, GUIDE_SECTION, KIND, OPEN, PANES, SHOW, UPDATE, WAITING,
  type AskDetails, type From, type Option, type PaneSpec, type QuestionDetails, type Spec, type ThreadPanes, type Waiting,
} from './shared.ts'

/** The panes' UI a thread keeps: the newest this many, so its state (and the value sent to its windows) stays small. */
const KEPT = 20

/** What an ask waited for: the reply, and where it was given when that wasn't its thread. */
type Answer = { reply: Reply; from?: From }

/** The blocks agents draw: their buttons answer, and never run an action. */
const AGENT: BlocksUse = { by: 'agent' }

const BLOCKS = `Blocks: see ${GUIDE_SECTION} in your instructions.`

const GUIDE = `${SHOW}, ${ASK}, ${OPEN} and ${UPDATE} draw the blocks you write, top to bottom.\n${BLOCKS_GUIDE}`

const ASK_USER_DESCRIPTION = 'Ask the user a question and wait for the answer: for decisions and facts only they have, not '
  + 'permission to do what was asked. The question is Markdown: any context first, the question itself as the last '
  + 'paragraph. Offer options when the likely answers are known (a short label each, a description where it needs '
  + 'one); they can still answer freely. `decision`: only when what they answer is a decision of the project\'s to keep '
  + '(what the `decide` tool would record, were it yours to make).'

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
    const answers = new Map<string, { tool: Waiting['tool']; resolve(answer: Answer): void }>()
    /** Those that go on record as decisions, by the question's id: the record's, or why there's none. */
    const recorded = new Map<string, Promise<{ id: string; name: string; problem?: undefined } | { id?: undefined; problem: string }>>()
    /** Where the user answered one of those, until the record says it's answered. */
    const answeredFrom = new Map<string, From>()

    /** Publish `entry` as waiting until it's answered (or the call is withdrawn): the answer, and where when elsewhere. */
    async function wait(entry: Waiting, signal: AbortSignal | undefined, recording?: Promise<{ id?: string | undefined }>): Promise<Answer> {
      // Stopped before it was asked (while its details were kept): withdrawn at once, never published.
      if (signal?.aborted) throw new Error('The question was withdrawn')
      const answered = new Promise<Answer>((resolve, reject) => {
        answers.set(entry.id, { tool: entry.tool, resolve })
        signal?.addEventListener('abort', () => reject(new Error('The question was withdrawn')), { once: true })
      })
      answered.catch(() => {}) // Withdrawn before it's shown: said below.
      try {
        // Shown once it's on record, with what an answer replaces: none is given unseen.
        const { id: decision } = await recording ?? {}
        if (!signal?.aborted) {
          waiting.update(entry.thread, (list) => [...list.filter((w) => w.id !== entry.id), { ...entry, ...(decision ? { decision } : {}) }])
          superego.invalidate()
        }
        return await answered
      } finally {
        answers.delete(entry.id)
        const left = waiting.get(entry.thread).filter((w) => w.id !== entry.id)
        if (left.length) waiting.set(entry.thread, left)
        else waiting.delete(entry.thread)
        superego.invalidate()
      }
    }

    superego.status((thread) => {
      const first = waiting.get(thread)[0]
      if (!first) return undefined
      return { kind: 'question', msg: first.tool === ASK_USER ? first.question : first.title ?? 'Waiting for your answer' }
    })

    superego.action(defineAction({
      id: ANSWER, title: 'Answer what the agent is waiting on', runs: 'machine', expose: ['ui', 'cli'],
      // `from`: where it was answered, when not in its thread (a lead's board): kept with the answer, and said there.
      params: obj({ id: str(), text: opt(str()), values: opt(unknown()), button: opt(str()), from: opt(obj({ where: str({ minLength: 1 }) })) }),
      async run({ id, text, values, button, from }, context) {
        const waiter = answers.get(id)
        if (!waiter) throw new RpcError('not_found', 'That question is no longer waiting')
        const words = text?.trim()
        if (text !== undefined && !words) throw new RpcError('invalid', 'An answer in words needs some words')
        if (waiter.tool === ASK_USER && words === undefined) throw new RpcError('invalid', 'A question is answered in words (text)')
        if (values !== undefined && (typeof values !== 'object' || values === null || Array.isArray(values))) throw new RpcError('invalid', 'values must be an object')
        const record = context.by === 'decisions' ? undefined : await recorded.get(id)
        if (record?.id) {
          // The record is where it's answered, once: refused there (another window was first, or what keeps it is out of
          // reach), it is here. Its agent hears what's kept.
          if (context.by || context.from) throw new RpcError('forbidden', 'A decision on record is the user’s to answer')
          if (from) answeredFrom.set(id, { where: from.where })
          await superego.dispatch('decisions.answered', { id: record.id, text: words! }).catch((error: unknown) => { answeredFrom.delete(id); throw error })
        }
        if (!answers.has(id)) { if (record?.id) return null; throw new RpcError('not_found', 'That question is no longer waiting') }
        // Taken now, so a second answer at the same moment (another window) is told it's no longer waiting.
        answers.delete(id)
        waiter.resolve({
          reply: { values: (values ?? {}) as Record<string, Value>, ...(button ? { button } : {}), ...(words !== undefined ? { text: words } : {}) },
          ...(from ?? answeredFrom.get(id) ? { from: { where: (from ?? answeredFrom.get(id))!.where } } : {}),
        })
        return null
      },
    }))

    // ── A question that's a decision of the project's: on record while it waits, and with its answer (the Decisions
    // extension's; without it, the question is asked all the same, and says it wasn't kept) ─────────────────────────────
    const failing = (what: string) => (error: unknown) => {
      if (!superego.signal.aborted) superego.problem(`${what} failed: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
    async function onRecord(thread: string, { id, question, options }: QuestionDetails, { weight, replaces }: { weight: 'direction' | 'notable'; replaces?: string | undefined }): Promise<{ id: string; name: string; problem?: undefined } | { id?: undefined; problem: string }> {
      if (!superego.extensions().some((e) => e.name === 'decisions' && e.on)) return { problem: 'It isn’t kept as a decision: Decisions isn’t running here.' }
      try {
        const kept = await superego.dispatch('decisions.ask', { thread, call: id, question, options, weight, ...(replaces ? { replaces } : {}) }) as Decision
        // Asked again after a restart, and answered on its record meanwhile.
        if (kept.answer?.by === 'user') answers.get(id)?.resolve({ reply: { values: {}, text: kept.answer.text } })
        return { id: kept.id, name: decisionName(kept) ? ` as ${decisionName(kept)}` : '' }
      } catch (error) {
        failing('Putting a question on record')(error)
        return { problem: `It isn't kept as a decision: ${error instanceof Error ? error.message : String(error)}` }
      }
    }
    /** Withdrawn unanswered (stopped): closed, so it doesn't wait on the user for ever. A restart asks it again as the same one. */
    async function closed(thread: string, id: string) {
      if (superego.signal.aborted) return
      await superego.dispatch('decisions.close', { thread, id, note: 'The agent was stopped before it was answered.' }).catch(failing('Closing a decision'))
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
            decision: opt(obj({
              weight: union([lit('direction'), lit('notable')]),
              replaces: opt(str({ minLength: 1, description: 'The one their answer would replace: D9.' })),
            })),
          }),
          // A restart while waiting asks again rather than giving up: the question still needs an answer.
          replay: 'safe',
          async execute(args, api, context) {
            const details: QuestionDetails = { id: api.callId, question: args.question, options: (args.options ?? []).map(optionOf) }
            await api.details(details, context)
            const thread = threadOf(api.conversationId)
            const recording = args.decision && onRecord(thread, details, args.decision)
            if (recording) recorded.set(details.id, recording)
            const reply = wait({ ...details, tool: ASK_USER, thread, at: api.now() }, context.abortSignal, recording)
            const { reply: { text = '' }, from } = await reply.catch(async (error: unknown) => {
              const { id } = await recording ?? {}
              if (id) await closed(thread, id)
              throw error
            }).finally(() => { recorded.delete(details.id); answeredFrom.delete(details.id) })
            const record = await recording
            const said = record && (record.id ? `It’s on record${record.name}.` : record.problem)
            return { output: [{ type: 'text', text: `The user answered: ${text}${said ? `${/[.!?]$/.test(text) ? '' : '.'} ${said}` : ''}` }], details: { ...details, answer: text, ...(record?.id ? { decision: record.id } : {}), ...(from ? { from } : {}) } }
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
          // As ask_user: asked again after a restart.
          replay: 'safe',
          async execute(args, api, context) {
            const details: AskDetails = { id: api.callId, ...specOf(args) }
            await api.details(details, context)
            const { reply: answer, from } = await wait({ ...details, tool: ASK, thread: threadOf(api.conversationId), at: api.now() }, context.abortSignal)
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
