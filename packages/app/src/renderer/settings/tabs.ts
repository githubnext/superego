// Settings' pages, in two groups down its side. This app: Appearance, Workspace, Notifications, Shortcuts and App & CLI,
// each with the app's sections that name it (`tab`; App & CLI those that name none). Machine: the machine picked (or
// All machines) on four pages, Models & Providers, Agents & Profiles, Extensions & MCP and Remote & Access, each with
// the machine's sections of its own (by their ids: any other is an extension's, on Extensions & MCP), then Machines.
// Which page shows is its target, kept for the window (state.tsx's `useSettingsTarget`), and set by whatever opens
// Settings somewhere in particular (`useShell`).
import type { AppSettingsTab, SectionInfo } from '@superegotools/protocol'

/** This app's pages, in their order. */
export const APP_TABS: { tab: AppSettingsTab; title: string }[] = [
  { tab: 'appearance', title: 'Appearance' },
  { tab: 'workspace', title: 'Workspace' },
  { tab: 'notifications', title: 'Notifications' },
  { tab: 'hotkeys', title: 'Shortcuts' },
  { tab: 'general', title: 'App & CLI' },
]
/** An app page's target. */
export const appTarget = (tab: AppSettingsTab) => `$${tab}`
/** Where Settings opens first. */
export const FIRST = appTarget('appearance')
export const MACHINES = '$machines'
/** Every connected machine at once, as a machine of the Machine group. */
export const ALL = '$all'

/** The app page a target is, if it's one. */
export const appTab = (target: string) => APP_TABS.find((t) => appTarget(t.tab) === target)?.tab
/** The app page a section of the app's shows on: the one it names, or App & CLI. */
export const sectionTab = (section: Pick<SectionInfo, 'tab'>): AppSettingsTab => APP_TABS.find((t) => t.tab === section.tab)?.tab ?? 'general'

export type MachinePage = 'models' | 'agents' | 'extensions' | 'remote'
/** A machine's pages, in their order, with the ids of the sections each has; Extensions & MCP has any other. */
export const MACHINE_PAGES: { page: MachinePage; title: string; sections: string[] }[] = [
  { page: 'models', title: 'Models & Providers', sections: ['model', 'model.favourites', 'canvas', 'providers'] },
  { page: 'agents', title: 'Agents & Profiles', sections: ['profiles', 'lead', 'claude-agent', 'antigravity-agent', 'outside'] },
  { page: 'extensions', title: 'Extensions & MCP', sections: ['extensions', 'mcp-servers', 'github', 'schedules'] },
  { page: 'remote', title: 'Remote & Access', sections: ['web', 'clients', 'machine', 'storage'] },
]
/** The machine page a machine's section shows on. */
export const sectionPage = (section: Pick<SectionInfo, 'id'>): MachinePage =>
  MACHINE_PAGES.find((p) => p.sections.includes(section.id))?.page ?? 'extensions'
export const pageTitle = (page: MachinePage) => MACHINE_PAGES.find((p) => p.page === page)!.title

/** A machine's page (or All machines', `ALL`) as a target: `<machine>#<page>`. The machine's id alone is its first page. */
export const machineTarget = (machine: string, page: MachinePage = 'models') => `${machine}#${page}`

export type Target = { tab: AppSettingsTab } | { machines: true } | { machine: string; page: MachinePage }

/** What a target shows; undefined for one that isn't any. */
export function readTarget(target: string): Target | undefined {
  const tab = appTab(target)
  if (tab) return { tab }
  if (target === MACHINES) return { machines: true }
  const [machine = '', page, ...rest] = target.split('#')
  const known = MACHINE_PAGES.find((p) => p.page === page)?.page
  // `$` starts the app's own targets: no machine's id does.
  if (!machine || rest.length || (machine.startsWith('$') && machine !== ALL) || (page !== undefined && !known)) return undefined
  return { machine, page: known ?? 'models' }
}

/**
 * The page a kept target opens, as its own target: itself, a machine's id alone its first page (as Settings kept it
 * before machines had pages, and as links to a machine's Providers name it), or Appearance for one that's gone (a
 * machine removed since) or from before the app's settings had pages (all of them on one, under the old single id).
 */
export function openTarget(kept: string, machines: { id: string }[]): string {
  const at = readTarget(kept)
  if (!at) return FIRST
  if ('tab' in at || 'machines' in at) return kept
  return at.machine === ALL || machines.some((m) => m.id === at.machine) ? machineTarget(at.machine, at.page) : FIRST
}
