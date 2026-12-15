// The app's own settings, the ones about this client rather than any machine: how it looks, its shortcuts and layout,
// and on the desktop, how it sits there. Declared here once, for the desktop's main process (main/start.ts) and a
// browser's page (renderer/web-bridge.ts) alike; the window's extensions declare theirs beside them. They are served under the reserved machine id `APP` with the same settings methods a daemon answers.
import type { AppConfig, Json } from '@superegotools/protocol'
import type { SettingSpec, SettingsRegistry } from '@superegotools/settings'
import { NOTIFICATION_SETTINGS } from './notifications.ts'
import { keyLabel } from './shortcuts.ts'
import { THEME_SETTINGS, type ImportedThemes, type ThemeStore } from './themes.ts'

/** The machine id the app's own endpoint answers under: its settings, its actions, the desktop's methods. */
export const APP = 'app'

/** Shortcuts the user changed, by action id (`null`: none); see shared/shortcuts.ts. */
export const KEYMAP = 'app.keys'
export const INTERFACE_FONT = 'app.font.interface'
export const TEXT_SIZE = 'app.font.size'
export const MONO_FONT = 'app.font.mono'
export const THREAD_DETAIL = 'app.thread.detail'
export type ThreadDetail = 'quiet' | 'standard' | 'detailed'
/** Where the window's views go, as the user changed it; see shared/layout.ts. */
export const LAYOUT = 'app.layout'
/**
 * How a thread's panes are laid out beside it (see renderer/panes.tsx): `scroll`, a column each, the row scrolling past
 * the window's edge; `stack`, one column they share, one shown at a time. The pane strip's switch and an action change it.
 */
export const PANE_LAYOUT = 'app.panes.layout'
export type PaneLayout = 'scroll' | 'stack'
/** Scrolled, whether the thread's column stays at the left while its panes scroll beside it; on unless turned off. */
export const PANE_KEEP_THREAD = 'app.panes.keepThread'
/** Whether the room beside a thread with no pane open shows as a mat, where a pane would open (renderer/pane-mat.tsx); on unless turned off. */
export const PANE_MAT = 'app.panes.mat'
/** Whether long lines wrap in the kit's diffs (renderer/diffs), in every pane that draws them; off unless turned on. */
export const DIFF_WRAP = 'app.diffs.wrap'
/**
 * Whether long lines wrap in a message's code blocks (renderer/Markdown.tsx): code's (a language named) off unless
 * turned on; text's (plain text, Markdown, or no language named) on unless turned off. A block's own toggle flips the
 * one for its kind.
 */
export const CODE_WRAP = 'app.code.wrap'
export const TEXT_WRAP = 'app.code.wrapText'
/**
 * Whether a file open to edit (renderer/file-editor.tsx) saves as you type; on unless turned off. Off, its edits wait in
 * the pane (and the window, renderer/unsaved-files.tsx) until saved, and leaving them asks.
 */
export const FILE_AUTOSAVE = 'app.files.autoSave'
/** The desktop's: Superego in the menu bar, and the Dock icon hidden. */
export const MENU_BAR = 'app.menuBar'
export const HIDE_DOCK = 'app.hideDock'

/** Text sizes (Settings → Appearance), smallest first: each a step of 1px on the interface's 13px. */
export const TEXT_SIZES = ['xs', 'sm', 'base', 'lg', 'xl'] as const
/** How much a text size scales every size of text (--superego-text-size, times the device's); 1 for an unknown one. */
export const textScale = (size: unknown) => {
  const step = TEXT_SIZES.indexOf(size as (typeof TEXT_SIZES)[number])
  return step < 0 ? 1 : (11 + step) / 13
}

/**
 * Where the window's views go (see shared/layout.ts): edited as text (layout.json, see main/layout-file.ts; in a
 * browser, in the window) and from the views' own menus. In Settings, the way to both and back to the defaults, which
 * no layout can take away.
 */
export const LAYOUT_SETTING = {
  key: LAYOUT, title: 'Layout', default: {}, description: 'Where views go. Each view\'s menu moves it too.', type: { type: 'layout' },
} as const satisfies SettingSpec

export const PANE_LAYOUT_SETTING: SettingSpec = {
  key: PANE_LAYOUT, title: 'Panes', default: 'scroll',
  type: { type: 'choice', options: [
    { value: 'scroll', label: 'Scroll', description: 'Panes sit side by side and scroll horizontally.' },
    { value: 'stack', label: 'Stack', description: 'Panes share one column with tabs at the top.' },
  ] },
}

/** The section whose data says why the retired settings couldn't be taken out (`{ problem }`), if they couldn't. */
export const RETIRED_SETTINGS = 'retired'

/**
 * Settings no longer kept, taken out of what's stored once, as the app's settings are first registered: `app.rail` (the
 * rail's tabs), `app.sort` and `app.sort.group` (the Threads sidebar's order), all gone with the one sidebar; and
 * `projects-sidebar.pins`, the projects the Projects sidebar had pinned, copied to `projects.pins` (the core's) unless
 * that has some already. None: nothing to do.
 */
export function retiredAppSettings(values: Readonly<Record<string, Json>>): Record<string, Json> | undefined {
  const OLD_PINS = 'projects-sidebar.pins'
  const PINS = 'projects.pins'
  const gone = ['app.rail', 'app.sort', 'app.sort.group', OLD_PINS]
  if (!gone.some((key) => key in values)) return undefined
  const next: Record<string, Json> = {}
  for (const [key, value] of Object.entries(values)) if (!gone.includes(key)) next[key] = value
  const old = values[OLD_PINS]
  const pins = values[PINS]
  if (Array.isArray(old) && old.length && !(Array.isArray(pins) && pins.length)) next[PINS] = old
  return next
}

/**
 * Register the app's own sections in `settings`: Appearance, Workspace, Shortcuts and Notifications (each on a page of
 * Settings of its own) everywhere; on the desktop (`desktop`, with its platform), Menu bar (Tray off macOS) too, by Notifications. `themes`: where imported themes are kept, listed as Appearance's data (none: no imports).
 */
export function registerAppSettings(settings: SettingsRegistry, { desktop, themes }: { desktop?: { app: AppConfig; platform: string; wslg?: boolean }; themes?: ThemeStore } = {}) {
  // A failure leaves the old values where they were, read by nothing (the pins not yet copied): tried again as the app
  // next starts, and said in the windows meanwhile (its section's data, RETIRED_SETTINGS).
  let retiring: string | undefined
  void settings.migrate(retiredAppSettings).catch((error: unknown) => {
    console.error('App settings: taking out the retired ones (app.rail, app.sort, the Projects sidebar\'s pins) failed; tried again next start:', error)
    retiring = error instanceof Error ? error.message : String(error)
    settings.invalidate()
  })
  settings.register({ id: RETIRED_SETTINGS, title: 'Retired settings', settings: [], data: (): Json => (retiring ? { problem: retiring } : {}) })
  settings.register({
    id: 'appearance', title: 'Appearance', order: 50, tab: 'appearance',
    data: async () => (themes ? await themes.list() : { themes: [], problems: [] }) satisfies ImportedThemes as unknown as Json,
    settings: [
      ...THEME_SETTINGS,
      { key: INTERFACE_FONT, title: 'Interface font', default: null, type: { type: 'font', nullLabel: 'System' } },
      {
        key: TEXT_SIZE, title: 'Text size', default: 'base',
        type: { type: 'choice', slider: true, options: TEXT_SIZES.map((value) => ({ value, label: value })) },
      },
      {
        key: MONO_FONT, title: 'Monospace font', default: null, description: 'Code, tool output and paths.',
        type: { type: 'font', monospace: true, nullLabel: 'System monospace' },
      },
      {
        key: THREAD_DETAIL, title: 'Thread detail', default: 'standard',
        type: { type: 'choice', options: [
          { value: 'quiet', label: 'Quiet', description: 'Work and routine processes fold into one summary.' },
          { value: 'standard', label: 'Standard', description: 'Tasks fold separately. Processes stay visible.' },
          { value: 'detailed', label: 'Detailed', description: 'Tasks open to show each step.' },
        ] },
      },
    ],
  })
  settings.register({
    id: 'workspace', title: 'Workspace', order: 51, tab: 'workspace',
    settings: [
      PANE_LAYOUT_SETTING,
      {
        key: PANE_KEEP_THREAD, title: 'Keep thread in view', default: true,
        type: { type: 'boolean' }, hidden: () => settings.get(PANE_LAYOUT) === 'stack',
      },
      { key: PANE_MAT, title: 'Mat beside a thread', default: true, description: 'Where panes open, while none is.', type: { type: 'boolean' } },
      { key: DIFF_WRAP, title: 'Wrap lines in diffs', default: false, type: { type: 'boolean' } },
      { key: CODE_WRAP, title: 'Wrap lines in code blocks', default: false, type: { type: 'boolean' } },
      { key: TEXT_WRAP, title: 'Wrap lines in text blocks', default: true, description: 'Blocks of plain text or Markdown, or with no language.', type: { type: 'boolean' } },
      { key: FILE_AUTOSAVE, title: 'Auto-save files', default: true, type: { type: 'boolean' } },
      LAYOUT_SETTING,
    ],
  })
  settings.register({
    id: 'hotkeys', title: 'Shortcuts', order: 65, tab: 'hotkeys',
    settings: [{
      key: KEYMAP, title: 'Shortcuts', default: {},
      description: `Every action that runs without asking for more. Click a shortcut and press new keys; ${keyLabel('backspace')} removes it, Esc keeps it.`,
      type: { type: 'keymap' },
    }],
  })
  settings.register(NOTIFICATION_SETTINGS)
  if (!desktop) return
  const { app, platform, wslg } = desktop
  const mac = platform === 'darwin'
  // Linux's desktops may have no tray at all (GNOME without an extension): there it's off until chosen, and closing the
  // windows quits where no tray shows (main/desktop.ts). Under WSLg there's never one: it can't be chosen.
  settings.register({
    id: 'menu-bar', title: mac ? 'Menu bar' : 'Tray', order: 70, tab: 'notifications',
    description: 'Agents run in the background either way; quitting the app never stops them.',
    settings: [
      {
        key: MENU_BAR, title: mac ? 'Show in menu bar' : 'Show in tray', default: platform !== 'linux',
        description: mac
          ? `${app.glyph ?? app.name} in the menu bar while ${app.name} runs, with the threads that need you. Closing the windows (or ${keyLabel('mod+q')}) leaves it there.`
          : `${app.name} in the tray while it runs, with the threads that need you. Where your desktop has a tray, closing the windows (or ${keyLabel('mod+q')}) leaves it running there.`,
        type: { type: 'boolean' },
        ...(wslg ? { disabled: () => 'Windows doesn’t show the tray icons of Linux apps.' } : {}),
      },
      {
        key: HIDE_DOCK, title: 'Hide Dock icon', default: false,
        description: 'Live in the menu bar only.',
        type: { type: 'boolean' },
        hidden: () => !mac,
        disabled: () => settings.get<boolean>(MENU_BAR) ? undefined : `Needs “Show in menu bar”, or ${app.name} could not be reached.`,
      },
    ],
  })
}
