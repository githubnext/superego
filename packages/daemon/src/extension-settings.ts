// What Settings shows about a machine's extensions and profiles. Extensions: the preset the machine starts from (Core or
// Full), and a switch for each optional one (the core's own agent parts and the bundled extensions), off for every
// thread here. Required ones aren't listed: they're part of what the app is. Profiles: each one threads here can start
// as, what it is and what it changes.
import { EXTENSIONS_PRESET, extensionSwitch, onByDefault, type ExtensionAbout, type ExtensionPreset, type Json } from '@superegotools/protocol'
import type { SettingsRegistry } from '@superegotools/settings'
import { hashProfile, loadProfile, type Allowances, type ProfileKeys, type ProfileRef, type UserRoot } from './profiles.ts'

/**
 * A provider's key an extension reads (its `providerKeys`), as its row in Settings → Extensions & MCP says: `granted` the
 * user's say (unset, not asked yet), `always` for a bundled one, which needs none.
 */
export type ExtensionKey = { provider: string; name: string; granted?: boolean; always?: boolean }

/**
 * The machine's preset (`extensions.preset`, Full unless picked) and one switch per optional extension,
 * `extensions.<name>`: what the preset says of it until the user changes it, so one that's new follows the preset; an
 * experimental one, in no preset, says its own (on unless `'off'`). Both drawn by the section's own component
 * (`extensions`), from the rows it's given. A switch applies from a thread's next message.
 */
export function registerExtensionSettings(settings: SettingsRegistry, extensions: (ExtensionAbout & { failed?: string })[], problemsOf: (name: string) => string[] = () => [], keysOf: (name: string) => ExtensionKey[] = () => []) {
  const optional = extensions.filter((e) => !e.required)
  const preset = () => settings.get<ExtensionPreset>(EXTENSIONS_PRESET)
  return settings.register({
    id: 'extensions', title: 'Extensions', order: 70, ui: 'extensions',
    description: 'What threads here are given. A profile can do without more.',
    // Each with what went wrong in it since it was set up (`problems`), drawn under its switch, and the other providers'
    // keys it reads (`keys`), each allowed or not. One that failed to set up says why (`failed`), a required one too
    // (with no switch), so it can be tried again.
    data: () => extensions.filter((e) => !e.required || e.failed !== undefined).map(({ name, title, description, group, core, experimental, required, failed }): Json => ({
      name, ...(title ? { title } : {}), ...(description ? { description } : {}), ...(group ? { group } : {}), ...(core ? { core } : {}), ...(experimental ? { experimental } : {}),
      ...(required ? { required } : {}), ...(failed !== undefined ? { failed } : {}),
      ...(problemsOf(name).length ? { problems: problemsOf(name) } : {}),
      ...(keysOf(name).length ? { keys: keysOf(name) } : {}),
    })),
    settings: [
      {
        key: EXTENSIONS_PRESET, title: 'Start from', default: 'full', hidden: () => true,
        type: { type: 'choice', options: [{ value: 'core', label: 'Core' }, { value: 'full', label: 'Full' }] },
      },
      ...optional.map((about) => ({
        key: extensionSwitch(about.name), title: about.title ?? about.name, ...(about.description ? { description: about.description } : {}),
        default: () => onByDefault(about, preset()), type: { type: 'boolean' as const }, hidden: () => true,
      })),
    ],
  })
}

/**
 * Start from `preset` again: it, and none of the user's changes but to experimental extensions', which no preset has.
 * Saved as one change.
 */
export function pickPreset(settings: SettingsRegistry, extensions: ExtensionAbout[], preset: ExtensionPreset) {
  const reset = extensions.filter((e) => !e.required && !e.experimental).map((e) => [extensionSwitch(e.name), undefined] as const)
  return settings.change({ [EXTENSIONS_PRESET]: preset, ...Object.fromEntries(reset) })
}

/**
 * A profile as Settings lists it. Only one that may run is loaded (its code runs), to tell what it changes. `problems`:
 * what's wrong with how it's found (it shadows another of its name), and once loaded, with it.
 */
export async function describeProfile(ref: ProfileRef, roots: UserRoot[], allowances: Allowances, keys: ProfileKeys, found: string[] = []): Promise<Json> {
  const about = { ...ref, ...(found.length ? { problems: found } : {}) }
  let allowed: boolean
  let hash: string
  try {
    hash = await hashProfile(ref.dir)
    allowed = await allowances.allowed(ref, hash)
  } catch (error) { return { ...about, allowed: false, error: (error as Error).message } }
  const revision: Record<string, string> = ref.scope === 'project' ? { hash } : {}
  if (!allowed) return { ...about, ...revision, allowed }
  try {
    const { spec, problems } = await loadProfile(ref, roots, allowances, keys)
    const all = [...found, ...problems]
    return {
      ...ref, ...revision, allowed,
      ...(all.length ? { problems: all } : {}),
      ...(spec.description ? { description: spec.description } : {}),
      ...(spec.model ? { model: spec.model } : {}),
      ...(spec.extends ? { extends: spec.extends } : {}),
      extensions: spec.extensions?.length ?? 0,
      ui: spec.ui?.length ?? 0,
      without: spec.without ?? [],
    }
  } catch (error) {
    return { ...about, ...revision, allowed, error: (error as Error).message }
  }
}
