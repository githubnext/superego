// Antigravity Agent: what it is, and what both halves agree on: the user's `agy` here (its check), what a thread's
// Antigravity waits on the user for (its approvals), how they're answered, and a profile's choices for it.
import type { ExtensionAbout, Json } from '@superegotools/protocol'

export const about = {
  name: 'antigravity-agent', version: '0.2.0', api: '^5.87', title: 'Antigravity', experimental: true,
  description: 'Runs your Antigravity CLI (agy) in threads. Works with your Google AI subscription.',
} satisfies ExtensionAbout

/** The MCP server name Antigravity sees for Superego's host tools. */
export const MCP_SERVER_NAME = 'superego'

/** What each thread's Antigravity waits on the user for, oldest first: a scoped value by thread (`Approval[]`). */
export const WAITING = 'antigravity-agent.waiting'
/** Answer an approval, by its id: `{ id, choice }`. */
export const ANSWER = 'antigravity-agent.answer'
/** Look at `agy` here again: whether it's installed, its version, whether it's signed in, its models (`AgyCheck`). */
export const CHECK = 'antigravity-agent.check'
/** `agy` here as last looked at (`AgyCheck | null`), a live value: for Settings and the model menus. */
export const AGY = 'antigravity-agent.agy'
/** Open a terminal on this machine running `agy acp --login` beside a thread: for the user to sign in themselves. */
export const TERMINAL = 'antigravity-agent.terminal'
/** Close a thread's Antigravity process so its Superego MCP tools reconnect on the next message. */
export const RECONNECT = 'antigravity-agent.reconnect'
/** The Settings section. */
export const SECTION = 'antigravity-agent'
/** Settings: the mode threads start in when their profile says none, and how many turns run at once. */
export const SETTINGS = { mode: 'antigravity-agent.mode', parallel: 'antigravity-agent.parallel' } as const
/** How many Antigravity turns run at once on a machine, unless Settings say otherwise. */
export const PARALLEL = 3
/** Make the user's "antigravity" profile, which picks Antigravity Agent, unless there's one: `{ name }`. */
export const MAKE_PROFILE = 'antigravity-agent.makeProfile'
/** The profile setup makes. */
export const PROFILE_NAME = 'antigravity'
/** A profile's choices for its Antigravity threads (`AntigravityAgentOptions`), its key in profiles. */
export const PROFILE_KEY = 'antigravityAgent'

/** Antigravity's ACP `mode` config option values, as `agy acp` offers them. */
export const ACP_SESSION_MODES = ['default', 'accept-edits', 'auto', 'plan'] as const
export type AcpSessionMode = (typeof ACP_SESSION_MODES)[number]
/** Modes a profile or Settings may pick; `bypass-permissions` keeps ACP in `default` and answers permission requests with `allow_once`. */
export const MODES = [...ACP_SESSION_MODES, 'bypass-permissions'] as const
export type Mode = (typeof MODES)[number]
/** The modes Settings offers as the machine's default, each as said there; `auto` unless the user picks another. */
export const DEFAULT_MODES = [
  { value: 'default', label: 'Ask', description: 'Asks before edits and commands, per its permission settings.' },
  { value: 'accept-edits', label: 'Accept edits', description: 'Edits files in the folder without asking; asks before commands.' },
  { value: 'auto', label: 'Auto', description: 'Makes edits and runs safe commands; asks before irreversible actions.' },
  { value: 'plan', label: 'Plan first', description: 'Plans carefully before doing anything.' },
  { value: 'bypass-permissions', label: 'Allow all', description: 'Runs tools, edits, and commands without asking.' },
] as const satisfies readonly { value: Mode; label: string; description: string }[]

/** Antigravity's thinking levels (its `thought_level` config option, and the suffixes `agy models` lists). */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type Effort = (typeof EFFORTS)[number]

/**
 * A model of Antigravity's, as the model menu offers it: its base id (`gemini-4-hydrogen`), its name, and the thinking
 * levels it takes. Unlike Claude Code's fixed aliases, they're the user's plan's: listed by `agy models` (one line per
 * model and level, grouped here) or a session's `model` config option.
 */
export type AgyModel = { value: string; label: string; thinking: Effort[] }

/** Offered while `agy` can't list its own (signed out): its models of late, each with the levels they take. */
export const FALLBACK_MODELS: AgyModel[] = ['neon', 'carbon', 'hydrogen'].map((name) => ({
  value: `gemini-4-${name}`, label: `Gemini 4 ${name[0]!.toUpperCase()}${name.slice(1)}`, thinking: ['low', 'medium', 'high', 'xhigh'],
}))

/**
 * `agy` here, installed: where (`path`), its version, whether it's signed in (whether `agy models` could list the plan's
 * models), and those models; `error`: why that couldn't be told.
 */
export type AgyInstalled = { installed: true; path: string; version?: string; loggedIn: boolean; models: AgyModel[]; error?: string }
/** `agy` here: not installed, or installed (`AgyInstalled`). */
export type AgyCheck = { installed: false } | AgyInstalled

/** A model as said: by its name where it's known (`models`), else its id. */
export function modelLabel(model: string, models: readonly AgyModel[] = FALLBACK_MODELS) {
  return models.find((m) => m.value === model)?.label ?? model
}

/** What Antigravity offers as answers to a permission request (ACP's `PermissionOption.kind`). */
export type OptionKind = 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'

/** `Approval.kind` for a session resume failure recovery prompt (Retry / Start fresh). */
export const SESSION_RECOVERY_KIND = 'session_recovery'

/** Structured MCP tool identity reported by Antigravity on an approval (never inferred from `title`). */
export type ApprovalMcp = {
  /** Reported MCP server name from structured input fields. */
  server?: string
  /** Reported MCP tool name from structured input fields. */
  tool?: string
  /** Canonical Superego short tool name when `server === 'superego'` and `tool` is an offered Superego tool. */
  superegoTool?: string
  /** Structured MCP tool arguments object when present. */
  args?: { [key: string]: Json }
}

/**
 * Something Antigravity asked the user before going on (ACP's `session/request_permission`): a tool call to allow. `id`
 * is the tool call's. Also used with `kind: SESSION_RECOVERY_KIND` when resuming a prior session fails.
 */
export type Approval = {
  id: string
  thread: string
  at: number
  /** Antigravity's name for the tool (`run_command`). */
  tool: string
  /** In a line: "cat notes.txt". */
  title: string
  /** What the call does, to look at before answering: its command, or its input. */
  preview?: string
  /** ACP's kind of tool (`execute`, `edit`, `read`…), when it says. */
  kind?: string
  /** "Always allow": what Antigravity offers to remember, by its own name for it, when it offers it. */
  always?: string
  /** Explicit MCP tool identity parsed by the daemon from structured input fields. */
  mcp?: ApprovalMcp
}

/** How the user answered: allow once, allow and let Antigravity remember (`always`), or deny. */
export type Choice = 'allow' | 'always' | 'deny'
export type Answer = { choice: Choice }

/** A profile's `antigravityAgent`: how its Antigravity threads run. */
export type AntigravityAgentOptions = {
  /** How Antigravity asks before using tools. Unset, Settings → Agents & Profiles → Antigravity's mode, `auto` unless changed there. */
  mode?: Mode
  /** Run `agy acp --sandbox`: its terminal restricted. */
  sandbox?: boolean
  /** The model its threads run on, unless a thread picked its own: a base id (`gemini-4-hydrogen`). */
  model?: string
  /** How hard it thinks, unless a thread picked its own. */
  effort?: Effort
}

/** What's wrong with a profile's `antigravityAgent`, if anything. */
export function optionsProblem(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return `${PROFILE_KEY} must be an object`
  const known = new Set(['mode', 'sandbox', 'model', 'effort'])
  for (const [key, given] of Object.entries(value)) {
    if (!known.has(key)) return `${PROFILE_KEY}.${key} isn't something it takes (${[...known].join(', ')})`
    if (key === 'mode' && !(MODES as readonly unknown[]).includes(given)) return `${PROFILE_KEY}.mode is one of ${MODES.join(', ')}`
    if (key === 'sandbox' && typeof given !== 'boolean') return `${PROFILE_KEY}.sandbox is true or false`
    if (key === 'model' && (typeof given !== 'string' || !given.trim())) return `${PROFILE_KEY}.model is a model's id (gemini-4-hydrogen, say)`
    if (key === 'effort' && !(EFFORTS as readonly unknown[]).includes(given)) return `${PROFILE_KEY}.effort is one of ${EFFORTS.join(', ')}`
  }
  return undefined
}

/**
 * What an Antigravity thread keeps (this extension's state with it), published by thread as a scoped value: its
 * session (as of its last turn: the turn itself reads its conversation's own, which a fork starts without), the model
 * it ran on, how full its context was, and its title as Antigravity named the session.
 */
export const KEPT = 'antigravity-agent.kept'
/**
 * A verified vendor usage/rate-limit rejection recorded when a turn is refused by the provider's quota or rate limit.
 * `resetsAt` is set only when the vendor reported a verified reset timestamp (ms since epoch), never guessed.
 */
export type QuotaRejection = {
  reason: string
  at: number
  type?: string
  resetsAt?: number
}

export type Kept = {
  sessionId?: string
  /** The model its last turn ran on (its base id), and its thinking level. */
  model?: string
  effort?: string
  /** How full its context was at its last turn's end, as Antigravity said: tokens, of how many fit. */
  context?: { tokens: number; max: number }
  /** What Antigravity titled the session. */
  title?: string
  /** The plan Antigravity said it runs on ("Antigravity Starter Quota"). */
  tier?: string
  /** Its last turn failed as `agy` isn't signed in, and it goes on once it is (kept across restarts). */
  signedOut?: true
  /** Its last turn was refused by a vendor usage/rate limit (kept across restarts until the next turn starts). */
  quota?: QuotaRejection
}

/** An Antigravity thread waiting for `agy` to be signed in on its machine: a scoped value by thread (`true`). */
export const SIGNED_OUT = 'antigravity-agent.signedOut'
/** What such a thread's status says. */
export const SIGN_IN = "Antigravity isn't signed in: run agy acp --login"

/**
 * Internal MCP bridge health for a thread: a scoped value by thread (`BridgeHealth | null`). Its state is that of
 * Superego's own tools; the thread's MCP servers it didn't connect to are named apart (`missed`). Tracks whether `agy`
 * actually verified `tools/list` on the current connection (not just that a bridge was configured), records failures,
 * and resets on reconnect.
 */
export const BRIDGE_HEALTH = 'antigravity-agent.bridgeHealth'
export type BridgeState = 'unconfigured' | 'connecting' | 'healthy' | 'unhealthy'
export type BridgeHealth = {
  state: BridgeState
  /** Number of Superego host tools offered to the thread on this turn. */
  offered: number
  /** Number of tools returned by a verified `tools/list` call on the current connection. */
  verified?: number
  /** The thread's MCP servers `agy` didn't connect to, by name, when there are any. */
  missed?: string[]
  /** Why the bridge is unhealthy (when `state === 'unhealthy'`). */
  error?: string
  /** Timestamp (ms) of the last transition. */
  at: number
}

/** How `agy` here is signed in, in a few words, or why that couldn't be told. */
export function signedIn(check: AgyInstalled): string {
  if (check.error) return `Couldn't tell whether it's signed in: ${check.error}`
  return check.loggedIn ? 'Signed in' : 'Not signed in'
}
