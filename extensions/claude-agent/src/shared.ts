// Claude Agent: what it is, and what both halves agree on: what a thread's Claude Code waits on the user for (its
// approvals), how they're answered, and a profile's choices for it.
import type { ExtensionAbout, Json } from '@superegotools/protocol'

export const about = {
  name: 'claude-agent', version: '0.8.0', api: '^5.87', title: 'Claude Agent', experimental: true,
  description: 'Runs your installed Claude Code in threads using its own sign-in.',
} satisfies ExtensionAbout

/** What each thread's Claude Code waits on the user for, oldest first: a scoped value by thread (`Approval[]`). */
export const WAITING = 'claude-agent.waiting'
/** Answer an approval, by its id: `{ id, choice, message? }`. */
export const ANSWER = 'claude-agent.answer'
/** Look at Claude Code here again: whether it's installed, its version, and whether it's signed in (`ClaudeCheck`). */
export const CHECK = 'claude-agent.check'
/** Claude Code here as last looked at (`ClaudeCheck`), a live value: for Settings. */
export const CLAUDE = 'claude-agent.claude'
/** Open a terminal on this machine running `claude`, beside a thread: for the user to sign in themselves (`/login`). */
export const TERMINAL = 'claude-agent.terminal'
/** Reset a thread's idle Claude Code process so Superego's MCP tools reconnect on the next message. */
export const RECONNECT = 'claude-agent.reconnect'
/** The tool rules always allowed here, by folder (`FolderRules[]`): the user's to see, so a consent action. */
export const ALWAYS = 'claude-agent.alwaysAllowed'
/** Revoke one of them: `{ folder, rule }`, as `ALWAYS` says them. */
export const REVOKE = 'claude-agent.revokeAlwaysAllowed'
/** A number that changes with them, a live value: when to ask for `ALWAYS` again. Any client may read it, so not the rules. */
export const ALWAYS_REVISION = 'claude-agent.alwaysAllowedRevision'
/** A folder, and the tool rules the user always allows Claude Code there. */
export type FolderRules = { folder: string; rules: string[] }
/** The Settings section. */
export const SECTION = 'claude-agent'
/** Settings: the permission mode threads start in when their profile says none, and how many turns run at once. */
export const SETTINGS = { permissionMode: 'claude-agent.permissionMode', parallel: 'claude-agent.parallel' } as const
/** How many Claude Agent turns run at once on a machine, unless Settings say otherwise. */
export const PARALLEL = 3
/** Make the user's "claude" profile, which picks Claude Agent, unless there's one: `{ name }`. */
export const MAKE_PROFILE = 'claude-agent.makeProfile'
/** The profile setup makes. */
export const PROFILE_NAME = 'claude'
/**
 * Claude Code here, installed: where (`path`), its version, whether it's signed in, how (its auth method: "claude.ai",
 * say), where an API key came from (`source`: `apiKeySource` when not `none`, never the key itself), and on which plan
 * (`plan`: "max", say), as `claude auth status` reports them; `error`: why that couldn't be told.
 */
export type ClaudeInstalled = { installed: true; path: string; version?: string; loggedIn: boolean; how?: string; source?: string; plan?: string; error?: string }
/** Claude Code here: not installed, or installed (`ClaudeInstalled`). */
export type ClaudeCheck = { installed: false } | ClaudeInstalled

/** Claude Code's own model aliases, as the model menu offers them, and the effort levels each takes. */
export const MODELS = [
  { value: 'opus', label: 'Opus', thinking: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { value: 'sonnet', label: 'Sonnet', thinking: ['low', 'medium', 'high', 'max'] },
  { value: 'haiku', label: 'Haiku', thinking: [] },
] as const
/** A model as said: one of Claude Code's aliases by its name ("Claude Opus"), another by its id. */
export function modelLabel(model: string) {
  const alias = MODELS.find((m) => m.value === model)
  return alias ? `Claude ${alias.label}` : model
}
/** Effort levels Claude Code takes (`effort`). */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type Effort = (typeof EFFORTS)[number]

/** A profile's choices for its Claude Agent threads (`ClaudeAgentOptions`), its key in profiles. */
export const PROFILE_KEY = 'claudeAgent'
/** The MCP server Superego's tools are on, in Claude Code: its tools are `mcp__superego__<name>`. */
export const SERVER = 'superego'
/** Claude Code's tool that runs a subagent: its calls show the subagent's steps under them. */
export const AGENT_TOOL = 'Agent'

/** `Approval.kind` for a session resume failure recovery prompt (Retry / Start fresh). */
export const SESSION_RECOVERY_KIND = 'session_recovery'

/**
 * Something Claude Code asked the user before going on (`canUseTool`): a tool call to allow, or a plan to approve.
 * `id` is the tool call's. Also used with `kind: SESSION_RECOVERY_KIND` when resuming a prior session fails.
 */
export type Approval = {
  id: string
  thread: string
  at: number
  /** Claude Code's name for the tool. */
  tool: string
  /** In a line: "Bash: npm test". */
  title: string
  /** What the call does, to look at before answering: a command, a file and what goes in it, its input. */
  preview?: string
  /** Optional kind (`SESSION_RECOVERY_KIND` for session resume recovery prompts). */
  kind?: string
  /** Why Claude Code asks, when it says. */
  reason?: string
  /** "Always allow Bash(npm test:*)": what Claude Code offers to remember, when it offers it. */
  always?: string
  /** A plan to approve (ExitPlanMode), Markdown: approving it is allowing the call. */
  plan?: string
}

/** How the user answered: allow once, allow and remember (`always`), or deny; `message` says why, or what instead. */
export type Choice = 'allow' | 'always' | 'deny'
export type Answer = { choice: Choice; message?: string }

/** Permission modes a profile, or Settings, may pick; `bypassPermissions` only when one says so. */
export const PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'] as const
export type PermissionMode = (typeof PERMISSION_MODES)[number]
/** The modes Settings offers as the machine's default, each as said there; `auto` unless the user picks another. */
export const DEFAULT_MODES = [
  { value: 'default', label: 'Ask', description: "Asks before any tool its settings don't allow." },
  { value: 'acceptEdits', label: 'Accept edits', description: 'Edits files without asking; asks before other tools.' },
  { value: 'plan', label: 'Plan first', description: 'Reads and plans, then asks you to approve the plan before changing anything.' },
  { value: 'auto', label: 'Auto', description: "Claude Code runs what it judges safe and stops at what's risky." },
  { value: 'bypassPermissions', label: 'Allow all', description: 'Runs every tool without asking.' },
] as const satisfies readonly { value: PermissionMode; label: string; description: string }[]
/**
 * Where Claude Code reads its settings from (its `CLAUDE.md`, skills, hooks, MCP servers): the user's own, and the
 * folder's (`project`, `local`) once the user allowed them; a profile may narrow them.
 */
export const SETTING_SOURCES = ['user', 'project', 'local'] as const
export type SettingSource = (typeof SETTING_SOURCES)[number]

/** A profile's `claudeAgent`: how its Claude Agent threads run. */
export type ClaudeAgentOptions = {
  /**
   * How Claude Code asks before using tools (`default`: ask, unless its settings allow). Unset, Settings → Agents & Profiles → Claude Agent's
   * mode, `auto` unless changed there.
   */
  permissionMode?: PermissionMode
  /**
   * Which of its settings Claude Code reads, of those it may: `user`, and `project` and `local` once the folder's are
   * allowed. A profile narrows them; it can't add a folder's the user hasn't allowed.
   */
  settingSources?: SettingSource[]
  /** Tools Claude Code may use without asking, and tools it may not use, in its own rule syntax (`Bash(npm test:*)`). */
  allowedTools?: string[]
  disallowedTools?: string[]
  /** The model its threads run on, unless a thread picked its own: Claude Code's alias (`opus`) or a model's id. */
  model?: string
  /** How hard it thinks (Claude Code's `effort`), unless a thread picked its own. */
  effort?: Effort
}

/** What's wrong with a profile's `claudeAgent`, if anything. */
export function optionsProblem(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return `${PROFILE_KEY} must be an object`
  const known = new Set(['permissionMode', 'settingSources', 'allowedTools', 'disallowedTools', 'model', 'effort'])
  for (const [key, given] of Object.entries(value)) {
    if (!known.has(key)) return `${PROFILE_KEY}.${key} isn't something it takes (${[...known].join(', ')})`
    if (key === 'permissionMode' && !(PERMISSION_MODES as readonly unknown[]).includes(given)) return `${PROFILE_KEY}.permissionMode is one of ${PERMISSION_MODES.join(', ')}`
    if (key === 'settingSources' && (!Array.isArray(given) || given.some((s) => !(SETTING_SOURCES as readonly unknown[]).includes(s)))) {
      return `${PROFILE_KEY}.settingSources is a list of ${SETTING_SOURCES.join(', ')}`
    }
    if ((key === 'allowedTools' || key === 'disallowedTools') && (!Array.isArray(given) || given.some((s) => typeof s !== 'string'))) return `${PROFILE_KEY}.${key} is a list of tool rules`
    if (key === 'model' && (typeof given !== 'string' || !given.trim())) return `${PROFILE_KEY}.model is a model's alias (${MODELS.map((m) => m.value).join(', ')}) or id`
    if (key === 'effort' && !(EFFORTS as readonly unknown[]).includes(given)) return `${PROFILE_KEY}.effort is one of ${EFFORTS.join(', ')}`
  }
  return undefined
}

/**
 * What a Claude Agent thread keeps (this extension's state with it), published by thread as a scoped value: its
 * folder's Claude Code settings as last looked at, and its subagents' work by their Agent call.
 */
export const KEPT = 'claude-agent.kept'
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
  project?: ProjectConfig
  subagents?: Record<string, SubagentSteps>
  /** How full its context was at its last turn's end, as Claude Code estimated it: tokens, of how many fit. */
  context?: { tokens: number; max: number }
  /** The model its last turn ran on, as Claude Code said ("claude-opus-4-5"). */
  model?: string
  /** Effective `apiKeySource` Claude Code last reported for this thread (`none` when not using an API key). */
  auth?: string
  /** Its last turn failed as Claude Code isn't signed in, and it goes on once it is (kept across restarts). */
  signedOut?: true
  /** Its last turn was refused by a vendor usage/rate limit (kept across restarts until the next turn starts). */
  quota?: QuotaRejection
}

/** Live health of Superego's in-process MCP bridge for a Claude Agent thread. */
export type ToolsHealth =
  | { status: 'connected' }
  | { status: 'offline'; reason: string }
  | { status: 'checking' }

/** A subagent's work, as its Agent call shows it: how it stands, what it said and the tools it called, with their results. */
export type SubagentSteps = {
  status: 'running' | 'completed' | 'failed' | 'stopped'
  /** What it found, in a line or a few, once it ended. */
  summary?: string
  /** When it was last heard from: the thread keeps its newest few. */
  at?: number
  steps: ({ type: 'text'; text: string } | { type: 'toolCall'; id: string; name: string; arguments: Record<string, Json> })[]
  results: Record<string, { text: string; isError: boolean }>
}

/**
 * A folder's Claude Code configuration as it is now: its files (from the folder, or absolute when above it), and their
 * hash. `onlyInstructions`: all of it is instructions (`CLAUDE.md`, what it imports, rules), no settings. `unsafe`: a
 * folder or file Claude Code takes it from that another user could change, so it can't be allowed. `tooBig`: a folder
 * (not a git repository) with too many folders below it to look through for the skills there, so it can't be allowed.
 */
export type ProjectConfig = { cwd: string; files: string[]; hash: string; onlyInstructions: boolean; unsafe?: string; tooBig?: true }

/** What a Claude Agent thread says of its folder's own Claude Code configuration, when it has some (its facts). */
export type ProjectFacts = ProjectConfig & {
  /** Allowed as it is: its turns load it. */
  allowed: boolean
  /** Allowed before, and changed since. */
  changed: boolean
}

/** The action allowing a folder's Claude Code configuration, as it is now (or at `hash`, the one shown). */
export const ALLOW = 'claude-agent.allow'

function planName(plan: string) {
  return `Claude ${plan[0]!.toUpperCase()}${plan.slice(1)} plan`
}

/** Effective vendor-reported auth method/source in short form, or undefined when not reported. */
export function authDetail(check: ClaudeCheck | null | undefined, sessionAuth?: string): string | undefined {
  if (sessionAuth && sessionAuth !== 'none') return `API key (${sessionAuth})`
  if (!check?.installed || !check.loggedIn) return undefined
  if (check.source) return check.how && check.how !== 'api_key' ? `${check.source} (${check.how})` : `API key (${check.source})`
  if (check.plan) return check.how ? `${check.how} (${planName(check.plan)})` : planName(check.plan)
  if (check.how === 'api_key') return 'API key'
  return check.how
}

/** How Claude Code here is signed in, using vendor-reported method/source when known. */
export function signedIn(check: ClaudeInstalled): string {
  if (check.error) return `Couldn't tell whether it's signed in: ${check.error}`
  if (!check.loggedIn) return 'Not signed in'
  if (check.source) return check.how && check.how !== 'api_key' ? `Signed in via ${check.source} (${check.how})` : `Signed in via API key (${check.source})`
  if (check.plan) return check.how ? `Signed in via ${check.how} (${planName(check.plan)})` : `Signed in (${planName(check.plan)})`
  return check.how === 'api_key' ? 'Signed in via API key' : check.how ? `Signed in via ${check.how}` : 'Signed in'
}

/**
 * What the user's own Claude Code last reported of their plan's limits on this machine (its `rate_limit_event`), a live
 * value: a quiet note in its Claude Agent threads while one is near or reached. Only what Claude Code reports to the
 * user, in their own threads: never asked for otherwise.
 */
export const LIMIT = 'claude-agent.limit'
export type Limit = {
  status: 'allowed' | 'allowed_warning' | 'rejected'
  /** Which limit: `five_hour`, `seven_day`, … */
  type?: string
  /** How much of it is used, 0–1. */
  utilization?: number
  /** When it resets, ms since the epoch. */
  resetsAt?: number
}

/** Each limit, as said. */
const LIMITS: Record<string, string> = {
  five_hour: '5-hour limit', seven_day: 'Weekly limit', seven_day_opus: 'Weekly Opus limit', seven_day_sonnet: 'Weekly Sonnet limit',
  seven_day_overage_included: 'Weekly limit', overage: 'Extra usage limit',
}

/** Claude Code's report (`rate_limit_info`: `resetsAt` in seconds) as kept. */
export function limitOf(info: { status: Limit['status']; rateLimitType?: string; utilization?: number; resetsAt?: number }): Limit {
  return {
    status: info.status,
    ...(info.rateLimitType ? { type: info.rateLimitType } : {}),
    ...(typeof info.utilization === 'number' ? { utilization: info.utilization > 1 ? info.utilization / 100 : info.utilization } : {}),
    ...(typeof info.resetsAt === 'number' ? { resetsAt: info.resetsAt * 1000 } : {}),
  }
}

/**
 * A limit in a line: "5-hour limit 80% used, resets 14:20", or reached ("5-hour limit reached, resets 14:20"); nothing
 * while it's far (`allowed`), or once it reset. `now` and the time's format, for tests.
 */
export function limitNote(limit: Limit | null | undefined, now = Date.now(), time = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })): string | undefined {
  if (!limit || limit.status === 'allowed') return undefined
  if (limit.resetsAt !== undefined && limit.resetsAt <= now) return undefined
  const name = LIMITS[limit.type ?? ''] ?? 'Usage limit'
  const how = limit.status === 'rejected' ? 'reached' : limit.utilization !== undefined ? `${Math.round(limit.utilization * 100)}% used` : 'nearly reached'
  const day = limit.resetsAt !== undefined && limit.resetsAt - now > 20 * 3600_000
    ? new Date(limit.resetsAt).toLocaleDateString(undefined, { weekday: 'short' }) + ' ' : ''
  return `${name} ${how}${limit.resetsAt !== undefined ? `, resets ${day}${time(limit.resetsAt)}` : ''}`
}

/** A turn refused for a limit, as its error says it: "5-hour limit reached, resets 14:20". */
export function limitSaid(info: Parameters<typeof limitOf>[0], reached = false) {
  const limit = limitOf(info)
  return limitNote(reached ? { ...limit, status: 'rejected' } : limit) ?? 'Usage limit reached'
}

/** A Claude Agent thread waiting for Claude Code to be signed in on its machine: a scoped value by thread (`true`). */
export const SIGNED_OUT = 'claude-agent.signedOut'
/** What such a thread's status says. */
export const SIGN_IN = "Claude Code isn't signed in: run claude, then /login"
