// Superego's own conversation, at the sidebar's foot (its row) and on ⌘0: opened by its agent's extension. A seam: the
// action is Ego's today, renamed with it (`superego-agent`).

/** The action that opens Superego's conversation (on the machine last chosen; made the first time). */
export const SUPEREGO_AGENT_OPEN = 'ego.open'

/** Whether a thread is Superego's own conversation: its agent's extension says so in its facts. */
export const isSuperego = (thread: { facts?: Readonly<Record<string, unknown>> } | undefined) => thread?.facts?.ego === true
