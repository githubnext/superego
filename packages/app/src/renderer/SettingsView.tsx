// Settings, drawn generically from what each endpoint registers: the app's own settings (This app, on its pages) and a
// machine's (Machine, the one picked, on its pages; see settings/tabs.ts). Sections may name a custom component (`ui`)
// drawn below their settings; the Providers section is one. A search over them all at the side's top.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { isShared } from '@superegotools/protocol'
import type { Json, SectionInfo, SettingInfo, SettingsSnapshot } from '@superegotools/protocol'
import {
  BaseUI, BellIcon, CaretRightIcon, Dialog, Glyph, GlobeIcon, HardDrivesIcon, IdentificationBadgeIcon, KeyboardIcon, LayoutIcon, MagnifyingGlassIcon,
  machineStyle, PaletteIcon, PuzzlePieceIcon, Select, SparkleIcon, TerminalWindowIcon, XIcon,
} from '@superegotools/ui'
import { isLive, sharedOf } from './machine-state.ts'
import { MachineDot, OwnMark } from './machine-mark.tsx'
import { APP, PANE_KEEP_THREAD } from '../shared/app-settings.ts'
import { TABLET_PORTRAIT, useMedia } from './media.ts'
import type { MachineEntry } from '../shared/bridge.ts'
import { THEME } from '../shared/themes.ts'
import { useSettings, useValue } from './client.ts'
import { Contained } from './contained.tsx'
import { keyLabel } from './keys.ts'
import { useLocalState } from './local-state.ts'
import { useRegistry, styleScope } from './registry.tsx'
import { settingsEntry } from './lookups.ts'
import { Setting } from './settings/controls.tsx'
import { AllMachines, machineGlyph, Machines } from './settings/machines.tsx'
import { searchSection, searchWords } from './settings/search.ts'
import {
  ALL, APP_TABS, appTarget, MACHINE_PAGES, MACHINES, machineTarget, openTarget, pageTitle, readTarget, sectionPage, sectionTab,
  type MachinePage,
} from './settings/tabs.ts'
import { useSettingsDialog, useSelectedMachine, useSettingsTarget } from './state.tsx'
import { ThemeTools } from './themes.tsx'

/** Each page's icon, down the side. */
const ICONS: Record<string, typeof BellIcon> = {
  appearance: PaletteIcon, workspace: LayoutIcon, notifications: BellIcon, hotkeys: KeyboardIcon, general: TerminalWindowIcon,
  models: SparkleIcon, agents: IdentificationBadgeIcon, extensions: PuzzlePieceIcon, remote: GlobeIcon, machines: HardDrivesIcon,
}
/** A page's name down the side, after its icon. */
const NavLabel = ({ icon, title }: { icon: string; title: string }) => {
  const Icon = ICONS[icon]!
  return <><Icon size={15} aria-hidden className="settings__nav-icon" /><span className="settings__nav-title">{title}</span></>
}

/** A section that has something to show: a setting not hidden, or a component of its own. */
const shows = (section: SectionInfo) => Boolean(section.ui) || section.settings.some((s) => !s.hidden)

/**
 * Settings: wide, a pane beside the rail, drawn into `place` (Escape goes back; null: not yet there), its pages down the
 * side in two groups, This app and Machine (a machine picked there, on its pages), under a search; on a phone, a dialog
 * as iOS's Settings: the search and the two groups, each page opening in the sheet, ‹ Settings going back. The window
 * crossing between the two moves the open page rather than drawing it afresh: a field being edited, where it's scrolled
 * to and the focus stay as they were (see Moved), and a phone opens at that page.
 *
 * Drawn again only as what it shows changes: the machines, its own state (state.tsx's Settings context), the settings;
 * never as threads do. While it's open, every machine's settings are watched, so a page opens with them at once; a
 * machine that goes away keeps its page as it was, greyed, until it's back.
 */
export const SettingsView = memo(function SettingsView({ machines, onClose, place }: { machines: MachineEntry[]; onClose(): void; place: HTMLElement | null | 'dialog' }) {
  const pane = place !== 'dialog'
  const [kept, setTarget] = useSettingsTarget()
  const target = openTarget(kept, machines)
  const at = readTarget(target)!
  // A thread's own machine is listed while that thread (or one it started there) is shown: its models are signed in here.
  const shown = useSelectedMachine()
  const enabled = machines.filter((m) => m.state !== 'disabled' && (isShared(m) || m.id === shown))
  const editable = sharedOf(machines).filter((m) => isLive(m))
  // The Machine group's machine (or All machines) and page: the target's, or as it was last left for an app page.
  const [keptMachine, setKeptMachine] = useLocalState('settings.machine', machineTarget(enabled.find((m) => m.id === 'local')?.id ?? enabled[0]?.id ?? 'local'))
  useEffect(() => { if ('machine' in at && target !== keptMachine) setKeptMachine(target) }, [target])
  const left = readTarget(openTarget(keptMachine, machines))
  const scoped = 'machine' in at ? at : left && 'machine' in left ? left : { machine: enabled[0]?.id ?? 'local', page: 'models' as MachinePage }
  useEffect(() => {
    if (!pane) return
    // Escape that something in it took (a picker closing, a field) stays there.
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pane, onClose])

  // The search, over This app and the Machine group's machine (every one, at All machines); ⌘F goes to it.
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const searching = searchWords(query).length > 0
  const searched = scoped.machine === ALL ? editable : machines.filter((m) => m.id === scoped.machine)

  // The page open: its header, then what it has.
  const machine = 'machine' in at && at.machine !== ALL ? machines.find((m) => m.id === at.machine) : undefined
  const title = 'tab' in at ? APP_TABS.find((t) => t.tab === at.tab)!.title : 'machines' in at ? 'Machines' : pageTitle(at.page)
  const content = searching ? <SettingsSearch query={query} machines={searched} onGo={(to) => { setQuery(''); setTarget(to) }} />
    : 'machines' in at ? <><PageHeader title="Machines" /><Machines machines={sharedOf(machines)} onOpen={setTarget} /></>
    : 'tab' in at ? <AppPage tab={at.tab} title={title} />
    : at.machine === ALL ? <><PageHeader title={title} subtitle="On every connected machine" /><AllMachines machines={editable} page={at.page} /></>
    : machine ? <MachinePageView machine={machine} page={at.page} title={title} />
    : null

  // The open page, drawn once into a box of its own that the pane's panel or the phone's page holds. What it has
  // (the focus in it, how far it's scrolled) is followed as it goes: taken out of the page, as the window crosses, it
  // has neither any more.
  const [box] = useState(() => Object.assign(document.createElement('div'), { className: 'settings__box' }))
  const had = useRef<Had>({ focused: undefined, scrolled: undefined })
  // Drawn only once the box is in the page: what lays itself out as it mounts reads it there.
  const [placed, setPlaced] = useState(false)
  useEffect(() => {
    const focusIn = (event: FocusEvent) => { had.current.focused = event.target as HTMLElement }
    // Gone elsewhere in the page: not out of it with the box as it moves, when there's nowhere it went.
    const focusOut = (event: FocusEvent) => { if (event.relatedTarget instanceof Node && !box.contains(event.relatedTarget)) had.current.focused = undefined }
    // What scrolls the page is the pane's panel, or the phone's sheet: whichever holds the box.
    const scroll = (event: Event) => {
      const el = event.target
      if (el instanceof HTMLElement && el.contains(box)) had.current.scrolled = { target, top: el.scrollTop }
    }
    box.addEventListener('focusin', focusIn)
    box.addEventListener('focusout', focusOut)
    document.addEventListener('scroll', scroll, true)
    return () => { box.removeEventListener('focusin', focusIn); box.removeEventListener('focusout', focusOut); document.removeEventListener('scroll', scroll, true) }
  }, [box, target])
  const onPlaced = useCallback(() => setPlaced(true), [])
  const moved = <Moved box={box} had={had} target={target} onPlaced={onPlaced} />
  // Every machine's settings, watched while Settings is open: its page opens on them, not on Loading….
  const held = enabled.map((m) => <HeldSettings key={m.id} machine={m} />)
  // Keyed by what it shows: another machine's sections, though named as this one's, are drawn afresh.
  const page = placed && createPortal(content, box, searching ? '$search' : target)

  // On a phone: the list, or a page (opened there when Settings was asked for at one). Wide, a page is always open, so
  // a window narrowing to a phone's width shows it.
  const { atTab } = useSettingsDialog()
  const [paged, setPaged] = useState(atTab)
  if (pane && !paged) setPaged(true)
  useEffect(() => {
    // ⌘F: the search, wherever the focus is (a phone's search is on its list).
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'f' || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return
      event.preventDefault()
      event.stopPropagation()
      if (!pane) setPaged(false)
      requestAnimationFrame(() => { search.current?.focus(); search.current?.select() })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [pane])
  const searchField = <SearchField ref={search} query={query} onQuery={setQuery} />
  // The machine picked for the Machine group: picking one opens its page, the one the group was on.
  const picker = enabled.length > 0 && (
    <MachinePicker machines={enabled} all={enabled.length > 1 || scoped.machine === ALL} value={scoped.machine}
      onPick={(id) => setTarget(machineTarget(id, scoped.page))} />
  )

  if (!pane) {
    const open = (to: string) => { had.current.scrolled = undefined; setTarget(to); setPaged(true) }
    const row = (to: string, icon: string, title: string) => (
      <button key={to} type="button" className="settings__row" onClick={() => open(to)}>
        <span className="settings__row-label"><NavLabel icon={icon} title={title} /></span><CaretRightIcon size={14} weight="bold" aria-hidden />
      </button>
    )
    return (
      <>
        {page}
        {held}
        <Dialog title={paged ? title : 'Settings'} size="large" flush onClose={onClose} className="settings settings--list" initialFocus={() => had.current.focused}
          {...(paged ? { back: { label: 'Settings', onBack: () => setPaged(false) } } : {})}>
          {paged
            ? <div key={target} className="settings__content">{moved}</div>
            : (
              <nav className="settings__groups" aria-label="Settings">
                {searchField}
                {searching ? <div className="settings__content">{moved}</div> : <>
                  <div className="settings__cluster">
                    <div className="settings__group-title">This app</div>
                    <div className="settings__group">{APP_TABS.map((t) => row(appTarget(t.tab), t.tab, t.title))}</div>
                  </div>
                  <div className="settings__cluster">
                    <div className="settings__group-title">Machine</div>
                    <div className="settings__group">
                      {picker && <div className="settings__row settings__row--picker">{picker}</div>}
                      {MACHINE_PAGES.map((p) => row(machineTarget(scoped.machine, p.page), p.page, p.title))}
                      {row(MACHINES, 'machines', 'Manage machines…')}
                    </div>
                  </div>
                </>}
              </nav>
            )}
        </Dialog>
      </>
    )
  }
  // Wide, the pages down the side, where the arrow keys follow; the search over them. A panel of its own for each page
  // (keyed), so one opens at its top, not scrolled as the last was.
  return (
    <>
      {page}
      {held}
      {place && createPortal(
        <section className={`settings settings--pane ${searching ? 'is-searching' : ''}`} aria-label="Settings">
          <BaseUI.Tabs.Root className="settings__body" orientation="vertical" value={target} onValueChange={(value: string) => { setQuery(''); setTarget(value) }}>
            <div className="settings__side">
              {searchField}
              <BaseUI.Tabs.List className="settings__nav" render={<nav />}>
                <div className="settings__group-title" role="presentation">This app</div>
                {APP_TABS.map((t) => <BaseUI.Tabs.Tab key={t.tab} value={appTarget(t.tab)}><NavLabel icon={t.tab} title={t.title} /></BaseUI.Tabs.Tab>)}
                <div className="settings__group-title" role="presentation">Machine</div>
                {/* Its own keys: the arrows choose a machine there, not a page. */}
                {picker && <div className="settings__picker" onKeyDown={(e) => e.stopPropagation()}>{picker}</div>}
                {MACHINE_PAGES.map((p) => <BaseUI.Tabs.Tab key={p.page} value={machineTarget(scoped.machine, p.page)}><NavLabel icon={p.page} title={p.title} /></BaseUI.Tabs.Tab>)}
                <BaseUI.Tabs.Tab value={MACHINES} className="settings__manage"><NavLabel icon="machines" title="Manage machines…" /></BaseUI.Tabs.Tab>
              </BaseUI.Tabs.List>
            </div>
            <BaseUI.Tabs.Panel key={target} value={target} className="settings__content">{moved}</BaseUI.Tabs.Panel>
          </BaseUI.Tabs.Root>
        </section>,
        place,
      )}
    </>
  )
})

/** A machine's settings, watched while it's connected (and kept as they were while it isn't). */
function HeldSettings({ machine }: { machine: MachineEntry }) {
  useSettings(machine.id, isLive(machine))
  return null
}

/** Settings' search: Escape empties it (and, empty, goes on to close Settings). */
const SearchField = memo(function SearchField({ ref, query, onQuery }: { ref: RefObject<HTMLInputElement | null>; query: string; onQuery(query: string): void }) {
  const mod = keyLabel('mod+f')
  return (
    <div className="settings__search">
      <MagnifyingGlassIcon size={13} aria-hidden className="settings__search-icon" />
      <input ref={ref} type="search" className="superego-field settings__search-field" placeholder="Search" aria-label={`Search settings (${mod})`}
        value={query} spellCheck={false} autoComplete="off" onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.preventDefault(); e.stopPropagation(); onQuery('') } }} />
      {query ? <button type="button" className="settings__search-clear" aria-label="Clear search" onClick={() => { onQuery(''); ref.current?.focus() }}><XIcon size={11} weight="bold" aria-hidden /></button>
        : <kbd className="settings__search-key" aria-hidden>{mod}</kbd>}
    </div>
  )
})

/** The Machine group's machine: one of those switched on, or All machines (`all`) when there's more than one. */
function MachinePicker({ machines, all, value, onPick }: { machines: MachineEntry[]; all: boolean; value: string; onPick(id: string): void }) {
  const picked = machines.find((m) => m.id === value)
  const options = [...machines.map((m) => ({ value: m.id, label: m.label })), ...(all ? [{ value: ALL, label: 'All machines' }] : [])]
  return (
    <span className="settings__machine">
      <span className="settings__machine-mark" aria-hidden>{picked ? <MachineState machine={picked} /> : <HardDrivesIcon size={13} />}</span>
      <Select aria-label="Machine" options={options} value={value} onChange={(id) => { if (id) onPick(id) }} />
    </span>
  )
}

/** A machine as its colour's dot (a moon asleep; its kind's icon where it's a thread's own), or its state's glyph when it's other than connected. */
function MachineState({ machine }: { machine: MachineEntry }) {
  if (machine.thread !== undefined) return <OwnMark machine={machine} />
  if (machine.state === 'asleep') return <MachineDot machine={machine} />
  return isLive(machine)
    ? <span className="settings__machine-dot" style={machineStyle(machine.colour)} />
    : <span className="settings__machine-state" style={machineStyle(machine.colour)}><Glyph shape={machineGlyph(machine.state)} /></span>
}

/** A page's head: what it is and, for a machine's, where. */
function PageHeader({ title, subtitle }: { title: string; subtitle?: ReactNode }) {
  return (
    <header className="settings__page-head">
      <h1>{title}</h1>
      {subtitle && <p className="settings__page-sub">{subtitle}</p>}
    </header>
  )
}

/** An app page: the app's sections on it. */
function AppPage({ tab, title }: { tab: SectionInfo['tab']; title: string }) {
  const snapshot = useSettings(APP, true)
  const sections = snapshot?.sections.filter((s) => sectionTab(s) === tab && shows(s))
  return (
    <>
      <PageHeader title={title} subtitle="This app" />
      {!snapshot ? <p className="settings__note">Loading…</p>
        // Its heading goes where the page already says it (Appearance on Appearance).
        : sections!.map((section) => <Section key={section.id} machine={undefined} section={section} values={snapshot.values} heading={section.title !== title} />)}
    </>
  )
}

/**
 * A machine's page: its sections on it. A machine gone away (connecting again, offline) shows its settings as last
 * heard, greyed and out of reach, with a word on why: its page stays as it was, scrolled where it was, rather than giving
 * way to a line and back.
 */
function MachinePageView({ machine, page, title }: { machine: MachineEntry; page: MachinePage; title: string }) {
  const connected = isLive(machine)
  const snapshot = useSettings(machine.id, connected)
  const stale = !connected
  const sections = snapshot?.sections.filter((s) => sectionPage(s) === page && shows(s))
  return (
    <>
      <PageHeader title={title} subtitle={<><MachineState machine={machine} />On {machine.label}</>} />
      {!sections ? <p className="settings__note">{stale ? `${machine.label} is ${machine.state}. Its settings live on it, so they show once it is back.` : 'Loading…'}</p> : <>
        {stale && <p className="settings__note settings__stale" role="status">{machine.label} is {machine.state}: its settings as they were, to change once it’s back.</p>}
        {sections.length === 0 && <p className="settings__note">Nothing here on {machine.label}.</p>}
        {sections.map((section) => (
          <Section key={section.id} machine={machine} section={section} values={snapshot!.values} heading={section.title !== title} />
        ))}
      </>}
    </>
  )
}

/**
 * What a search finds: the app's settings and `machines`' (the Machine group's), by page, each page's name taking you
 * there (`onGo`, its target). A section found by its name (or its page's) shows whole; else only the settings found.
 * Each endpoint's from its own settings, as held (so found at once); nothing found anywhere, a word saying so.
 */
function SettingsSearch({ query, machines, onGo }: { query: string; machines: MachineEntry[]; onGo(target: string): void }) {
  const words = searchWords(query)
  return (
    <div className="settings__results">
      <PageHeader title="Search" subtitle={machines.length === 1 ? `This app and ${machines[0]!.label}` : 'This app and every connected machine'} />
      <AppFound words={words} onGo={onGo} />
      {machines.map((m) => <MachineFound key={m.id} machine={m} words={words} onGo={onGo} />)}
      <p className="settings__note settings__empty">Nothing matches “{query.trim()}”.</p>
    </div>
  )
}

function AppFound({ words, onGo }: { words: string[]; onGo(target: string): void }) {
  const snapshot = useSettings(APP, true)
  if (!snapshot) return null
  return APP_TABS.map((t) => (
    <Found key={t.tab} where={t.title} title={t.title} target={appTarget(t.tab)} onGo={onGo} machine={undefined} values={snapshot.values}
      sections={snapshot.sections.filter((s) => sectionTab(s) === t.tab && shows(s)).flatMap((s) => searchSection(s, words, t.title) ?? [])} />
  ))
}

function MachineFound({ machine, words, onGo }: { machine: MachineEntry; words: string[]; onGo(target: string): void }) {
  const snapshot = useSettings(machine.id, isLive(machine))
  if (!snapshot) return null
  return MACHINE_PAGES.map((p) => (
    <Found key={p.page} where={<>{p.title} <span className="settings__found-machine">· {machine.label}</span></>} title={p.title} target={machineTarget(machine.id, p.page)}
      onGo={onGo} machine={machine} values={snapshot.values}
      sections={snapshot.sections.filter((s) => sectionPage(s) === p.page && shows(s)).flatMap((s) => searchSection(s, words, p.title) ?? [])} />
  ))
}

/** A page's sections found, under the page's name (`where`), which goes there. */
function Found({ where, title, target, onGo, machine, values, sections }: {
  where: ReactNode; title: string; target: string; onGo(target: string): void; machine: MachineEntry | undefined; values: SettingsSnapshot['values']; sections: SectionInfo[]
}) {
  if (!sections.length) return null
  return (
    <div className="settings__found">
      <button type="button" className="settings__found-where" onClick={() => onGo(target)}>{where}<CaretRightIcon size={11} weight="bold" aria-hidden /></button>
      {sections.map((section) => (
        <Section key={section.id} machine={machine} section={section} values={values} heading={section.title !== title} />
      ))}
    </div>
  )
}

/** What Settings' box has: the focus in it, if any, and how far the page it showed (`target`) is scrolled. */
type Had = { focused: HTMLElement | undefined; scrolled: { target: string; top: number } | undefined }

/**
 * Where Settings' `box` goes: put in as this mounts, with the focus and the scroll it `had` where it was, when it
 * shows the same page (`target`); another opens at its top.
 */
function Moved({ box, had, target, onPlaced }: { box: HTMLElement; had: RefObject<Had>; target: string; onPlaced(): void }) {
  const at = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    at.current!.append(box)
    onPlaced()
    const { focused, scrolled } = had.current
    if (scrolled?.target === target) scroller(at.current!)?.scrollTo({ top: scrolled.top })
    if (focused && box.contains(focused) && document.activeElement !== focused) {
      focused.focus({ preventScroll: true })
      focused.scrollIntoView({ block: 'nearest' })
    }
  }, [box])
  return <div ref={at} className="settings__place" />
}

/** What scrolls `el`: the closest box around it that may scroll and has more than it shows. */
function scroller(el: HTMLElement): HTMLElement | undefined {
  for (let at = el.parentElement; at; at = at.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight) return at
  }
}

type SectionProps = { machine: MachineEntry | undefined; section: SectionInfo; values: SettingsSnapshot['values']; heading: boolean }

/**
 * A section of settings, its machine's (none: the app's), drawn again only as it changes: its section (kept the same
 * where a new snapshot didn't change it, see client.ts's useSettings), its settings' values, its machine's connection.
 * Greyed and out of reach while its machine is away. Its settings on a card, its own component under them.
 */
const Section = memo(function Section({ machine, section, values, heading }: SectionProps) {
  const target = machine?.id ?? APP
  const stale = machine !== undefined && !isLive(machine)
  const registry = useRegistry()
  const custom = section.ui ? settingsEntry(registry, section.ui, target) : undefined
  const Custom = custom?.component
  // Drawn from a live value: that's its data, kept current (and as last heard while it's drawn again).
  const live = useValue<Json>(section.value ? machine : undefined, section.value ?? '')
  const given = useMemo(() => section.value && live != null ? { ...section, data: live } : section, [section, live])
  const portrait = useMedia(TABLET_PORTRAIT)
  const valueOf = (key: string) => values[key] ?? (target === APP && key === PANE_KEEP_THREAD ? !portrait : null)
  const shown = section.settings.filter((s) => !s.hidden)
  return (
    <section className={`settings-section ${stale ? 'is-stale' : ''}`} inert={stale} data-section={section.id}>
      {heading && <h2>{section.title}</h2>}
      {section.description && <p className="settings__note">{section.description}</p>}
      {shown.length > 0 && (
        <div className="settings-card">
          {shown.map((setting) => <SectionSetting key={setting.key} target={target} setting={setting} value={valueOf(setting.key)} />)}
        </div>
      )}
      {Custom && <Contained name={section.ui!} scope={styleScope(custom!.owner)}><Custom target={target} section={given} /></Contained>}
    </section>
  )
}, (a, b) => a.section === b.section && a.heading === b.heading
  && a.machine?.id === b.machine?.id && a.machine?.state === b.machine?.state
  && a.section.settings.every((s) => Object.is(a.values[s.key], b.values[s.key])))

/** One of a section's settings, changed where it lives (`target`'s): its `apply` the same while it is, so it draws once. */
function SectionSetting({ target, setting, value }: { target: string; setting: SettingInfo; value: Json }) {
  const dispatch = useRegistry().router.dispatch
  const apply = useCallback((next: Json) => dispatch(setting.type === 'secret' ? 'secrets.set' : target === APP ? 'app.settings.set' : 'settings.set', { key: setting.key, value: next }, { machine: target, source: 'settings' }),
    [dispatch, setting.type, setting.key, target])
  return (
    <>
      <Setting setting={setting} value={value} apply={apply} />
      {/* Under the theme's picker: both its sides as they look, and importing. */}
      {target === APP && setting.key === THEME && <ThemeTools />}
    </>
  )
}
