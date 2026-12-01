// The review's vocabulary (.github/projections/tool-surface/review.json): how far a tool reaches, what stands between
// the agent and its effect, and whether it reads or changes something.
export const REACH = ['thread', 'machine', 'threads', 'machines', 'world'] as const
export const GATES = ['none', 'scoped', 'asks', 'consent'] as const

export const REACH_LABEL: Record<string, string> = {
  thread: 'This thread', machine: 'This machine', threads: 'Other threads', machines: 'Other machines', world: 'The outside world', unreviewed: 'Unreviewed',
}
export const GATE_LABEL: Record<string, string> = {
  none: 'Nothing between', scoped: 'Only what you point it at', asks: 'Asks you first', consent: 'Only with your consent', unreviewed: 'Unreviewed',
}
export const EFFECT_LABEL: Record<string, string> = {read: 'Reads', act: 'Changes something', ask: 'Asks you', unreviewed: 'Unreviewed'}

/** Far enough that nothing in between deserves a look. */
export const exposed = (data: {reach?: unknown; gate?: unknown; effect?: unknown}) =>
  (data.reach === 'world' || data.reach === 'machines') && data.gate === 'none' && data.effect !== 'read'
