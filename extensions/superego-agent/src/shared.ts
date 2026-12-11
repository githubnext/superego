// What both halves of the Superego agent agree on: what it is, and the actions that open and clear its thread.
import type { ExtensionAbout } from '@superegotools/protocol'

/** Open the Superego agent's thread (made the first time), with a message if given: its ThreadInfo. */
export const ASK = 'superego-agent.ask'
/** Start its conversation over: the same thread, empty again. */
export const CLEAR = 'superego-agent.clear'
/**
 * Open its thread in a window, on a machine: the one given (then remembered), else the one last chosen, else this
 * computer. ⌘0, and the Superego row at the sidebar's foot (the core's `SUPEREGO_AGENT_OPEN`).
 */
export const OPEN = 'superego-agent.open'

/**
 * What a message to the Superego agent from an outside agent (`superego mcp`) goes with, a block of its own: it's told
 * who's asking, the window shows it as a chip, and thread_start finds it in the message it's answering (see daemon.ts).
 */
export const OUTSIDE = '<outside-agent>This message is from an outside agent (an MCP client), not the user.</outside-agent>'
/** The blocks of a sent message that say it came from an outside agent. */
export const outsideBlocks = (blocks: readonly { type: string; text?: string }[]) =>
  blocks.flatMap((block, index) => block.type === 'text' && block.text === OUTSIDE ? [index] : [])

/**
 * Optional: switched off, a machine has no Superego agent (its thread stays, hidden and taking no messages, until it's
 * back). Its thread says so in its facts: `facts['superego-agent']` is true. It was Ego (`ego`) before 5.75: its
 * thread is taken over as it is, its switch and settings too (the daemon's `RENAMED`, renamed.ts).
 */
export const about = {
  name: 'superego-agent', version: '3.0.0', api: '^5.75', title: 'Superego agent', group: 'around', core: true,
  description: "Superego's own agent: ask it about the app and how it's set up. It lives at the foot of the sidebar.",
} satisfies ExtensionAbout
