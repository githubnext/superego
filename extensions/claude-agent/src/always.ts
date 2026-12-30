// The tool rules the user said to always allow in a folder ("Always allow Bash(npm test:*)"), kept by Superego in its
// data folder, not in the folder's own Claude Code settings where Claude Code would put them: those load only once the
// user allowed them as they are (project.ts), so a rule written there would go unread until then, and change what was
// allowed once it is. Each turn passes a folder's rules to Claude Code as allowed tools. Settings lists them for the user
// to revoke (always-settings.tsx).
import type { ByFolder, Kept } from './kept.ts'
import { real } from './project.ts'
import type { FolderRules } from './shared.ts'

/** Whether a kept value is a folder's rules. */
export const isRules = (value: unknown) => Array.isArray(value) && value.every((rule) => typeof rule === 'string')

export class AlwaysAllowed {
  #file: Kept<string[]>
  #changed: () => void
  #rules: ByFolder<string[]> = {}
  #revocations = new Map<string, number>()
  /** `changed`: told whenever the rules did. */
  constructor(file: Kept<string[]>, changed: () => void) { this.#file = file; this.#changed = changed }
  async load() { this.#rules = await this.#file.read() }
  /** The rules allowed in `cwd`. */
  rules(cwd: string) { return this.#rules[real(cwd)] ?? [] }
  /** How many times a rule was revoked in `cwd` since the daemon started: a Claude Code started before the last may still allow it. */
  revocations(cwd: string) { return this.#revocations.get(real(cwd)) ?? 0 }
  /** Every folder's rules, by folder. */
  list(): FolderRules[] {
    return Object.entries(this.#rules).filter(([, rules]) => rules.length).map(([folder, rules]) => ({ folder, rules })).sort((a, b) => a.folder.localeCompare(b.folder))
  }
  /** Allow `rules` in `cwd` from now on. */
  async remember(cwd: string, rules: string[]) {
    const at = real(cwd)
    const had = this.#rules[at] ?? []
    const added = rules.filter((rule) => !had.includes(rule))
    if (!added.length) return
    this.#rules[at] = [...had, ...added]
    this.#changed()
    // As they are when it's written: saves made meanwhile collapse into one.
    await this.#file.save(() => this.#rules)
  }
  /** No longer allow `rule` in `folder` (as `list` names it: it may be gone since). One that can't be saved stays allowed. */
  async revoke(folder: string, rule: string) {
    const had = this.#rules[folder]
    if (!had?.includes(rule)) return
    this.#set(folder, had.filter((r) => r !== rule))
    this.#revocations.set(folder, (this.#revocations.get(folder) ?? 0) + 1)
    try {
      await this.#file.save(() => this.#rules)
    } catch (error) {
      this.#set(folder, [...new Set([...this.#rules[folder] ?? [], rule])])
      throw error
    } finally { this.#changed() }
  }
  #set(folder: string, rules: string[]) {
    if (rules.length) this.#rules[folder] = rules
    else delete this.#rules[folder]
  }
}
