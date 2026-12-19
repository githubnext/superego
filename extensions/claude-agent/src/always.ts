// The tool rules the user said to always allow in a folder ("Always allow Bash(npm test:*)"), kept by Superego in its
// data folder, not in the folder's own Claude Code settings where Claude Code would put them: those load only once the
// user allowed them as they are (project.ts), so a rule written there would go unread until then, and change what was
// allowed once it is. Each turn passes a folder's rules to Claude Code as allowed tools.
import type { ByFolder, Kept } from './kept.ts'
import { real } from './project.ts'

/** Whether a kept value is a folder's rules. */
export const isRules = (value: unknown) => Array.isArray(value) && value.every((rule) => typeof rule === 'string')

export class AlwaysAllowed {
  #file: Kept<string[]>
  #rules: ByFolder<string[]> = {}
  constructor(file: Kept<string[]>) { this.#file = file }
  async load() { this.#rules = await this.#file.read() }
  /** The rules allowed in `cwd`. */
  rules(cwd: string) { return this.#rules[real(cwd)] ?? [] }
  /** Allow `rules` in `cwd` from now on. */
  async remember(cwd: string, rules: string[]) {
    const at = real(cwd)
    const had = this.#rules[at] ?? []
    const added = rules.filter((rule) => !had.includes(rule))
    if (!added.length) return
    this.#rules[at] = [...had, ...added]
    // As they are when it's written: saves made meanwhile collapse into one.
    await this.#file.save(() => this.#rules)
  }
}
