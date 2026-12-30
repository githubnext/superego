// threads: a thread's details and model, and the thread tools' rows. (Its list of threads is gone: the sidebar is the
// core's, and every thread is in ⌘L.) Its views:
// - details (`threads.details`): a compact utility rail — model, profile, machine/folder, context meter, active surfaces and
//   open panes, related & referenced threads, and collapsible Files touched / Tools called / Metadata disclosures;
//   beside the thread or in a pane, ⌘I
// - the model (`threads.model`), in the title bar: its provider's mark, a button that shows or hides the details, and
//   pointed at, a card of the model (whose it is, its thinking, whose choice, what the thread has spent)
// It also draws the thread tools' rows and `thread:` links (rows.tsx); the tools themselves are thread-tools'.
import { Fragment, useMemo, useState, type MouseEvent } from 'react'
import {
  defineAction, defineUiExtension, fileKind, paneKind, paneTitle, shownPanes, Slot, useAllThreads, useApp, useDispatch,
  useMachines, usePlacement, useRegistry, useShortcut, useThreadView, type MachineEntry, type WindowContext,
} from '@superegotools/app/ui'
import { shipsWithApp, summarizeAgentCapabilities, threadPaneParams, type AgentCapability, type AgentCapabilityAction, type ThreadInfo } from '@superegotools/protocol'
import { CaretRightIcon, HoverCard, IdentificationBadgeIcon, machineColour, Popover, ProviderMark, providerOf, SparkleIcon, SquareSplitHorizontalIcon, StatusGlyph } from '@superegotools/ui'
import './styles.css'
import { ago } from './ago.ts'
import { linkedThread, registerLinks, registerRows } from './rows.tsx'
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

const shortCount = (n: number) => n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n)

/** How full a context is: "12% · 120k of 1M". */
export function contextSaid({ tokens, max }: { tokens: number; max: number }) {
  return `${max ? Math.round((tokens / max) * 100) : 0}% · ${shortCount(tokens)} of ${shortCount(max)}`
}

/** Compact context summary for the details rail: "25% · 267k". */
export function contextCompact({ tokens, max }: { tokens: number; max: number }) {
  return `${max ? Math.round((tokens / max) * 100) : 0}% · ${shortCount(tokens)}`
}

/**
 * Quiet title-bar label when a thread's agent has capability gaps ("Antigravity · Limited",
 * "Antigravity · Tools offline", "Claude Agent · Limited"). Absent when healthy or native.
 */
export function modelButtonLabel(thread: ThreadInfo): string | undefined {
  if (!thread.agent) return undefined
  const summary = summarizeAgentCapabilities(thread.agent.capabilities)
  return summary.badge ? `${thread.agent.title} · ${summary.badge}` : undefined
}

/** Collect deduplicated remedy actions from capability gaps. */
function remedyActions(gaps: readonly AgentCapability[]): AgentCapabilityAction[] {
  const actions: AgentCapabilityAction[] = []
  let hasNewThread = false
  let hasDetails = false
  const seenActions = new Set<string>()
  for (const gap of gaps) {
    const action = gap.action
    if (!action) continue
    if (action.kind === 'new-thread') {
      if (!hasNewThread) { hasNewThread = true; actions.push(action) }
    } else if (action.kind === 'details') {
      if (!hasDetails) { hasDetails = true; actions.push(action) }
    } else if (!seenActions.has(action.action)) {
      seenActions.add(action.action)
      actions.push(action)
    }
  }
  return actions
}

/** Dispatch a capability remedy action targeting this thread's actual machine and thread. */
function dispatchCapabilityAction(
  dispatch: ReturnType<typeof useDispatch>,
  action: AgentCapabilityAction,
  machine: MachineEntry | undefined,
  thread: ThreadInfo,
  source: string,
) {
  if (action.kind === 'new-thread') {
    void dispatch('thread.draft', { machine: machine?.id ?? 'local', cwd: thread.cwd }, { source })
      .catch((error) => console.error(error))
    return
  }
  if (action.kind !== 'action') return
  const params = action.action === 'thread.handoffSibling'
    ? {
        ...(action.params ?? {}),
        ...(machine ? { machine: machine.id } : {}),
        thread: typeof action.params?.thread === 'string' ? action.params.thread : thread.id,
      }
    : (action.params ?? {})
  void dispatch(action.action, params, { ...(machine ? { machine: machine.id } : {}), source })
    .catch((error) => console.error(error))
}

/** The model's row in the title bar's ··· menu, when there's no room for its button. */
function ModelItem({ thread }: { thread: ThreadInfo }) {
  const label = modelButtonLabel(thread)
  return label ? <>{label}</> : <>Model: {thread.model ?? 'none'}</>
}

/**
 * In the title bar: the model the thread runs with, as its provider's mark, a button that shows or hides the thread's
 * details (lit while they're shown); pointed at, a card of the model. When an agent kind reports capability gaps
 * (Limited, Tools offline, Signed out, Checking…), it becomes a quiet clickable label whose popover explains the real
 * reasons and remedies on click or keyboard activation.
 */
export function ModelButton({ machine, thread }: { machine?: MachineEntry; thread: ThreadInfo }) {
  const [on, setOn] = usePlacement(DETAILS, 'beside')
  const [open, setOpen] = useState(false)
  const dispatch = useDispatch()
  const keys = useShortcut(DETAILS)
  const card = modelCard(thread)
  const summary = summarizeAgentCapabilities(thread.agent?.capabilities)
  const label = modelButtonLabel(thread)

  const runAction = (action: AgentCapabilityAction) => {
    setOpen(false)
    if (action.kind === 'details') { setOn(); return }
    dispatchCapabilityAction(dispatch, action, machine, thread, 'threads')
  }

  if (label && summary.state !== 'healthy') {
    const actions = remedyActions(summary.gaps)
    return (
      <Popover open={open} onOpenChange={setOpen} side="bottom" align="end" className="threads-model-popover" trigger={
        <button type="button"
          className={`threads-model threads-model--labeled threads-model--${summary.state} ${open ? 'is-on' : ''}`}
          aria-label={`${label}: ${card.title}, show capability details`}
          data-capability-state={summary.state}>
          {thread.provider ? <ProviderMark provider={thread.provider} size={14} aria-hidden /> : <SparkleIcon size={14} aria-hidden />}
          <span className="threads-model__label">{label}</span>
        </button>
      }>
        <div className="threads-model-card__head">
          <div className="threads-model-card__name">{card.title}</div>
          {summary.badge && <span className={`threads-model-card__badge threads-model-card__badge--${summary.state}`}>{summary.badge}</span>}
        </div>
        {card.line && <div className="threads-model-card__line">{card.line}</div>}
        <ul className="threads-model-card__gaps">
          {summary.gaps.map((gap) => (
            <li key={gap.id} className="threads-model-card__gap">
              <div className="threads-model-card__reason">{gap.reason ?? gap.label}</div>
              {gap.remedy && <div className="threads-model-card__remedy">{gap.remedy}</div>}
            </li>
          ))}
        </ul>
        <div className="threads-model-card__actions">
          {actions.map((action) => (
            <button key={action.kind === 'action' ? action.action : action.kind} type="button"
              className={`superego-button ${action.kind === 'action' ? 'superego-button--primary' : ''}`}
              onClick={() => runAction(action)}>
              {action.label}
            </button>
          ))}
          <button type="button" className="superego-button superego-button--ghost" onClick={() => { setOpen(false); setOn() }}>
            Thread details{keys && <kbd>{keys}</kbd>}
          </button>
        </div>
        {card.rows.length > 0 && <dl>{card.rows.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}</dl>}
      </Popover>
    )
  }

  return (
    <HoverCard side="bottom" className="threads-model-card" card={
      <>
        <div className="threads-model-card__name">{card.title}</div>
        {card.line && <div className="threads-model-card__line">{card.line}</div>}
        {card.rows.length > 0 && <dl>{card.rows.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}</dl>}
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
type RelatedThread = { machine: string; id: string; info?: ThreadInfo; hint?: string }

/** Match markdown `thread:<id>` or `thread:<machine>/<id>` references in text. */
const THREAD_REF_RE = /\]\((thread:[^)\s]+)\)/g

/** Scan transcript entries for tool counts, touched files, and referenced thread links/calls. */
function scanEntries(
  entries: readonly { model?: readonly unknown[] }[] | undefined,
  here: string,
  machines: readonly MachineEntry[],
) {
  const tools = new Map<string, { count: number; failed: number }>()
  const files = new Set<string>()
  const failed = new Set<string>()
  const refs: { machine: string; id: string }[] = []
  let totalCalls = 0
  let failedCalls = 0

  for (const entry of entries ?? []) {
    const message = entry.model?.[0] as { role?: string; isError?: boolean; toolCallId?: string; details?: { id?: string }; content?: unknown } | undefined
    if (message?.role === 'toolResult') {
      if (message.isError && message.toolCallId) failed.add(message.toolCallId)
      if (typeof message.details?.id === 'string' && message.details.id) {
        refs.push({ machine: here, id: message.details.id })
      }
    }
  }

  for (const entry of entries ?? []) {
    const message = entry.model?.[0] as { role?: string; content?: unknown } | undefined
    if (!message) continue
    const scanText = (text: string) => {
      THREAD_REF_RE.lastIndex = 0
      for (let m = THREAD_REF_RE.exec(text); m; m = THREAD_REF_RE.exec(text)) {
        const to = linkedThread(m[1]!, here, machines)
        if (to) refs.push(to)
      }
    }
    if (typeof message.content === 'string') {
      scanText(message.content)
      continue
    }
    if (!Array.isArray(message.content)) continue
    for (const block of message.content as ({ type?: string; id?: string; text?: string } & Partial<ToolCall>)[]) {
      if (block.type === 'text' && typeof block.text === 'string') {
        scanText(block.text)
      } else if (message.role === 'assistant' && block.type === 'toolCall' && block.name) {
        const t = tools.get(block.name) ?? { count: 0, failed: 0 }
        t.count++
        totalCalls++
        if (block.id && failed.has(block.id)) { t.failed++; failedCalls++ }
        tools.set(block.name, t)
        const path = block.arguments?.path
        if (typeof path === 'string' && ['read', 'write', 'edit'].includes(block.name)) files.add(path)
        const argThread = block.arguments?.thread
        if (typeof argThread === 'string' && argThread) refs.push({ machine: here, id: argThread })
      }
    }
  }
  return { tools, totalCalls, failedCalls, files: [...files], refs }
}

/** Collect related threads (parent, children on this machine, and referenced threads from the transcript), deduplicated. */
function useRelatedThreads(
  machine: MachineEntry,
  thread: ThreadInfo,
  refs: readonly { machine: string; id: string }[],
): RelatedThread[] {
  const allThreads = useAllThreads()
  const machines = useMachines()

  return useMemo(() => {
    const byKey = new Map<string, RelatedThread>()
    const lookup = (m: string, id: string) => allThreads[m]?.find((t) => t.id === id)
    const machineLabel = (m: string) => machines.find((x) => x.id === m)?.label ?? m
    const add = (m: string, id: string) => {
      if (!id || (m === machine.id && id === thread.id)) return
      const key = `${m}/${id}`
      if (byKey.has(key)) return
      const info = lookup(m, id)
      const hint = m !== machine.id ? machineLabel(m) : id.slice(0, 7)
      byKey.set(key, { machine: m, id, ...(info ? { info } : {}), hint })
    }

    // 1. Child threads on this machine (e.g. lanes started by this thread).
    for (const t of allThreads[machine.id] ?? []) {
      if (t.parent === thread.id) add(machine.id, t.id)
    }
    // 2. Parent thread (here or on another machine).
    if (thread.parent) add(machine.id, thread.parent)
    if (thread.parentAt) {
      const parentMachine = machines.find((m) => m.machine?.id === thread.parentAt!.machine)
      if (parentMachine) add(parentMachine.id, thread.parentAt.thread)
    }
    // 3. Threads referenced in transcript links or thread tool calls (only include known threads or explicit links).
    for (const ref of refs) {
      const info = lookup(ref.machine, ref.id)
      // Tool results can carry unrelated `details.id` (e.g. schedule id `s_1`); keep only real threads.
      if (info) add(ref.machine, ref.id)
    }

    return [...byKey.values()]
  }, [allThreads, machines, machine.id, thread.id, thread.parent, thread.parentAt, refs])
}

/** Short date for the Metadata disclosure summary: "Dec 5". */
const shortDate = (at: number) => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

/** The details: a compact utility rail with summary, active surfaces, related threads, and collapsible disclosures. */
export function DetailsPane({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const registry = useRegistry()
  const dispatch = useDispatch()
  const app = useApp().name
  const machines = useMachines()
  const view = useThreadView(machine.id, machine.state === 'connected', thread.id)
  const { tools, totalCalls, failedCalls, files, refs } = useMemo(
    () => scanEntries(view?.entries, machine.id, machines),
    [view?.entries, machine.id, machines],
  )
  const related = useRelatedThreads(machine, thread, refs)
  const where = useMemo(() => ({ machine: machine.id, thread }), [machine.id, thread])
  const panes = useMemo(() => shownPanes(registry, where), [registry, where])

  const time = (at: number) => new Date(at).toLocaleString(undefined, { hour: '2-digit', minute: '2-digit', month: 'short', day: 'numeric' })
  const shortCwd = thread.cwd.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~')
  const modelTitle = thread.model ?? thread.agent?.title ?? 'No model yet'
  const showCost = thread.cost !== undefined && !thread.agent
  const contextPct = thread.context?.max ? Math.min(100, Math.max(0, Math.round((thread.context.tokens / thread.context.max) * 100))) : 0
  const toolsSummary = totalCalls > 0 ? `${totalCalls}${failedCalls ? ` · ${failedCalls} failed` : ''}` : undefined
  const capabilitySummary = summarizeAgentCapabilities(thread.agent?.capabilities)
  const capabilityActions = remedyActions(capabilitySummary.gaps)

  const runCapabilityAction = (action: AgentCapabilityAction) => {
    dispatchCapabilityAction(dispatch, action, machine, thread, 'details')
  }

  const openThread = (ref: RelatedThread, event: MouseEvent) => {
    event.preventDefault()
    const beside = (event.metaKey || event.ctrlKey)
      ? threadPaneParams(machines, machine.id, ref.machine, ref.id) : undefined
    const done = beside
      ? dispatch('pane.open', { thread: thread.id, kind: 'thread', params: beside }, { machine: machine.id, source: 'details' })
      : dispatch('thread.select', { machine: ref.machine, thread: ref.id }, { source: 'details' })
    void done.catch((error) => console.error(error))
  }

  const openFile = (path: string) => {
    const kind = fileKind(registry, where, path)
    if (!kind) return
    void dispatch('pane.open', { thread: thread.id, kind, params: { path } }, { machine: machine.id, source: 'details' })
      .catch((error) => console.error(error))
  }

  const focusPane = (paneId: string) => {
    void dispatch('pane.focus', { thread: thread.id, pane: paneId }, { machine: machine.id, source: 'details' })
      .catch((error) => console.error(error))
  }

  return (
    <div className="threads-details">
      {/* Top summary: model + cost pill, profile and whose it is, machine dot + folder, context bar */}
      <header className="threads-details__summary">
        <div className="threads-details__head">
          <span className="threads-details__mark" aria-hidden>
            {thread.provider ? <ProviderMark provider={thread.provider} size={14} /> : <SparkleIcon size={14} />}
          </span>
          <span className="threads-details__model superego-selectable" title={modelTitle}>{modelTitle}</span>
          {showCost && <span className="threads-details__cost">${thread.cost!.toFixed(2)}</span>}
        </div>
        {thread.profile && (
          <div className="threads-details__sub threads-details__profile" title={thread.profile.dir}>
            <IdentificationBadgeIcon size={14} aria-label="Profile" />
            <span className="threads-details__profile-name superego-selectable">{thread.profile.name}</span>
            <span className="threads-details__sep" aria-hidden>·</span>
            <span>{thread.profile.scope === 'project' ? 'Project' : shipsWithApp(thread.profile) ? app : 'User'}</span>
          </div>
        )}
        <div className="threads-details__sub">
          <span className="threads-details__machine">
            <span className="threads-details__dot" style={{ background: machineColour(machine.colour) ?? 'var(--superego-faint)' }} aria-hidden />
            <span>{machine.label}</span>
          </span>
          <span className="threads-details__sep" aria-hidden>·</span>
          <span className="threads-details__cwd superego-selectable" title={shortCwd}>{shortCwd}</span>
        </div>
        {thread.context && (
          <div className="threads-details__context" title={contextSaid(thread.context)}>
            <div className="threads-details__meter" role="progressbar" aria-valuenow={contextPct} aria-valuemin={0} aria-valuemax={100} aria-label="Context window">
              <div className="threads-details__meter-fill" style={{ width: `${contextPct}%` }} />
            </div>
            <span className="threads-details__context-text">{contextCompact(thread.context)}</span>
          </div>
        )}
      </header>

      {capabilitySummary.state !== 'healthy' && (
        <section className="threads-details__section threads-details__capabilities" data-capability-state={capabilitySummary.state}>
          <div className="threads-details__section-head">
            <h5>{thread.agent?.title ?? 'Agent'}</h5>
            {capabilitySummary.badge && (
              <span className={`threads-model-card__badge threads-model-card__badge--${capabilitySummary.state}`}>
                {capabilitySummary.badge}
              </span>
            )}
          </div>
          <ul className="threads-model-card__gaps">
            {capabilitySummary.gaps.map((gap) => (
              <li key={gap.id} className="threads-model-card__gap">
                <div className="threads-model-card__reason">{gap.reason ?? gap.label}</div>
                {gap.remedy && <div className="threads-model-card__remedy">{gap.remedy}</div>}
              </li>
            ))}
          </ul>
          {capabilityActions.length > 0 && (
            <div className="threads-model-card__actions">
              {capabilityActions.map((action) => (
                <button key={action.kind === 'action' ? action.action : action.kind} type="button"
                  className={`superego-button ${action.kind === 'action' ? 'superego-button--primary' : ''}`}
                  onClick={() => runCapabilityAction(action)}>
                  {action.label}
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Active surfaces: open panes + extension details.section slots */}
      <section className="threads-details__section threads-details__surfaces">
        <h5>In this thread</h5>
        {panes.length > 0 && (
          <div className="threads-details__rows">
            {panes.map((pane) => {
              const kind = paneKind(registry, pane.kind, where)
              const Icon = kind?.icon ?? SquareSplitHorizontalIcon
              const title = paneTitle(registry, pane, where)
              return (
                <button key={pane.id} type="button" className="threads-details__row" onClick={() => focusPane(pane.id)} title={`Focus ${title}`}>
                  <Icon size={14} className="threads-details__row-icon" aria-hidden />
                  <span className="threads-details__row-label">{title}</span>
                  <span className="threads-details__row-meta">open</span>
                </button>
              )
            })}
          </div>
        )}
        <div className="threads-details__slots">
          <Slot name="details.section" props={{ machine, thread }} />
        </div>
      </section>

      {/* Related & referenced threads */}
      {related.length > 0 && (
        <section className="threads-details__section">
          <div className="threads-details__section-head">
            <h5>Threads</h5>
            <span className="threads-details__count">{related.length}</span>
          </div>
          <div className="threads-details__rows">
            {related.map((ref) => {
              const title = ref.info?.title ?? `Thread ${ref.id}`
              return (
                <a key={`${ref.machine}/${ref.id}`} href={`thread:${ref.id}`} className="threads-details__row"
                  title={`${title} (⌘-click: open in pane)`} onClick={(e) => openThread(ref, e)}>
                  <span className="threads-details__row-icon">
                    {ref.info ? <StatusGlyph status={ref.info.status} quiet={ref.info.quiet} /> : <span className="threads-details__dot" />}
                  </span>
                  <span className="threads-details__row-label">{title}</span>
                  {ref.hint && <span className="threads-details__row-meta threads-details__row-meta--mono">{ref.hint}</span>}
                </a>
              )
            })}
          </div>
        </section>
      )}

      {/* Collapsible disclosures */}
      <div className="threads-details__disclosures">
        {files.length > 0 && (
          <details className="threads-details__disclosure" open={files.length <= 5}>
            <summary className="threads-details__disclosure-head">
              <CaretRightIcon size={10} weight="fill" className="threads-details__caret" aria-hidden />
              <span className="threads-details__disclosure-label">Files touched</span>
              <span className="threads-details__disclosure-meta">{files.length}</span>
            </summary>
            <div className="threads-details__files">
              {files.map((file) => {
                const canOpen = Boolean(fileKind(registry, where, file))
                return canOpen ? (
                  <button key={file} type="button" className="threads-details__file threads-details__file--link" onClick={() => openFile(file)} title={`Open ${file}`}>
                    <span className="superego-selectable">{file}</span>
                  </button>
                ) : (
                  <div key={file} className="threads-details__file superego-selectable">{file}</div>
                )
              })}
            </div>
          </details>
        )}

        {tools.size > 0 && (
          <details className="threads-details__disclosure">
            <summary className="threads-details__disclosure-head">
              <CaretRightIcon size={10} weight="fill" className="threads-details__caret" aria-hidden />
              <span className="threads-details__disclosure-label">Tools called</span>
              {toolsSummary && <span className="threads-details__disclosure-meta">{toolsSummary}</span>}
            </summary>
            <dl className="threads-details__dl superego-selectable">
              {[...tools].map(([name, t]) => (
                <Fragment key={name}>
                  <dt>{name}</dt>
                  <dd>{t.count}{t.failed ? ` · ${t.failed} failed` : ''}</dd>
                </Fragment>
              ))}
            </dl>
          </details>
        )}

        <details className="threads-details__disclosure">
          <summary className="threads-details__disclosure-head">
            <CaretRightIcon size={10} weight="fill" className="threads-details__caret" aria-hidden />
            <span className="threads-details__disclosure-label">Metadata</span>
            <span className="threads-details__disclosure-meta">{shortDate(thread.createdAt)}</span>
          </summary>
          <dl className="threads-details__dl superego-selectable">
            <dt>Started</dt><dd>{time(thread.createdAt)}</dd>
            <dt>Active</dt><dd>{ago(thread.activeAt)}</dd>
            {thread.thinking && <><dt>Thinking</dt><dd>{thread.thinking}</dd></>}
            {thread.modelFrom && <><dt>Chosen by</dt><dd>{MODEL_FROM[thread.modelFrom](thread)}</dd></>}
            {thread.provider && <><dt>Provider</dt><dd>{providerOf(thread.provider)}</dd></>}
            <dt>ID</dt><dd className="threads-details__mono">{thread.id}</dd>
          </dl>
        </details>
      </div>
    </div>
  )
}
