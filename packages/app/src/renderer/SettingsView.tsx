// Settings, drawn generically from what each endpoint registers: the app's own settings (on its three tabs, see
// settings/tabs.ts) and every machine's. Sections may name a custom component (`ui`) drawn below their settings; the
// Providers section is one.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { Json, SectionInfo, SettingInfo, SettingsSnapshot } from '@superego/protocol'
import { BaseUI, CaretRightIcon, Dialog, Glyph } from '@superego/ui'
import { APP } from '../shared/app-settings.ts'
import type { MachineEntry } from '../shared/bridge.ts'
import { THEME } from '../shared/themes.ts'
import { useSettings, useValue } from './client.ts'
import { Contained } from './contained.tsx'
import { useRegistry } from './registry.tsx'
import { settingsEntry } from './lookups.ts'
import { Setting } from './settings/controls.tsx'
import { AllMachines, machineGlyph, Machines } from './settings/machines.tsx'
import { ALL, APP_TABS, appTab, appTarget, MACHINES, openTarget, sectionTab } from './settings/tabs.ts'
import { useSettingsDialog, useSettingsTarget } from './state.tsx'
import { ThemeTools } from './themes.tsx'

/**
 * Settings: wide, a pane beside the rail, drawn into `place` (Escape goes back; null: not yet there), its tabs down the
 * side; on a phone, a dialog as iOS's Settings: a list of its tabs, each opening its page in the sheet, ‹ Settings going
 * back. The window crossing between the two moves the open tab's page rather than drawing it afresh: a field being
 * edited, where it's scrolled to and the focus stay as they were (see Moved), and a phone opens at that page.
 *
 * Drawn again only as what it shows changes: the machines, its own state (state.tsx's Settings context), the settings;
 * never as threads do. While it's open, every machine's settings are watched, so a tab opens with them at once; a
 * machine that goes away keeps its page as it was, greyed, until it's back.
 */
export const SettingsView = memo(function SettingsView({ machines, onClose, place }: { machines: MachineEntry[]; onClose(): void; place: HTMLElement | null | 'dialog' }) {
  const pane = place !== 'dialog'
  const [kept, setTarget] = useSettingsTarget()
  const target = openTarget(kept, machines)
  const tab = appTab(target)
  const machine = machines.find((m) => m.id === target)
  const endpoint = tab ? APP : target
  const connected = Boolean(tab) || machine?.state === 'connected'
  const snapshot = useSettings(endpoint, target !== MACHINES && target !== ALL && connected)
  const enabled = machines.filter((m) => m.state !== 'disabled')
  const editable = machines.filter((m) => m.state === 'connected')
  useEffect(() => {
    if (!pane) return
    // Escape that something in it took (a picker closing, a field) stays there.
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pane, onClose])
  // An app tab shows the app's sections under it; a machine's, all of its own. A section shows when it has something
  // to: a setting not hidden, or a component of its own.
  const sections = snapshot?.sections
    .filter((section) => !tab || sectionTab(section) === tab)
    .filter((section) => section.ui || section.settings.some((s) => !s.hidden))
  const tabTitle = APP_TABS.find((t) => t.tab === tab)?.title

  // A machine gone away (connecting again, offline) shows its settings as last heard, greyed and out of reach, with a
  // word on why: its page stays as it was, scrolled where it was, rather than giving way to a line and back.
  const stale = !connected
  const content = target === MACHINES ? <Machines machines={machines} onOpen={setTarget} />
    : target === ALL ? <AllMachines machines={editable} />
    : !sections ? <p className="settings__note">{stale ? `${machine?.label} is ${machine?.state}. Its settings live on it, so they show once it is back.` : 'Loading…'}</p>
    : (
      <>
        {stale && <p className="settings__note settings__stale" role="status">{machine?.label} is {machine?.state}: its settings as they were, to change once it’s back.</p>}
        {sections.map((section) => (
          // Its heading goes where the tab already says it (Appearance under Appearance).
          <Section key={section.id} machine={machine} target={endpoint} section={section} values={snapshot!.values} heading={section.title !== tabTitle} stale={stale} />
        ))}
      </>
    )

  // The open tab's page, drawn once into a box of its own that the pane's panel or the phone's page holds. What it has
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
  // Every machine's settings, watched while Settings is open: its tab opens on them, not on Loading….
  const held = enabled.map((m) => <HeldSettings key={m.id} machine={m} />)
  // Keyed by what it shows: another machine's sections, though named as this one's, are drawn afresh.
  const page = placed && createPortal(content, box, target)

  // On a phone: the list, or a tab's page (opened there when Settings was asked for at one). Wide, a tab is always
  // open, so a window narrowing to a phone's width shows its page.
  const { atTab } = useSettingsDialog()
  const [paged, setPaged] = useState(atTab)
  if (pane && !paged) setPaged(true)
  if (!pane) {
    const open = (to: string) => { had.current.scrolled = undefined; setTarget(to); setPaged(true) }
    const row = (to: string, label: ReactNode) => (
      <button key={to} type="button" className="settings__row" onClick={() => open(to)}>
        <span className="settings__row-label">{label}</span><CaretRightIcon size={14} weight="bold" aria-hidden />
      </button>
    )
    const title = tabTitle ?? (target === MACHINES ? 'Machines' : target === ALL ? 'All machines' : machine?.label ?? 'Settings')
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
                <div className="settings__group">{APP_TABS.map((t) => row(appTarget(t.tab), t.title))}</div>
                <div className="settings__group">
                  {row(MACHINES, 'Machines')}
                  {enabled.length > 1 && row(ALL, 'All machines')}
                  {enabled.map((m) => row(m.id, <><Glyph shape={machineGlyph(m.state)} /> {m.label}</>))}
                </div>
              </nav>
            )}
        </Dialog>
      </>
    )
  }
  // Wide, its tabs down the side, where the arrow keys follow. A panel of its own for each tab (keyed), so one opens at
  // its top, not scrolled as the last was.
  return (
    <>
      {page}
      {held}
      {place && createPortal(
        <section className="settings settings--pane" aria-label="Settings">
          <BaseUI.Tabs.Root className="settings__body" orientation="vertical" value={target} onValueChange={(value: string) => setTarget(value)}>
            <BaseUI.Tabs.List className="settings__nav" render={<nav />}>
              {APP_TABS.map((t) => <BaseUI.Tabs.Tab key={t.tab} value={appTarget(t.tab)}>{t.title}</BaseUI.Tabs.Tab>)}
              <BaseUI.Tabs.Tab value={MACHINES}>Machines</BaseUI.Tabs.Tab>
              {/* Whenever there's more than one machine to have: not in and out as one reconnects. */}
              {enabled.length > 1 && <BaseUI.Tabs.Tab value={ALL}>All machines</BaseUI.Tabs.Tab>}
              {enabled.map((m) => (
                <BaseUI.Tabs.Tab key={m.id} value={m.id} className="settings__nav-machine">
                  <Glyph shape={machineGlyph(m.state)} /> {m.label}
                </BaseUI.Tabs.Tab>
              ))}
            </BaseUI.Tabs.List>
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
  useSettings(machine.id, machine.state === 'connected')
  return null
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

type SectionProps = { machine: MachineEntry | undefined; target: string; section: SectionInfo; values: SettingsSnapshot['values']; heading: boolean; stale: boolean }

/**
 * A section of settings, drawn again only as it changes: its section (kept the same where a new snapshot didn't change
 * it, see client.ts's useSettings), its settings' values, its machine's connection. Greyed and out of reach while
 * `stale` (its machine gone away).
 */
const Section = memo(function Section({ machine, target, section, values, heading, stale }: SectionProps) {
  const registry = useRegistry()
  const custom = section.ui ? settingsEntry(registry, section.ui, target) : undefined
  const Custom = custom?.component
  // Drawn from a live value: that's its data, kept current (and as last heard while it's drawn again).
  const live = useValue<Json>(section.value ? machine : undefined, section.value ?? '')
  const given = useMemo(() => section.value && live != null ? { ...section, data: live } : section, [section, live])
  const shown = section.settings.filter((s) => !s.hidden)
  return (
    <section className={`settings-section ${stale ? 'is-stale' : ''}`} inert={stale}>
      {heading && <h2>{section.title}</h2>}
      {section.description && <p className="settings__note">{section.description}</p>}
      {shown.map((setting) => <SectionSetting key={setting.key} target={target} setting={setting} value={values[setting.key] ?? null} />)}
      {Custom && <Contained name={section.ui!} scope={custom!.owner.profile}><Custom target={target} section={given} /></Contained>}
    </section>
  )
}, (a, b) => a.target === b.target && a.section === b.section && a.heading === b.heading && a.stale === b.stale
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
