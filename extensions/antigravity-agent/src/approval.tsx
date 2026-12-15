// What a thread's Antigravity waits on the user for, as the thread's cards (`superego.cards`), each a permission that
// waits: drawn by the window in full at the end of the transcript, oldest first, with a concise actionable preview of
// what the call would run and a toggle to inspect the full raw input. Above the composer sits a line about the one it
// answers: Allow, Deny, and "Always allow …" when Antigravity offers to remember it. ⌃1–⌃3 pick them, ↑ from an empty
// composer highlights Allow (never Always, a deliberate pick). ACP's answer carries no words, so what's typed in the
// composer denies it and goes to the thread as its next message.
import { useEffect, useRef, useState } from 'react'
import { STATUS_WORDS, useDispatch, useValue, type Card, type CardAction, type MachineEntry } from '@superegotools/app/ui'
import { BLOCK_LIMITS, cardVersion, type Block, type ThreadInfo } from '@superegotools/protocol'
import { about, ANSWER, MCP_SERVER_NAME, SESSION_RECOVERY_KIND, WAITING, type Approval, type Choice } from './shared.ts'

const SUPEREGO_MCP_PREFIXES = [
  `mcp__${MCP_SERVER_NAME}__`,
  `mcp_${MCP_SERVER_NAME}_`,
  `${MCP_SERVER_NAME}__`,
  `${MCP_SERVER_NAME}:`,
  `${MCP_SERVER_NAME}/`,
  `${MCP_SERVER_NAME}.`,
]

const KNOWN_SUPEREGO_TOOLS = new Set([
  'process_start', 'process_stop', 'process_restart', 'process_list', 'process_wait', 'process_logs',
  'task_start', 'task_finish',
  'pane_open',
  'browser_snapshot', 'browser_click', 'browser_navigate', 'browser_type', 'browser_press', 'browser_screenshot',
  'browser_select', 'browser_hover', 'browser_scroll', 'browser_upload', 'browser_dialog', 'browser_wait',
  'browser_console', 'browser_network', 'browser_eval',
  'ask_user', 'ask_ui', 'show_ui', 'open_ui', 'update_ui', 'show_images',
  'thread_start', 'thread_read', 'thread_send', 'thread_list', 'thread_machines', 'thread_archive',
  'pr_view', 'pr_attach', 'pr_detach', 'pr_watch',
  'schedule', 'schedule_list', 'schedule_cancel',
])

function superegoToolName(name: string): string | undefined {
  if (KNOWN_SUPEREGO_TOOLS.has(name)) return name
  for (const prefix of SUPEREGO_MCP_PREFIXES) {
    if (name.startsWith(prefix)) {
      const bare = name.slice(prefix.length)
      if (bare) return bare
    }
  }
  const single = `${MCP_SERVER_NAME}_`
  if (name.startsWith(single)) {
    const bare = name.slice(single.length)
    if (KNOWN_SUPEREGO_TOOLS.has(bare)) return bare
  }
  return undefined
}

type Here = { machine: MachineEntry; thread: ThreadInfo }
type KvItem = { label: string; value: string | number | boolean }

const isRecovery = (approval: Approval) => approval.kind === SESSION_RECOVERY_KIND
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const clip = (text: string, max: number = BLOCK_LIMITS.markdown) => text.length > max ? `${text.slice(0, max - 1)}…` : text
const clipLine = (text: string, max = 80) => clip(text.replace(/\s+/g, ' ').trim(), max)
const str = (value: unknown) => typeof value === 'string' && value.trim() ? value : undefined

/** Parse `approval.preview` as a JSON object when it is one. */
function parsePreviewObject(preview: string | undefined): Record<string, unknown> | undefined {
  if (!preview) return undefined
  const trimmed = preview.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return undefined
  try {
    const parsed = JSON.parse(trimmed)
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/** Format any JSON value concisely for a single `kv` row. */
function formatValue(value: unknown): string | number | boolean {
  if (typeof value === 'string') return clip(value, 240)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (value === null || value === undefined) return 'null'
  try {
    return clip(JSON.stringify(value), 240)
  } catch {
    return String(value)
  }
}

/** Convert a key like `task_id` or `filePath` into a readable label. */
function labelKey(key: string): string {
  const known: Record<string, string> = {
    id: 'ID',
    url: 'URL',
    cwd: 'Folder',
    env: 'Env',
    ref: 'Target',
    pane: 'Pane',
    kind: 'Kind',
    name: 'Name',
    path: 'Path',
    ready: 'Ready',
    wait: 'Wait',
    notify: 'Notify',
    for: 'Wait for',
    timeout: 'Timeout',
    title: 'Title',
    status: 'Status',
    outcome: 'Outcome',
    task_id: 'Task',
    selector: 'Selector',
    text: 'Text',
    key: 'Key',
    command: 'Command',
    query: 'Query',
  }
  if (known[key]) return known[key]!
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim()
  return spaced ? spaced[0]!.toUpperCase() + spaced.slice(1) : key
}

/** Append any keys of `args` not in `handled` so nothing in the actual input is silently hidden. */
function appendRemaining(items: KvItem[], args: Record<string, unknown>, handled: ReadonlySet<string>) {
  for (const [key, value] of Object.entries(args)) {
    if (handled.has(key) || value === undefined) continue
    items.push({ label: labelKey(key), value: formatValue(value) })
  }
}

type Described = {
  title: string
  face: Block[]
  /** True when the card summarizes structured input and can expand to show the exact raw payload. */
  hasDetails: boolean
}

/** Build a clear, concise, actionable summary for a Superego MCP tool call's actual inputs. */
function describeSuperegoTool(toolName: string, args: Record<string, unknown>, server: string | undefined): Described {
  const mcpLabel = server ? `${server} / ${toolName}` : toolName
  const items: KvItem[] = [{ label: 'MCP', value: mcpLabel }]
  const blocks: Block[] = []
  const handled = new Set<string>()
  const take = <T,>(key: string): T | undefined => { handled.add(key); return args[key] as T | undefined }

  let title = toolName
  switch (toolName) {
    case 'process_start': {
      const command = str(take('command'))
      const name = str(take('name'))
      const kind = str(take('kind'))
      const cwd = str(take('cwd'))
      const ready = str(take('ready'))
      const wait = take<number>('wait')
      const notify = str(take('notify'))
      const env = take<Record<string, unknown>>('env')
      title = name ? `Start ${kind === 'task' ? 'task' : 'process'} ${name}` : `Start ${kind === 'task' ? 'task' : 'process'}`
      if (command) blocks.push({ type: 'code', code: clip(command), language: 'bash' })
      if (kind) items.push({ label: 'Kind', value: kind })
      if (cwd) items.push({ label: 'Folder', value: cwd })
      if (ready) items.push({ label: 'Ready', value: ready })
      if (typeof wait === 'number') items.push({ label: 'Wait', value: `${wait}s` })
      if (notify) items.push({ label: 'Notify', value: notify })
      if (isRecord(env) && Object.keys(env).length) items.push({ label: 'Env', value: Object.keys(env).join(', ') })
      break
    }
    case 'process_stop': {
      const id = str(take('id'))
      title = id ? `Stop process ${id}` : 'Stop process'
      if (id) items.push({ label: 'Process', value: id })
      break
    }
    case 'process_restart': {
      const id = str(take('id'))
      title = id ? `Restart process ${id}` : 'Restart process'
      if (id) items.push({ label: 'Process', value: id })
      break
    }
    case 'process_list': {
      title = 'List processes'
      break
    }
    case 'process_wait': {
      const id = str(take('id'))
      const waitFor = str(take('for'))
      const timeout = take<number>('timeout')
      title = id ? `Wait for process ${id}` : 'Wait for process'
      if (id) items.push({ label: 'Process', value: id })
      if (waitFor) items.push({ label: 'Wait for', value: waitFor })
      if (typeof timeout === 'number') items.push({ label: 'Timeout', value: `${timeout}s` })
      break
    }
    case 'process_logs': {
      const id = str(take('id'))
      title = id ? `Read logs for ${id}` : 'Read process logs'
      if (id) items.push({ label: 'Process', value: id })
      break
    }
    case 'task_start': {
      const taskTitle = str(take('title'))
      title = taskTitle ? `Start task: ${clipLine(taskTitle)}` : 'Start task'
      if (taskTitle && taskTitle.length > 80) items.push({ label: 'Title', value: clip(taskTitle, 240) })
      break
    }
    case 'task_finish': {
      const status = str(take('status'))
      const outcome = str(take('outcome'))
      const taskId = str(take('task_id'))
      title = status ? `Finish task (${status})` : 'Finish task'
      if (outcome) items.push({ label: 'Outcome', value: clip(outcome, 240) })
      if (taskId) items.push({ label: 'Task', value: taskId })
      break
    }
    case 'pane_open': {
      const kind = str(take('kind'))
      const paneTitle = str(take('title'))
      const params = take<Record<string, unknown>>('params')
      title = kind ? `Open ${kind} pane` : 'Open pane'
      if (paneTitle) items.push({ label: 'Title', value: paneTitle })
      if (isRecord(params)) {
        for (const [k, v] of Object.entries(params)) {
          if (v !== undefined) items.push({ label: labelKey(k), value: formatValue(v) })
        }
      } else if (params !== undefined) {
        items.push({ label: 'Params', value: formatValue(params) })
      }
      break
    }
    case 'browser_snapshot': {
      const pane = str(take('pane'))
      const selector = str(take('selector'))
      title = 'Inspect browser page'
      if (pane) items.push({ label: 'Pane', value: pane })
      if (selector) items.push({ label: 'Selector', value: selector })
      break
    }
    case 'browser_click': {
      const pane = str(take('pane'))
      const ref = str(take('ref'))
      const selector = str(take('selector'))
      const text = str(take('text'))
      title = 'Click in browser'
      if (pane) items.push({ label: 'Pane', value: pane })
      if (ref) items.push({ label: 'Target', value: ref })
      if (selector) items.push({ label: 'Selector', value: selector })
      if (text) items.push({ label: 'Text', value: text })
      break
    }
    case 'browser_navigate': {
      const url = str(take('url'))
      const pane = str(take('pane'))
      title = 'Navigate browser'
      if (url) items.push({ label: 'URL', value: url })
      if (pane) items.push({ label: 'Pane', value: pane })
      break
    }
    case 'browser_type': {
      const pane = str(take('pane'))
      const ref = str(take('ref'))
      const selector = str(take('selector'))
      const text = str(take('text'))
      title = 'Type in browser'
      if (pane) items.push({ label: 'Pane', value: pane })
      if (ref) items.push({ label: 'Target', value: ref })
      if (selector) items.push({ label: 'Selector', value: selector })
      if (text) items.push({ label: 'Text', value: clip(text, 200) })
      break
    }
    case 'browser_eval': {
      const pane = str(take('pane'))
      const code = str(take('expression')) ?? str(take('code')) ?? str(take('script'))
      title = 'Run script in browser'
      if (code) blocks.push({ type: 'code', code: clip(code), language: 'js' })
      if (pane) items.push({ label: 'Pane', value: pane })
      break
    }
    default: {
      title = toolName
      break
    }
  }

  appendRemaining(items, args, handled)
  if (items.length) blocks.push({ type: 'kv', items })
  return { title, face: blocks, hasDetails: true }
}

/** Describe an approval into its concise card title, actionable face blocks, and whether raw details exist. */
export function describeApproval(approval: Approval): Described {
  if (isRecovery(approval)) {
    const preview = approval.preview
    const face: Block[] = preview && preview !== approval.title ? [{ type: 'markdown', text: clip(preview) }] : []
    return { title: approval.title, face, hasDetails: false }
  }

  const parsed = parsePreviewObject(approval.preview)
  if (parsed) {
    // Structured MCP envelope produced by `approvalOf` (`{ server?, tool?, arguments? }`).
    const isMcpEnvelope = Object.prototype.hasOwnProperty.call(parsed, 'server') || Object.prototype.hasOwnProperty.call(parsed, 'tool')
    if (isMcpEnvelope) {
      const server = str(parsed.server)
      const toolName = str(parsed.tool) ?? approval.tool
      const args = isRecord(parsed.arguments) ? parsed.arguments : {}
      const canonical = server === MCP_SERVER_NAME ? superegoToolName(toolName) : undefined
      if (canonical) return describeSuperegoTool(canonical, args, server)
      // Non-Superego or unverified MCP server: keep server identity prominent and never disguise it as Superego.
      const items: KvItem[] = [
        ...(server ? [{ label: 'Server', value: server }] : []),
        { label: 'Tool', value: toolName },
      ]
      appendRemaining(items, args, new Set())
      const title = server ? `${server}: ${toolName}` : (approval.title || toolName)
      return { title, face: [{ type: 'kv', items }], hasDetails: true }
    }

    // Direct Superego tool call with JSON arguments (e.g. `mcp_superego_process_start` without call_mcp_tool wrapper).
    const canonical = superegoToolName(approval.tool)
    if (canonical) {
      const server = approval.tool !== canonical ? MCP_SERVER_NAME : undefined
      return describeSuperegoTool(canonical, parsed, server)
    }

    // Generic non-MCP tool with structured JSON object input.
    const entries = Object.entries(parsed).filter(([, v]) => v !== undefined)
    if (entries.length > 0 && entries.length <= 8) {
      const items: KvItem[] = entries.map(([k, v]) => ({ label: labelKey(k), value: formatValue(v) }))
      return { title: approval.title, face: [{ type: 'kv', items }], hasDetails: true }
    }
  }

  const { preview } = approval
  if (!preview || preview === approval.title) return { title: approval.title, face: [], hasDetails: false }
  return {
    title: approval.title,
    face: [{ type: 'code', code: clip(preview), ...(approval.kind === 'execute' ? { language: 'bash' } : {}) }],
    hasDetails: false,
  }
}

/** The answers an approval offers, in order (⌃1, ⌃2, ⌃3), as Claude Agent's are; "Always allow …" only on purpose. */
export function choicesOf(approval: Approval): { label: string; choice: Choice; deliberate?: boolean }[] {
  if (isRecovery(approval)) return [{ label: 'Retry', choice: 'allow' }, { label: 'Start fresh', choice: 'deny', deliberate: true }]
  return [{ label: 'Allow', choice: 'allow' }, { label: 'Deny', choice: 'deny' }, ...approval.always ? [{ label: approval.always, choice: 'always' as const, deliberate: true }] : []]
}

/** The concise title a card shows for an approval. */
export function titleOf(approval: Approval): string {
  return describeApproval(approval).title
}

/** What a card shows of an approval: a concise actionable preview, plus the full raw input when expanded. */
export function faceOf(approval: Approval, { expanded = false }: { expanded?: boolean } = {}): Block[] {
  const { face, hasDetails } = describeApproval(approval)
  if (expanded && hasDetails && approval.preview) {
    return [...face, { type: 'code', language: 'json', title: 'Raw input', code: clip(approval.preview) }]
  }
  return face
}

/** The thread's Antigravity's approvals waiting, as cards: none where the daemon half isn't set up. */
export function useApprovals({ machine, thread }: Here): Card[] {
  const waiting = useValue<Approval[]>(machine, WAITING, { scope: thread.id }) ?? []
  const dispatch = useDispatch()
  const on = { machine: machine.id, source: about.name }
  const answer = (approval: Approval, choice: Choice) => dispatch(ANSWER, { id: approval.id, choice }, on)
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set())
  // Remember follow-ups already sent for a waiting approval so retrying a failed deny never duplicates the message.
  const sentFollowUp = useRef(new Map<string, { text: string; requestId: string; sent: boolean }>())
  useEffect(() => {
    const live = new Set(waiting.map((a) => a.id))
    for (const id of sentFollowUp.current.keys()) {
      if (!live.has(id)) sentFollowUp.current.delete(id)
    }
    setExpandedIds((prev) => {
      let changed = false
      for (const id of prev) if (!live.has(id)) changed = true
      if (!changed) return prev
      const next = new Set<string>()
      for (const id of prev) if (live.has(id)) next.add(id)
      return next
    })
  }, [waiting])

  const toggleDetails = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return waiting.map((approval): Card => {
    const recovery = isRecovery(approval)
    const choices = choicesOf(approval)
    const described = describeApproval(approval)
    const expanded = expandedIds.has(approval.id)
    const face = faceOf(approval, { expanded })
    const actions: CardAction[] = described.hasDetails && approval.preview
      ? [{ id: 'details', label: expanded ? 'Hide details' : 'Show details', run: async () => toggleDetails(approval.id) }]
      : []
    return {
      key: approval.id, version: cardVersion([described.title, described.face, approval.always]), at: approval.at,
      kind: recovery ? 'Session' : STATUS_WORDS.permission, tone: recovery ? 'problem' : 'permission', waits: true, title: described.title, face,
      ...(actions.length ? { actions } : {}),
      // ↑ from an empty composer lands on Allow / Retry: once, never for good or Start fresh.
      options: choices.map(({ label, deliberate }) => ({ label, ...(deliberate ? { deliberate } : {}) })), safe: 0,
      pick: (index) => answer(approval, choices[index]!.choice),
      ...(recovery ? {} : {
        reply: {
          placeholder: 'Or tell Antigravity what to do instead…',
          async send(typed) {
            let state = sentFollowUp.current.get(approval.id)
            if (!state?.sent) {
              const requestId = state && state.text === typed ? state.requestId : crypto.randomUUID()
              state = { text: typed, requestId, sent: false }
              sentFollowUp.current.set(approval.id, state)
              await dispatch('thread.send', { thread: thread.id, text: typed, requestId, whenBusy: 'followUp' }, on)
              state.sent = true
            }
            try {
              await answer(approval, 'deny')
              sentFollowUp.current.delete(approval.id)
            } catch (error) {
              const detail = error instanceof Error ? error.message : String(error)
              throw new Error(`Follow-up sent, but couldn't deny the approval: ${detail}`)
            }
          },
        },
      }),
    }
  })
}
