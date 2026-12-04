// threads: a thread's details and model, and the thread tools' rows. (Its list of threads is gone: the sidebar is the
// core's, and every thread is in ⌘L.) Its views:
// - details (`threads.details`): what the thread runs with, spent and touched, then what other extensions say of it (the
//   `details.section` slot: its MCP servers, say); beside it or not, ⌘I
// - the model (`threads.model`), in the title bar: its provider's mark, a button that shows or hides the details, and
//   pointed at, a card of the model (whose it is, its thinking, whose choice, what the thread has spent)
// It also draws the thread tools' rows and `thread:` links (rows.tsx); the tools themselves are thread-tools'.
import { Fragment, useMemo } from 'react'
import { defineAction, defineUiExtension, Slot, usePlacement, useShortcut, useThreadView, type MachineEntry, type WindowContext } from '@superego/app/ui'
import { type ThreadInfo } from '@superego/protocol'
import { HoverCard, ProviderMark, providerOf, SparkleIcon } from '@superego/ui'
import './styles.css'
import { ago } from './ago.ts'
import { registerLinks, registerRows } from './rows.tsx'
import { about } from './shared.ts'

/** The details view, and the action that puts it beside the thread or takes it away. */
const DETAILS = 'threads.details'

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.view(DETAILS, { title: 'Thread details', context: 'thread', fits: ['beside', 'pane'], component: DetailsPane })
    superego.view('threads.model', { title: 'Model', icon: SparkleIcon, context: 'thread', fits: ['header'], default: 'header', component: ModelButton, menuItem: ModelItem })
    registerRows(superego)
    registerLinks(superego)
    const action = (id: string, title: string, run: (c: WindowContext) => void, keys?: string) =>
      superego.action(defineAction({ id, title, ...(keys ? { keys } : {}), run: (_params, c) => run(c) }))
    action(DETAILS, 'Toggle thread details', (c) => void c.dispatch('layout.place', { view: DETAILS, place: 'beside' }, { source: 'threads' }), 'mod+i')
    // ⌘⌥↓ and ⌘⌥↑ too: the same step as thread.next and thread.previous, down the rows the sidebar shows.
    action('threads.next', 'Next thread', (c) => void c.dispatch('thread.next', {}, { source: 'threads' }), 'mod+alt+arrowdown')
    action('threads.previous', 'Previous thread', (c) => void c.dispatch('thread.previous', {}, { source: 'threads' }), 'mod+alt+arrowup')
  },
})

/** Whose choice the model is, by `modelFrom`. */
const MODEL_FROM: Record<NonNullable<ThreadInfo['modelFrom']>, (thread: ThreadInfo) => string> = {
  thread: () => 'This thread',
  extension: () => 'The extension running it',
  profile: (thread) => thread.profile ? `Profile ${thread.profile.name}` : 'Its profile',
  machine: () => "This machine's settings",
}

/**
 * What the model's card says: the model, then whose it is, how hard it thinks, whose choice it is, how full its context
 * is, and what the thread has spent. A thread of another kind of agent (Claude Agent) says so in a line under the model
 * ("high · runs your Claude Code"), and no cost: its agent isn't billed by the token.
 */
export function modelCard(thread: ThreadInfo): { title: string; line?: string; rows: [string, string][] } {
  const context: [string, string][] = thread.context ? [['Context', contextSaid(thread.context)]] : []
  if (thread.agent) {
    const line = [thread.thinking, thread.agent.about].filter(Boolean).join(' · ')
    return {
      title: thread.model ?? thread.agent.title,
      ...(line ? { line } : {}),
      rows: [
        ...thread.modelFrom ? [['Chosen by', MODEL_FROM[thread.modelFrom](thread)] as [string, string]] : [],
        ...context,
      ],
    }
  }
  if (!thread.model) return { title: 'No model yet', rows: thread.cost ? [['Cost', `$${thread.cost.toFixed(2)}`]] : [] }
  return {
    title: thread.model,
    rows: [
      ...thread.provider ? [['Provider', providerOf(thread.provider)] as [string, string]] : [],
      ['Thinking', thread.thinking ?? 'off'],
      ...thread.modelFrom ? [['Chosen by', MODEL_FROM[thread.modelFrom](thread)] as [string, string]] : [],
      ...context,
      ['Cost', `$${(thread.cost ?? 0).toFixed(2)}`],
    ],
  }
}

/** How full a context is: "12% · 120k of 1M". */
export function contextSaid({ tokens, max }: { tokens: number; max: number }) {
  const short = (n: number) => n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n)
  return `${max ? Math.round((tokens / max) * 100) : 0}% · ${short(tokens)} of ${short(max)}`
}

/** The model's row in the title bar's ··· menu, when there's no room for its button. */
function ModelItem({ thread }: { thread: ThreadInfo }) {
  return <>Model: {thread.model ?? 'none'}</>
}

/**
 * In the title bar: the model the thread runs with, as its provider's mark, a button that shows or hides the thread's
 * details (lit while they're shown); pointed at, a card of the model.
 */
export function ModelButton({ thread }: { thread: ThreadInfo }) {
  const [on, setOn] = usePlacement(DETAILS, 'beside')
  const keys = useShortcut(DETAILS)
  const card = modelCard(thread)
  return (
    <HoverCard side="bottom" className="threads-model-card" card={
      <>
        <div className="threads-model-card__name">{card.title}</div>
        {card.line && <div className="threads-model-card__line">{card.line}</div>}
        {card.rows.length > 0 && <dl>{card.rows.map(([label, value]) => <Fragment key={label}><dt>{label}</dt><dd>{value}</dd></Fragment>)}</dl>}
        {keys && <div className="threads-model-card__keys">Thread details <kbd>{keys}</kbd></div>}
      </>
    }>
      <button type="button" className={`threads-model ${on ? 'is-on' : ''}`} aria-pressed={Boolean(on)}
        aria-label={`${card.title}: ${on ? 'hide' : 'show'} thread details`} onClick={() => setOn()}>
        {thread.provider ? <ProviderMark provider={thread.provider} size={15} aria-hidden /> : <SparkleIcon size={15} aria-hidden />}
      </button>
    </HoverCard>
  )
}

type ToolCall = { name: string; arguments?: Record<string, unknown> }

/** The details: facts about the thread, and what its tools did. */
function DetailsPane({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const view = useThreadView(machine.id, machine.state === 'connected', thread.id)
  const { tools, files } = useMemo(() => {
    const tools = new Map<string, { count: number; failed: number }>()
    const files = new Set<string>()
    const failed = new Set<string>()
    for (const entry of view?.entries ?? []) {
      const message = entry.model?.[0] as { role?: string; isError?: boolean; toolCallId?: string; content?: unknown } | undefined
      if (message?.role === 'toolResult' && message.isError && message.toolCallId) failed.add(message.toolCallId)
    }
    for (const entry of view?.entries ?? []) {
      const message = entry.model?.[0] as { role?: string; content?: ({ type: string; id?: string } & ToolCall)[] } | undefined
      if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue
      for (const block of message.content) {
        if (block.type !== 'toolCall') continue
        const t = tools.get(block.name) ?? { count: 0, failed: 0 }
        t.count++
        if (block.id && failed.has(block.id)) t.failed++
        tools.set(block.name, t)
        const path = block.arguments?.path
        if (typeof path === 'string' && ['read', 'write', 'edit'].includes(block.name)) files.add(path)
      }
    }
    return { tools, files: [...files] }
  }, [view?.entries])
  const time = (at: number) => new Date(at).toLocaleString(undefined, { hour: '2-digit', minute: '2-digit', month: 'short', day: 'numeric' })
  return (
    <div className="threads-details superego-selectable">
      <h5>Thread</h5>
      <dl>
        <dt>Machine</dt><dd>{machine.label}</dd>
        <dt>Folder</dt><dd>{thread.cwd.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~')}</dd>
        {thread.model && <><dt>Model</dt><dd>{thread.model}</dd></>}
        {thread.context && <><dt>Context</dt><dd>{contextSaid(thread.context)}</dd></>}
        <dt>Started</dt><dd>{time(thread.createdAt)}</dd>
        <dt>Active</dt><dd>{ago(thread.activeAt)}</dd>
        {thread.cost !== undefined && <><dt>Cost</dt><dd>${thread.cost.toFixed(2)}</dd></>}
      </dl>
      {tools.size > 0 && (
        <>
          <h5>Tools</h5>
          <dl>{[...tools].map(([name, t]) => <Fragment key={name}><dt>{name}</dt><dd>{t.count}{t.failed ? ` · ${t.failed} failed` : ''}</dd></Fragment>)}</dl>
        </>
      )}
      {files.length > 0 && (
        <>
          <h5>Files touched</h5>
          {files.map((file) => <div key={file} className="threads-details__file">{file}</div>)}
        </>
      )}
      <Slot name="details.section" props={{ machine, thread }} />
    </div>
  )
}
