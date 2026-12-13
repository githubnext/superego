// Themes in the window: every theme there is to choose (the families, Superego's first, those imported and those
// extensions bring), the one chosen applied to the root as the window's whole look (its own colours, code, diffs, the
// terminal), and Settings → Appearance's parts: the picker, a sample of both sides, and importing.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { Button, Select } from '@superegotools/ui'
import {
  DEFAULT_CONTRAST, DEFAULT_THEME, THEMED_PROPERTIES, THEME_FAMILIES, importTheme, superegoTheme, themeStyle, windowColours, windowProblems,
  type Appearance, type Theme, type WindowOptions,
} from '@superegotools/ui/themes'
import type { Json } from '@superegotools/protocol'
import { APP } from '../shared/app-settings.ts'
import { MORE_CONTRAST, THEME, type ImportedThemes } from '../shared/themes.ts'
import { useSettings } from './client.ts'
import { scopeIsOn, useRegistry, useRegistryVersion, type Registry } from './registry.tsx'

/**
 * A theme to choose: a family (a light and a dark theme), or one theme of an appearance (imported, an extension's),
 * the other side Superego's; and the group the picker lists it in (none: the app's own).
 */
export type ThemeChoice = { id: string; name: string; light?: Theme; dark?: Theme; group?: string }

const NONE: ImportedThemes = { themes: [], problems: [] }

/** Where an extension's themes are listed: under its title, a profile's with the profile's name. */
function groupOf(registry: Registry, owner: Registry['themes'][number]['owner']) {
  const title = registry.extensions.find((e) => e.name === owner.extension)?.title ?? owner.extension
  if (!owner.profile) return title
  const [machine = '', dir = ''] = owner.profile.split('\u0000')
  const profile = dir.split('/').filter(Boolean).at(-1) ?? dir
  return `${title} (${profile} profile${scopeIsOn(owner.profile, 'local') ? '' : ` on ${machine}`})`
}

/** One theme as a choice: its appearance's side. */
const single = (theme: Theme, group: string): ThemeChoice => ({ id: theme.id, name: theme.name, [theme.appearance]: theme, group })

/** Every theme there is, the families first, then those imported, then the extensions'; and the imports that failed. */
export function useThemes(): { choices: ThemeChoice[]; imported: ImportedThemes } {
  const registry = useRegistry()
  useRegistryVersion(registry)
  const snapshot = useSettings(APP, true)
  const imported = (snapshot?.sections.find((s) => s.id === 'appearance')?.data as ImportedThemes | undefined) ?? NONE
  const choices: ThemeChoice[] = [
    ...THEME_FAMILIES.map(({ id, name, light, dark }) => ({ id, name, light, dark })),
    ...imported.themes.map((theme) => single(theme, 'Imported')),
  ]
  // One per id: the first an extension (or a profile, on another machine) brings.
  for (const theme of registry.themes) {
    if (!choices.some((c) => c.id === theme.id)) choices.push(single(theme, groupOf(registry, theme.owner)))
  }
  return { choices, imported }
}

/** The themes of `id` for light and dark (Superego's for a side it hasn't, or for one that isn't there: `missing`). */
export function themesFor(choices: ThemeChoice[], id: unknown): { choice?: ThemeChoice; light: Theme; dark: Theme; missing?: string } {
  const choice = choices.find((c) => c.id === id)
  const sides = { light: choice?.light ?? superegoTheme('light'), dark: choice?.dark ?? superegoTheme('dark') }
  if (choice) return { choice, ...sides }
  return { ...sides, ...(typeof id === 'string' && id !== DEFAULT_THEME ? { missing: id } : {}) }
}

/** Whether the system asks for more contrast (macOS's Increase contrast, and the like), followed as it changes. */
const moreContrast = typeof matchMedia === 'function' ? matchMedia('(prefers-contrast: more)') : undefined
const watchContrast = (changed: () => void) => {
  moreContrast?.addEventListener('change', changed)
  return () => moreContrast?.removeEventListener('change', changed)
}
const systemMoreContrast = () => moreContrast?.matches ?? false

/** The theme chosen, as its light and dark sides, and how the window's colours are made from them (the contrast). */
export function useChosenThemes() {
  const { choices } = useThemes()
  const values = useSettings(APP, true)?.values
  const { light, dark } = themesFor(choices, values?.[THEME])
  const system = useSyncExternalStore(watchContrast, systemMoreContrast, () => false)
  const more = values?.[MORE_CONTRAST] === true || system
  const options: WindowOptions = { contrast: more ? 1 : DEFAULT_CONTRAST }
  return { light, dark, options }
}

/**
 * Apply the chosen theme to the window's root, in its style: each themed colour as light-dark() (read by the window,
 * code's highlighting, diffs, and the terminal, which watches the root's style). At once, with no reload. What can't be
 * read is said in the console here, and in Settings → Appearance (ThemeTools).
 */
export function useThemeStyle() {
  const { light, dark, options } = useChosenThemes()
  const inputs = JSON.stringify([light, dark, options])
  const style = useMemo(() => themeStyle(light, dark, options), [inputs])
  const key = JSON.stringify(style)
  useEffect(() => {
    const root = document.documentElement.style
    for (const property of THEMED_PROPERTIES) if (!(property in style)) root.removeProperty(property)
    for (const [property, value] of Object.entries(style)) root.setProperty(property, value)
    // Keep `<meta name="theme-color">` in sync with the active theme's `--superego-bg` so Safari / iOS samples it.
    const lightBg = windowColours(light, options).colours['--superego-bg']
    const darkBg = windowColours(dark, options).colours['--superego-bg']
    for (const [scheme, bg] of [['light', lightBg], ['dark', darkBg]] as const) {
      if (!bg || !/^#[0-9a-f]{6}$/i.test(bg)) continue
      const meta = document.querySelector<HTMLMetaElement>(`meta[name="theme-color"][media*="${scheme}"]`)
      if (meta) meta.content = bg
    }
  }, [key])
  useEffect(() => {
    for (const problem of windowProblems(light, dark, options)) console.error(`The window's colours: ${problem}`)
  }, [inputs])
}

/** A theme's two sides as they look: each its ground, with its accent, a keyword and a string. */
function Swatch({ light, dark }: { light: Theme; dark: Theme }) {
  const sides = useMemo(() => [light, dark].map((theme) => windowColours(theme).colours), [JSON.stringify([light, dark])])
  return (
    <span className="theme-swatch" aria-hidden>
      {sides.map((colours, i) => (
        <span key={i} className="theme-swatch__side" style={{ background: colours['--superego-bg'] }}>
          {(['--superego-accent', '--superego-syntax-keyword', '--superego-syntax-string'] as const).map((token) => <span key={token} style={{ background: colours[token] }} />)}
        </span>
      ))}
    </span>
  )
}

/** Settings → Appearance's theme picker: the families, then the rest by group, and the chosen one's swatch. */
export function ThemePicker({ label, value, disabled, onChange }: { label: string; value: Json; disabled: boolean; onChange(value: string): void }) {
  const { choices } = useThemes()
  const { light, dark, missing } = themesFor(choices, value)
  const side = (c: ThemeChoice) => c.light && c.dark ? '' : c.light ? ' (light)' : ' (dark)'
  const options = choices.map((c) => ({ value: c.id, label: `${c.name}${side(c)}`, ...(c.group ? { group: c.group } : {}) }))
  return (
    <span className="theme-picker">
      <Swatch light={light} dark={dark} />
      <Select aria-label={label} disabled={disabled} value={missing ?? (typeof value === 'string' ? value : DEFAULT_THEME)} onChange={(id) => { if (id) onChange(id) }}
        options={missing ? [{ value: missing, label: `${missing} (not found: Superego shown)` }, ...options] : options} />
    </span>
  )
}

/** Code and a terminal line on the theme's ground, as the window shows it for `appearance`. */
function Sample({ appearance }: { appearance: Appearance }) {
  const s = (role: string) => ({ color: `var(--superego-syntax-${role})` }) satisfies CSSProperties
  const t = (role: string) => ({ color: `var(--superego-terminal-${role})` }) satisfies CSSProperties
  return (
    <div className="theme-sample" style={{ colorScheme: appearance }} aria-label={`${appearance === 'light' ? 'Light' : 'Dark'} theme sample`}>
      <pre className="theme-sample__code">
        <span style={s('comment')}>{'// Split the bill'}</span>{'\n'}
        <span style={s('keyword')}>export function</span> <span style={s('function')}>split</span>(<span style={s('definition')}>total</span>: <span style={s('type')}>number</span>, <span style={s('definition')}>people</span> = <span style={s('number')}>3</span>) {'{'}{'\n'}
        {'  '}<span style={s('keyword')}>return</span> {'{ '}<span style={s('attribute')}>each</span>: total / people, <span style={s('attribute')}>note</span>: <span style={s('string')}>"thanks!"</span>{' }'}{'\n'}
        {'}'}
      </pre>
      <pre className="theme-sample__terminal" style={t('fg')}>
        <span style={t('blue')}>~/hamster-farm</span> <span style={t('magenta')}>main</span> <span style={t('green')}>❯</span> ls{'\n'}
        <span style={t('cyan')}>src</span>  <span style={t('yellow')}>notes.md</span>  <span style={t('red')}>old.log</span>  <span style={t('bright-black')}>.git</span>
      </pre>
    </div>
  )
}

/**
 * Under the picker: both sides of the theme as they look, the imported themes (each to remove), the theme files and
 * colours that don't read, and importing one: a VS Code theme, a Ghostty theme or an iTerm2 `.itermcolors` file.
 */
export function ThemeTools() {
  const dispatch = useRegistry().router.dispatch
  const { imported } = useThemes()
  const { light, dark, options } = useChosenThemes()
  const problems = useMemo(() => windowProblems(light, dark, options), [JSON.stringify([light, dark, options])])
  const [error, setError] = useState<string>()
  const input = useRef<HTMLInputElement>(null)
  const run = (id: string, params: Record<string, unknown>) => dispatch(id, params, { machine: APP, source: 'settings' })
  const pick = async (file: File) => {
    setError(undefined)
    try {
      const theme = importTheme(await file.text(), file.name)
      const kept = await run('app.themes.add', { theme }) as Theme
      // Imported to be used: it's chosen.
      await run('app.settings.set', { key: THEME, value: kept.id })
    } catch (e) {
      console.error(`Importing the theme ${file.name}:`, e)
      setError(`${file.name}: ${(e as Error).message}`)
    }
  }
  const remove = (theme: Theme) => {
    setError(undefined)
    run('app.themes.remove', { id: theme.id }).catch((e: Error) => {
      console.error(`Removing the theme ${theme.id}:`, e)
      setError(e.message)
    })
  }
  return (
    <div className="theme-tools">
      <div className="theme-samples"><Sample appearance="light" /><Sample appearance="dark" /></div>
      {imported.themes.map((theme) => (
        <div className="setting" key={theme.id}>
          <div className="setting__label">
            <div>{theme.name}</div>
            <div className="settings__note">Imported, {theme.appearance}</div>
          </div>
          <div className="setting__control"><Button onClick={() => remove(theme)}>Remove</Button></div>
        </div>
      ))}
      {imported.problems.map((problem) => <p key={problem.file} className="setting__error">{problem.file}: {problem.message}</p>)}
      {problems.map((problem) => <p key={problem} className="setting__error">{problem}</p>)}
      {error && <p className="setting__error">{error}</p>}
      <div className="theme-tools__import">
        <Button onClick={() => input.current?.click()}>Import theme…</Button>
        <span className="settings__note">VS Code themes, Ghostty and iTerm2 colour files.</span>
        <input ref={input} type="file" hidden onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void pick(file)
        }} />
      </div>
    </div>
  )
}
