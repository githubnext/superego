// Themes, as the app keeps them: the one chosen (app settings, Settings → Appearance: a family, with its light and its
// dark, or an imported or an extension's theme), whether to increase contrast, and the themes imported into it. The
// desktop keeps those as files in <dataDir>/themes/<id>.json (main/theme-files.ts), a browser in its own storage; both
// answer the same two actions, and list them as the Appearance section's data, so the window hears of a change as it
// hears of settings.
import { BUILTIN_THEMES, DEFAULT_THEME, THEME_FAMILIES, checkTheme, type ImportedTheme, type Theme } from '@superegotools/ui/themes'
import type { Json } from '@superegotools/protocol'
import type { SettingSpec, SettingsRegistry } from '@superegotools/settings'

/** The window's theme, by id: its whole look, code and the terminal too. */
export const THEME = 'app.theme'
/** Whether text, lines and surfaces stand further apart (contrast 1, not .5); on too while the system asks for more. */
export const MORE_CONTRAST = 'app.theme.contrast'

export const THEME_SETTINGS: SettingSpec[] = [
  { key: THEME, title: 'Theme', default: DEFAULT_THEME, type: { type: 'theme' } },
  {
    key: MORE_CONTRAST, title: 'Increase contrast', default: false, type: { type: 'boolean' },
    description: 'Text, lines and surfaces stand further apart. On while the system’s is too.',
  },
]

/** A theme file that doesn't read: which, and why. */
export type ThemeProblem = { file: string; message: string }
/** The imported themes, as the Appearance section's data carries them. */
export type ImportedThemes = { themes: Theme[]; problems: ThemeProblem[] }

/** Where imported themes are kept: listed, added (replacing the one of that id) and removed. */
export type ThemeStore = {
  list(): ImportedThemes | Promise<ImportedThemes>
  save(theme: Theme): Promise<void>
  remove(id: string): Promise<void>
}

/** Ids no imported theme may take: the families' and the built-ins'. */
const RESERVED = new Set([...THEME_FAMILIES.map((family) => family.id), ...BUILTIN_THEMES.map((theme) => theme.id)])

/** An imported theme's id, from its name: lowercase words with dashes, never one of the built-ins'. */
export function importedId(name: string): string {
  const slug = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'theme'
  return RESERVED.has(slug) ? `${slug}-imported` : slug
}

/** Whether an imported theme's id clashes with one of the app's own. */
export const reservedId = (id: string) => RESERVED.has(id)

/**
 * What the two theme actions do, wherever the themes are kept: `add` keeps an imported theme (one of the same name
 * replaces it) and returns it with its id; `remove` drops one, and Superego's is chosen again if it was the one.
 */
export function themeActions(store: ThemeStore, settings: SettingsRegistry) {
  return {
    async add({ theme }: { theme: Json }): Promise<Theme> {
      const given = theme as ImportedTheme | null
      const kept = checkTheme({ ...(given && typeof given === 'object' ? given : {}), id: importedId(String(given?.name ?? '')) }, 'Imported theme')
      await store.save(kept)
      settings.invalidate()
      return kept
    },
    async remove({ id }: { id: string }): Promise<null> {
      await store.remove(id)
      if (settings.get(THEME) === id) await settings.set(THEME, DEFAULT_THEME)
      settings.invalidate()
      return null
    },
  }
}

/** Imported themes kept in memory, or in `storage` (a browser's): one JSON list under `key`. */
export function storedThemes(storage?: { get(): string | null; set(value: string): void }): ThemeStore {
  let themes: Theme[] = []
  const problems: ThemeProblem[] = []
  if (storage) {
    try {
      const kept: unknown = JSON.parse(storage.get() ?? '[]')
      for (const theme of Array.isArray(kept) ? kept : []) {
        try { themes.push(checkTheme(theme, 'A kept theme')) } catch (error) {
          console.error(error)
          problems.push({ file: String((theme as { id?: unknown })?.id ?? 'theme'), message: (error as Error).message })
        }
      }
    } catch (error) {
      console.error('The imported themes kept in this browser don’t read:', error)
      problems.push({ file: 'themes', message: (error as Error).message })
    }
  }
  const keep = () => storage?.set(JSON.stringify(themes))
  return {
    list: () => ({ themes, problems }),
    async save(theme) { themes = [...themes.filter((t) => t.id !== theme.id), theme]; keep() },
    async remove(id) { themes = themes.filter((t) => t.id !== id); keep() },
  }
}
