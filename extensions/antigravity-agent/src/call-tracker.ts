// Tracks tool calls during an Antigravity turn and pairs Superego MCP host-tool executions with ACP `tool_call` rows,
// regardless of arrival order (ACP before MCP, MCP before ACP, or MCP finishing before ACP's `tool_call` arrives).
// Any completed MCP run that ACP never reports a `tool_call` for is drained at turn end as a synthetic row.
import type { JsonValue } from '@earendil-works/chord/json'
import type { TranscriptCall } from '@superegotools/daemon/agent-runner'
import type { ToolCallInfo } from './acp.ts'
import { toolCall } from './messages.ts'
import type { ToolRun } from './tools.ts'

export type AcpMcpState =
  | { state: 'unpaired' }
  | { state: 'running'; details?: JsonValue }
  | { state: 'completed'; run: ToolRun; details?: JsonValue }

export type AcpCall = {
  readonly id: string
  info: ToolCallInfo
  call: TranscriptCall
  status: 'open' | 'ended'
  mcp: AcpMcpState
}

type UnpairedMcpEntry =
  | {
      state: 'running'
      readonly callId: string
      readonly name: string
      readonly args: Record<string, unknown>
      details?: JsonValue
    }
  | {
      state: 'completed'
      readonly callId: string
      readonly name: string
      readonly args: Record<string, unknown>
      readonly run: ToolRun
      details?: JsonValue
    }

type McpRunLink =
  | { state: 'unpaired'; entry: UnpairedMcpEntry }
  | { state: 'paired'; acpId: string }
  | { state: 'discarded' }

type McpRunBox = { current: McpRunLink }

export type McpRunHandle = {
  /** The ACP `toolCallId` if already paired, otherwise the MCP call's own id. */
  effectiveCallId(): string
  /** Record live renderer details from a running Superego host tool. */
  reportDetails(value: JsonValue): void
  /** Record the completed `ToolRun`. Keeps an unpaired run claimable by a late ACP `tool_call`. */
  finish(run: ToolRun): void
  /** Drop an unpaired run that failed or aborted before producing a `ToolRun`. */
  discard(): void
}

export type UnpairedCompletedRun = {
  callId: string
  name: string
  args: Record<string, unknown>
  run: ToolRun
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
    )
  }
  return value
}

function sameArgs(a: unknown, b: unknown): boolean {
  try { return JSON.stringify(canonical(a ?? {})) === JSON.stringify(canonical(b ?? {})) } catch { return false }
}

/** What an update says of a call, over what was known: only what it says. */
function mergeInfo(into: ToolCallInfo, update: ToolCallInfo) {
  for (const [key, value] of Object.entries(update)) {
    if (value !== undefined && key !== 'sessionUpdate') (into as Record<string, unknown>)[key] = value
  }
}

export class McpCallTracker {
  #calls = new Map<string, AcpCall>()
  #unpaired: McpRunBox[] = []
  #onDetails: (acpId: string, details: JsonValue) => void
  #externalServers: ReadonlySet<string>

  constructor(
    onDetails: (acpId: string, details: JsonValue) => void = () => {},
    externalServers: ReadonlySet<string> = new Set(),
  ) {
    this.#onDetails = onDetails
    this.#externalServers = externalServers
  }

  /** Record an ACP `tool_call`, `tool_call_update`, or permission preview; pairs with any matching unpaired MCP run. */
  seeAcp(info: ToolCallInfo): { isNew: boolean; call: AcpCall } {
    const known = this.#calls.get(info.toolCallId)
    if (known) {
      mergeInfo(known.info, info)
      known.call = toolCall(known.info, this.#externalServers)
      if (known.mcp.state === 'unpaired') {
        const claimedDetails = this.#claimUnpaired(known)
        if (claimedDetails !== undefined) this.#onDetails(known.id, claimedDetails)
      }
      return { isNew: false, call: known }
    }
    const made: AcpCall = {
      id: info.toolCallId,
      info: { ...info },
      call: toolCall(info, this.#externalServers),
      status: 'open',
      mcp: { state: 'unpaired' },
    }
    this.#calls.set(made.id, made)
    this.#claimUnpaired(made)
    return { isNew: true, call: made }
  }

  /** Begin tracking an MCP host-tool invocation, pairing immediately with an open ACP call when one already exists. */
  startMcp(name: string, args: Record<string, unknown>, hintedId: string): McpRunHandle {
    const matched = this.#findOpenAcpCall(name, args, hintedId)
    const box: McpRunBox = matched
      ? (() => {
          matched.mcp = { state: 'running' }
          return { current: { state: 'paired', acpId: matched.id } }
        })()
      : (() => {
          const created: McpRunBox = {
            current: { state: 'unpaired', entry: { state: 'running', callId: hintedId, name, args } },
          }
          this.#unpaired.push(created)
          return created
        })()

    return {
      effectiveCallId: () => (box.current.state === 'paired' ? box.current.acpId : hintedId),
      reportDetails: (value) => {
        if (box.current.state === 'paired') {
          const acp = this.#calls.get(box.current.acpId)
          if (acp && acp.mcp.state !== 'unpaired') acp.mcp.details = value
          this.#onDetails(box.current.acpId, value)
        } else if (box.current.state === 'unpaired') {
          box.current.entry.details = value
        }
      },
      finish: (run) => {
        if (box.current.state === 'paired') {
          const acp = this.#calls.get(box.current.acpId)
          if (acp) {
            const prevDetails = acp.mcp.state !== 'unpaired' ? acp.mcp.details : undefined
            acp.mcp = {
              state: 'completed',
              run,
              ...(run.details !== undefined ? { details: run.details } : prevDetails !== undefined ? { details: prevDetails } : {}),
            }
          }
        } else if (box.current.state === 'unpaired') {
          const prev = box.current.entry
          box.current.entry = {
            state: 'completed',
            callId: prev.callId,
            name: prev.name,
            args: prev.args,
            run,
            ...(run.details !== undefined ? { details: run.details } : prev.details !== undefined ? { details: prev.details } : {}),
          }
        }
      },
      discard: () => {
        if (box.current.state !== 'unpaired') return
        const idx = this.#unpaired.indexOf(box)
        if (idx >= 0) this.#unpaired.splice(idx, 1)
        box.current = { state: 'discarded' }
      },
    }
  }

  /** Mark an ACP call ended (idempotent) and return its final call info and any paired MCP run/details. */
  endAcp(id: string): { call: AcpCall; run?: ToolRun; details?: JsonValue } | undefined {
    const made = this.#calls.get(id)
    if (!made || made.status === 'ended') return undefined
    made.status = 'ended'
    const run = made.mcp.state === 'completed' ? made.mcp.run : undefined
    const details = made.mcp.state !== 'unpaired' ? made.mcp.details : undefined
    return { call: made, ...(run ? { run } : {}), ...(details !== undefined ? { details } : {}) }
  }

  /** Latest live/final renderer details for an ACP call, if any. */
  detailsOf(id: string): JsonValue | undefined {
    const made = this.#calls.get(id)
    return made && made.mcp.state !== 'unpaired' ? made.mcp.details : undefined
  }

  /** Latest merged `ToolCallInfo` for an ACP call, if seen. */
  infoOf(id: string): ToolCallInfo | undefined {
    return this.#calls.get(id)?.info
  }

  /** All ACP call ids that have not yet ended. */
  openAcpIds(): string[] {
    const ids: string[] = []
    for (const [id, made] of this.#calls) if (made.status === 'open') ids.push(id)
    return ids
  }

  /**
   * Whether `info` would claim a completed unpaired MCP run (used to avoid flushing before a queued `tool_call` claims
   * it). Running runs aren't flushed, so a call that would claim one mustn't hold back the completed ones.
   */
  couldClaim(info: ToolCallInfo): boolean {
    if (!this.#unpaired.length) return false
    const parsed = toolCall(info, this.#externalServers)
    return this.#unpaired.some((box) => {
      if (box.current.state !== 'unpaired' || box.current.entry.state !== 'completed') return false
      const entry = box.current.entry
      return entry.callId === info.toolCallId || entry.name === parsed.name
    })
  }

  /** Drain completed MCP runs that ACP never emitted a `tool_call` for (for synthetic transcript rows). */
  takeUnpairedCompleted(): UnpairedCompletedRun[] {
    const completed: UnpairedCompletedRun[] = []
    const remaining: McpRunBox[] = []
    for (const box of this.#unpaired) {
      if (box.current.state === 'unpaired' && box.current.entry.state === 'completed') {
        completed.push({
          callId: box.current.entry.callId,
          name: box.current.entry.name,
          args: box.current.entry.args,
          run: box.current.entry.run,
        })
        box.current = { state: 'discarded' }
      } else {
        remaining.push(box)
      }
    }
    this.#unpaired = remaining
    return completed
  }

  #findOpenAcpCall(name: string, args: Record<string, unknown>, hintedId: string): AcpCall | undefined {
    const hinted = this.#calls.get(hintedId)
    if (hinted && hinted.status === 'open' && hinted.mcp.state === 'unpaired') return hinted
    let fallback: AcpCall | undefined
    for (const entry of this.#calls.values()) {
      if (entry.status !== 'open' || entry.mcp.state !== 'unpaired' || entry.call.name !== name) continue
      if (sameArgs(entry.call.arguments, args)) return entry
      fallback ??= entry
    }
    return fallback
  }

  #claimUnpaired(acp: AcpCall): JsonValue | undefined {
    const idx = this.#findUnpairedIndex(acp)
    if (idx < 0) return undefined
    const [box] = this.#unpaired.splice(idx, 1)
    if (!box || box.current.state !== 'unpaired') return undefined
    const entry = box.current.entry
    box.current = { state: 'paired', acpId: acp.id }
    acp.mcp = entry.state === 'completed'
      ? { state: 'completed', run: entry.run, ...(entry.details !== undefined ? { details: entry.details } : {}) }
      : { state: 'running', ...(entry.details !== undefined ? { details: entry.details } : {}) }
    return entry.details
  }

  #findUnpairedIndex(acp: AcpCall): number {
    const entryOf = (box: McpRunBox) => (box.current.state === 'unpaired' ? box.current.entry : undefined)
    const byId = this.#unpaired.findIndex((b) => entryOf(b)?.callId === acp.id)
    if (byId >= 0) return byId
    const byExact = this.#unpaired.findIndex((b) => {
      const e = entryOf(b)
      return e !== undefined && e.name === acp.call.name && sameArgs(e.args, acp.call.arguments)
    })
    if (byExact >= 0) return byExact
    return this.#unpaired.findIndex((b) => entryOf(b)?.name === acp.call.name)
  }
}
