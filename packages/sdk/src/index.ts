/**
 * 'superego': what a profile and an extension's daemon half import. `defineProfile` makes a profile's profile.ts;
 * `defineDaemonExtension` an extension's daemon half, whose `setup` gets the `DaemonApi`: tools for the agent
 * (`defineExtension`, `defineTool`), actions (`defineAction`), live values, methods and more. `obj`, `str` and the other
 * schema builders type the parameters of tools, actions and methods. What's here follows the extension API's semver
 * (`EXTENSION_API`).
 */
// The daemon half's stable surface. See packages/daemon/src/sdk.ts.
export * from '@superegotools/daemon/sdk'
// Named again, to stay first in what an author reads (an entry's own exports come before what `export *` brings): the
// profile's, below, are this entry's own.
export { defineDaemonExtension, defineAction, type DaemonExtension, type DaemonApi } from '@superegotools/daemon/sdk'
import type { ProfileSpec as CoreProfileSpec } from '@superegotools/daemon/sdk'
import type { AntigravityAgentOptions } from '@superegotools/antigravity-agent/shared'
import type { ClaudeAgentOptions } from '@superegotools/claude-agent/shared'
import type { ProfileServers } from '@superegotools/mcp-servers/shared'
import type { ProfileSuggestions } from '@superegotools/suggestions/profile'
/**
 * The worktrees extension's: a thread's worktree as its fact says (`ThreadInfo.facts.worktrees`), and as it stands
 * (`superego.call('worktrees.status', { thread })`: `WorktreeStatus`, or null for a thread without one).
 */
export type { Worktree, WorktreeChanges, WorktreeStatus } from '@superegotools/worktrees/shared'

/**
 * A profile, as its profile.ts default-exports it (`defineProfile`): the core's keys, and the bundled extensions' own
 * (`superego.profileKey`). Closed: a key that's misspelt, or gone, fails the type check (and is the profile's problem
 * where it's listed, once it loads).
 */
export type ProfileSpec = CoreProfileSpec & {
  /**
   * The mcp-servers extension's: the machine's MCP servers its threads use, by name, and servers of its own, as objects
   * of servers by name: `['linear', { docs: { command: 'node', args: ['docs.js'] } }]`. With `extends`, both profiles'.
   */
  mcpServers?: ProfileServers
  /**
   * The suggestions extension's: its threads' prompt suggestions. `false`, none; else which of the composer's commands
   * they may be (`commands: { archive: false }`: never `/archive`; each allowed unless set false), and `guidance`, a
   * line or two on what kind of thread it is, for the model that suggests. With `extends`, its own over the base's,
   * `commands` merged by command.
   */
  suggestions?: ProfileSuggestions
  /**
   * The claude-agent extension's: how its Claude Agent threads run (`agent: 'claude-agent'`): `permissionMode`,
   * `settingSources`, `allowedTools`, `disallowedTools`, `model` and `effort`.
   */
  claudeAgent?: ClaudeAgentOptions
  /**
   * The antigravity-agent extension's: how its Antigravity threads run (`agent: 'antigravity-agent'`): `mode`,
   * `sandbox`, `model` and `effort`.
   */
  antigravityAgent?: AntigravityAgentOptions
}

/** Identity for type inference: `export default defineProfile({ … })`. */
export const defineProfile = (spec: ProfileSpec) => spec
