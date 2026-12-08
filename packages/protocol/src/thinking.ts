// Thinking levels, as the model menus list them: a level a model lacks runs at the nearest it has.

/** Every thinking level, least to most (pi-ai's, with another kind of agent's: Claude Code's `max`). */
export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

/**
 * The level of `levels` (a model's) that `level` runs at: itself, else the nearest above it, else below, as pi-ai
 * moves a level a model lacks. None when the model has no levels.
 */
export function nearestThinking(level: string, levels: readonly string[]): string | undefined {
  if (levels.includes(level)) return level
  const at = THINKING_LEVELS.indexOf(level as never)
  if (at < 0) return levels[0]
  return THINKING_LEVELS.slice(at + 1).find((l) => levels.includes(l)) ?? THINKING_LEVELS.slice(0, at).reverse().find((l) => levels.includes(l)) ?? levels[0]
}
