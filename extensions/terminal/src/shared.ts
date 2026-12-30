// What both halves of terminal agree on: what it is, its pane, the channel a pane's bytes go on, and what a terminal says
// of itself.
import type { ExtensionAbout, Pane, Status } from '@superegotools/protocol'

/** The kind of pane: a shell in the thread's folder. Given no params (the thread's terminal) or `{ n }` (another one). */
export const TERMINAL = 'terminal'
/** Which of a thread's terminals: `{ n }`, 1 for the first. */
export const numberOf = (pane: Pane) => Number((pane.params as { n?: unknown } | undefined)?.n) || 1
/** A terminal pane's title: what it was opened as (a program run in it), else Terminal, Terminal 2… */
export const titleOf = (pane: Pane) => pane.title ?? (numberOf(pane) > 1 ? `Terminal ${numberOf(pane)}` : 'Terminal')
/** A terminal as a mention, `@terminal:<pane id>`: the agent's told which, and to read it with READ_TOOL. */
export const MENTION = 'terminal'
/** The agent's tool for what a terminal printed lately. */
export const READ_TOOL = 'terminal_read'
/**
 * The channel a pane's terminal speaks on, opened with `{ thread, pane, cols, rows }`: the daemon sends a header line
 * (`<length> <cols> <rows>\n`: how much output it replays, and the size the terminal had), that much of what the
 * terminal printed before, then what it prints from then on, at the size asked for; the window sends what's typed (what
 * a program asks its terminal, the daemon answers). Opening it starts the shell if it isn't running.
 */
export const IO = 'terminal.io'
/** Open a terminal pane beside a thread running a program, for the user (a window's only): `{ thread, command }`, its pane. */
export const RUN = 'terminal.run'
/** A terminal's size changed in a window: `{ thread, pane, cols, rows }`. The last window to say so wins. */
export const RESIZE = 'terminal.resize'
/** What each thread's terminals report of themselves (OSC 7501), scoped by thread: by pane id. */
export const STATUS = 'terminal.status'
export type TerminalStatus = Status & { app?: string }
export type TerminalStatuses = Record<string, TerminalStatus>

export const about = {
  name: 'terminal', version: '2.0.0', api: '^5.94', title: 'Terminal', group: 'beside',
  description: 'A shell in a pane (⌃`), run by the machine so it outlives the window. Agents only read it.',
  // What one shows is the user's: the agent is told it's there, nothing more; pane_read and pane_act never reach it (no
  // reveal: that would be keystrokes in the user's shell). terminal_read reads one the agent opened or the user mentions.
  panes: {
    [TERMINAL]: {
      about: '{}: a shell in the working folder, for the user ({ n: 2 } for another beside it)', private: true,
      instead: `${READ_TOOL} reads one only if you opened it or the user mentions it; nothing types in it for you`,
    },
  },
} satisfies ExtensionAbout

/** A window's reading of a terminal's channel: its header, then what's replayed, then what's live. */
export class Framing {
  #header = ''
  #left = -1
  /** The size the terminal had as it was attached to, once the header is read: what's replayed was printed at it. */
  size: { cols: number; rows: number } | undefined
  /** Whether what's replayed has all come. */
  get live() { return this.#left === 0 }
  /** `bytes` as they came, apart: what's replayed and what's live (either may be empty). */
  split(bytes: Uint8Array): { replayed: Uint8Array; live: Uint8Array } {
    let at = 0
    while (this.#left < 0 && at < bytes.length) {
      const c = bytes[at++]!
      if (c === 0x0a) {
        const [length, cols, rows] = this.#header.split(' ').map(Number)
        this.#left = length || 0
        if (cols && rows) this.size = { cols, rows }
      } else this.#header += String.fromCharCode(c)
    }
    const rest = bytes.subarray(at)
    const back = Math.max(0, Math.min(this.#left, rest.length))
    if (this.#left > 0) this.#left -= back
    return { replayed: rest.subarray(0, back), live: rest.subarray(back) }
  }
}
