// What both halves of the Superego agent agree on: what it is, and the actions that open and clear its thread.
import type { AgentKindMenu, ExtensionAbout, ModelCatalog } from '@superegotools/protocol'

/** Open the Superego agent's thread (made the first time), with a message if given: its ThreadInfo. */
export const ASK = 'superego-agent.ask'
/** Start its conversation over: the same thread, empty again. */
export const CLEAR = 'superego-agent.clear'
/**
 * Open its thread in a window, on a machine: the one given (then remembered), else the one last chosen, else this
 * computer. ⌘0, and the Superego row at the sidebar's foot (the core's `SUPEREGO_AGENT_OPEN`).
 */
export const OPEN = 'superego-agent.open'
/** A live value: the machine's Model and the Superego agent's own (as JSON), so Home checks again as either changes. */
export const MODELS = 'superego-agent.models'

/**
 * What a message to the Superego agent from an outside agent (`superego mcp`) goes with, a block of its own: it's told
 * who's asking, the window shows it as a chip, and thread_start finds it in the message it's answering (see daemon.ts).
 */
export const OUTSIDE = '<outside-agent>This message is from an outside agent (an MCP client), not the user.</outside-agent>'
/** The blocks of a sent message that say it came from an outside agent. */
export const outsideBlocks = (blocks: readonly { type: string; text?: string }[]) =>
  blocks.flatMap((block, index) => block.type === 'text' && block.text === OUTSIDE ? [index] : [])

/**
 * Whether Home's built-in privileged agent can run natively on this machine, or only installed external agents exist
 * (or are set as the machine's default without an explicit native model on Home).
 */
export type HomeAvailability =
  | { kind: 'native' }
  | { kind: 'vendor-only'; reason: 'no-native-model' | 'vendor-default'; agents: AgentKindMenu[]; defaultAgent?: AgentKindMenu; defaultModel?: string }
  /** The model it was given (its thread's own, or the setting's) is gone from here, where the machine's Model is native. */
  | { kind: 'model-gone' }
  | { kind: 'none' }

const agentForModel = (agents: readonly AgentKindMenu[], model: string | undefined): AgentKindMenu | undefined =>
  model ? agents.find((a) => a.models.some((m) => m.value === model) || model.startsWith(`${a.kind}/`)) : undefined

/**
 * Determine whether Home can run its own privileged native agent without surprise billing.
 * Native Home runs when native models exist and it was given one of them (its thread's own, or the Superego agent
 * setting's), or given none and the machine default is not an external agent. Given one that's gone, it runs on no other.
 */
export function homeAvailability(catalog: ModelCatalog, threadChosenModel?: string): HomeAvailability {
  const agents = catalog.agents ?? []
  const defaultAgent = agentForModel(agents, catalog.default.model)
  const hasNative = catalog.models.length > 0
  const own = threadChosenModel ?? catalog.superegoAgent
  const ownIsNative = catalog.models.some((m) => m.value === own)
  if (hasNative && (own ? ownIsNative : !defaultAgent)) return { kind: 'native' }
  if (hasNative && !defaultAgent) return { kind: 'model-gone' }
  if (agents.length > 0) {
    return {
      kind: 'vendor-only',
      reason: hasNative ? 'vendor-default' : 'no-native-model',
      agents,
      ...(defaultAgent ? { defaultAgent } : {}),
      ...(catalog.default.model ? { defaultModel: catalog.default.model } : {}),
    }
  }
  return { kind: 'none' }
}

/** Pick the model value to start an ordinary thread on `agent`, preferring `defaultModel` when it belongs to `agent`. */
export function pickVendorModel(agent: AgentKindMenu, defaultModel?: string): string | undefined {
  if (defaultModel && (agent.models.some((m) => m.value === defaultModel) || defaultModel.startsWith(`${agent.kind}/`))) {
    return defaultModel
  }
  return agent.models[0]?.value
}

/**
 * Optional: switched off, a machine has no Superego agent (its thread stays, hidden and taking no messages, until it's
 * back). Its thread says so in its facts: `facts['superego-agent']` is true. It was Ego (`ego`) before 5.75: its
 * thread is taken over as it is, its switch and settings too (the daemon's `RENAMED`, renamed.ts).
 */
export const about = {
  name: 'superego-agent', version: '3.0.0', api: '^5.75', title: 'Superego agent', group: 'around', core: true,
  description: "Superego's own agent: ask it about the app and how it's set up. It lives at the foot of the sidebar.",
} satisfies ExtensionAbout
