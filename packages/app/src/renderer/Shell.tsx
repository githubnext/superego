// The shell every app gets: its places (the rail's sidebars and buttons, the open sidebar beside it, the title bar's
// start, the column beside the thread; on a phone, the drawer), with the views the layout puts there; the selected
// thread, the notices (restart required, a provider rejecting the credentials), Settings, and the app-wide reactions
// (fonts, ⌘, , threads shown from the command line or a notification). It knows no extension: what's where is the
// layout's (see shared/layout.ts).
import { useEffect, useRef, useState, type ComponentType, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import type { SettingsSnapshot, ThreadInfo } from '@superego/protocol'
import { ArrowLeftIcon, ArrowRightIcon, BaseUI, Button, CaretDownIcon, CommandIcon, GearSixIcon, IconButton, ListIcon, NotePencilIcon, popupFocus, Select, StatusGlyph } from '@superego/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import { APP, INTERFACE_FONT, KEYMAP, MONO_FONT, TEXT_SIZE, textScale } from '../shared/app-settings.ts'
import { useThemeStyle } from './themes.tsx'
import { useSettings, watched } from './client.ts'
import type { SidebarRailProps, SidebarSteps, View, ViewProps } from './extension-api.ts'
import { scopeOfEntry, useRegistry, whose, type Registry } from './registry.tsx'
import { shownPanes } from './lookups.ts'
import { focusPrompt, focusSidebar, promptField } from './focus.ts'
import { paneMenu, PlacedView, PlacedViews, Slot, useLayout, viewsIn } from './placement.tsx'
import { Contained } from './contained.tsx'
import { RailButton } from './marks.tsx'
import { forgetWindows } from './local-state.ts'
import { ServiceNotice } from './ServiceNotice.tsx'
import { BuildNotice } from './BuildNotice.tsx'
import { UpdateNotice } from './UpdateNotice.tsx'
import { RevokedUiNotice } from './profile-ui-notice.tsx'
import { LayoutEditor, LayoutNotice, LayoutViews } from './layout-text.tsx'
import { ViewContextMenu, withContextMenu, withMenuButton } from './view-menu.tsx'
import { refreshFontsSoon } from './fonts.ts'
import { AuthNotice } from './AuthNotice.tsx'
import { ThreadView } from './ThreadView.tsx'
import { ThreadTitle, ThreadTools } from './thread-header.tsx'
import { DRAWER_PRIORITY, Overflow, OverflowBox, OverflowMenu, OverflowProvider, OverflowRow, ShownText, titlebarSlack } from './overflow.tsx'
import { ThreadSheet } from './thread-sheet.tsx'
import { StripSlot, SwipeEdgeRef } from './panes.tsx'
import { WatchedAsks } from './thread-asks.tsx'
import { useSidebarEdge } from './sidebar-edge.tsx'
import { SettingsView } from './SettingsView.tsx'
import { Palette } from './Palette.tsx'
import { Navigator } from './Navigator.tsx'
import { PanePicker } from './pane-picker.tsx'
import { InspectLayer, Inspected, toggleInspect, useInspecting, viewInfo } from './inspect.tsx'
import { ActionLog, runsBare } from './actions.tsx'
import { performed } from './perform.ts'
import { NewThreadDialog } from './NewThread.tsx'
import { draftTitle, ThreadDraftView } from './thread-draft.tsx'
import { draftId } from './history.ts'
import { NewProjectDialog } from './NewProject.tsx'
import { EditProjectDialog } from './EditProject.tsx'
import { SetupPage, useSetup } from './Setup.tsx'
import { useWindowContext } from './window-context.ts'
import { bindings, RailTabNumber, shortcutOf, useActions, useRailShortcut, useShortcut, type Keymap } from './keys.ts'
import { moveBefore, RAIL_ORDER, railItems, railTabs, withNewAtEnd } from './rail-tabs.ts'
import { RailColumn } from './rail-order.tsx'
import { useAllThreads, useDraft, useFold, useHistory, useEditProjectDialog, useMachines, useNewProjectDialog, useNewThreadDialog, useSelection, useProjects, useSections, useSettingsDialog, useShell, useSidebar, useSpace, useThreadSheet, type Selection } from './state.tsx'
import { ALONE } from './sections.ts'
import { SpaceMain, SpaceTitle } from './spaces.tsx'

/** Dispatch an action from this window: `dispatch('app.sidebar')`, `dispatch('thread.select', { machine, thread })`. */
export function useDispatch() {
  return useRegistry().router.dispatch
}

export function Shell() {
  const registry = useRegistry()
  const [palette, setPalette] = useState(false)
  // Where Settings is drawn wide: the window's main area, while it shows Settings.
  const [settingsPlace, setSettingsPlace] = useState<HTMLElement | null>(null)
  // ⌘L's navigator, while it's open: with the archived threads listed from the start (`app.navigator`'s `archived`), or not.
  const [navigator, setNavigator] = useState<{ archived: boolean } | false>(false)
  const [panePicker, setPanePicker] = useState(false)
  const sidebar = useSidebar()
  const { projects, sidebar: rows, lastThread } = useProjects()
  const fold = useFold()
  const [log, setLog] = useState(false)
  const machines = useMachines()
  const { selection, machine, thread, hidden } = useSelection()
  // The rail's section shown (sections.ts): its sidebar, and in the main area what it holds, a thread or a space.
  const sections = useSections()
  const { space, docked } = useSpace()
  const inspecting = useInspecting()
  const settings = useSettingsDialog()
  const newThread = useNewThreadDialog()
  const newProject = useNewProjectDialog()
  const editProject = useEditProjectDialog()
  const { openSettings, newThread: openNewThread, newProject: openNewProject, editProject: openEditProject, draftThread, showSection } = useShell()
  const { draft } = useDraft()
  const allThreads = useAllThreads()
  const history = useHistory()
  // A phone (or a narrow window): the sidebar becomes a drawer over the thread, opened from a bar at the top.
  const { placed, narrow } = useLayout()
  const [drawer, setDrawer] = useState(false)
  // On a phone, what the title bar and the column beside hold for the thread: a sheet from the foot (Base UI's Drawer),
  // opened from its title (or for another thread, from its row in the drawer: `useShell().threadMenu`). Its own drawer,
  // not one nested in the sidebar's, so the title opens it through a handle.
  const [sheet, openSheet] = useThreadSheet()
  const setSheet = (open: boolean) => openSheet(open)
  const [sheetHandle] = useState(() => BaseUI.Drawer.createHandle())
  // The sidebar views (each a rail button, the section it shows and the sidebar it opens), and the one shown: the
  // section's; with none (a space shown alone), on a phone the last one shown, for the drawer.
  const sidebarViews = viewsIn(registry, placed, 'sidebar')
  const shownAlone = sections.section === ALONE || hidden
  const sidebarView = sidebarViews.find((view) => view.id === (sections.section === ALONE ? sections.lastSidebar : sections.section)) ?? sidebarViews[0]
  // Wide, the rail is a row of tabs with one in front, joined to what's beside it: Settings while it's open; else what's
  // shown alone (a hidden thread, Ego's; a space no sidebar holds, Vault's), no sidebar, no section lit; else the
  // section's sidebar.
  // What ⌘⇧[ and ⌘⇧] step through: the sidebar's own steps (`useSteps`, drawn by `StepsHost`), while it's the one that said them.
  const [said, setSaid] = useState<{ view: string; steps: SidebarSteps | undefined }>()
  const steps = sidebarView?.useSteps && said?.view === sidebarView.id ? said.steps : undefined
  // The threads the window's sidebar marks unread itself (`useCovers`, drawn by `CoversHost`), while it shows: other
  // sidebars' rail buttons leave them out of their marks.
  const [covers, setCovers] = useState<{ view: string; keys: ReadonlySet<string> }>()
  const tab: 'settings' | 'alone' | 'sidebar' = narrow ? 'sidebar' : settings.open ? 'settings' : shownAlone ? 'alone' : 'sidebar'
  const covering = tab === 'sidebar' && !sidebar.hidden && sidebarView?.useCovers && covers?.view === sidebarView.id ? covers.keys : undefined
  const covered = (machine: string, thread: string) => Boolean(covering?.has(`${machine}/${thread}`))
  // Wide, the sidebar's edge resizes it, and hides it dragged narrow.
  const sidebarEdge = useSidebarEdge()
  // Narrow, the sidebar is a drawer (Base UI's): out from ☰ or a swipe from the screen's left edge, back with a swipe to
  // the left, a tap beside it, Escape, or a thread picked in it. Drawn into the window's root element, under its styles.
  const [app, setApp] = useState<HTMLDivElement | null>(null)
  const drawerPopup = useRef<HTMLDivElement>(null)
  // Closed by a thread picked in it, the focus is the thread's to take, not ☰'s again; closed by ⌃T in it, the prompt's.
  const picked = useRef(false)
  const leaving = useRef(false)
  const where = selection && thread && machine ? { machine: machine.id, thread } : undefined
  // The sheet's thread: the one it was opened for, else the selected one.
  const sheetMachine = sheet.at ? machines.find((m) => m.id === sheet.at!.machine) : machine
  const sheetThread = sheet.at ? allThreads[sheet.at.machine]?.find((t) => t.id === sheet.at!.thread) : thread
  // A sidebar view's section shown (\`open\`), sidebar and main area, as it was left; or the sidebar hidden from its
  // button. Its own section, shown already (behind Settings, say), stays as it is.
  const showSidebarView = (view: (typeof sidebarViews)[number], open = true) => {
    sidebar.show(open)
    if (!open) return
    if (view.id !== sections.section || shownAlone) sections.show(view.id)
    else settings.close()
  }
  // The main area of a section holding nothing yet: its own word (a thread section's, first-run setup while it's due).
  const holdsSpaces = Boolean(sections.list.find((s) => s.id === sections.section)?.owns)
  const emptyText = () => !sidebarViews.length ? `Start a thread with: ${registry.app.id}`
    : holdsSpaces ? `Nothing open in ${sidebarView?.title ?? 'this section'}.` : 'Select or start a thread.'
  // The rail's buttons, wide: the rail's own views and the sidebars' in one column, in the user's order; a button new to
  // the rail goes at its end, the order kept as soon as the settings are heard (see rail-tabs.ts).
  const appSettings = useSettings(APP, true)
  const railOrder = appSettings?.values[RAIL_ORDER] as string[] | undefined
  const rail = narrow ? [] : railItems(viewsIn(registry, placed, 'rail'), sidebarViews, railOrder)
  const orderRail = (order: string[]) => void registry.router.dispatch('app.settings.set', { key: RAIL_ORDER, value: order }, { machine: APP, source: 'rail' }).catch((error) => console.error(error))
  const railIds = rail.map((item) => item.view.id).join('\n')
  useEffect(() => {
    if (!appSettings) return
    const next = withNewAtEnd(railOrder, railIds ? railIds.split('\n') : [])
    if (next) orderRail(next)
  }, [Boolean(appSettings), railIds, railOrder?.join('\n')])
  // The rail's tabs, which ⌘1–⌘9 go to (see rail-tabs.ts): as the rail is when asked.
  const tabsNow = () => railTabs(rail, {
    offered: registry.router.offered,
    run: (action) => void registry.router.dispatch(action, {}, { source: 'keys' }).catch((error) => console.error(error)),
    show: (view) => showSidebarView(view),
    // A button with no action of its own, pressed as a click would.
    press: (view) => document.querySelector<HTMLElement>(`.app__rail [data-rail-item="${CSS.escape(view.id)}"] :is(button, [role="button"])`)?.click(),
  })
  // The thread's places, as the views it sees resolve.
  const threadPlaced = useLayout(where).placed
  // Where the thread's columns show their tabs: in the title bar, wide.
  const [strip, setStrip] = useState<HTMLElement | null>(null)
  const [swipeEdgeHost, setSwipeEdgeHost] = useState<HTMLElement | null>(null)
  // What the title bar gives way with, short of room (overflow.tsx).
  const [overflow] = useState(() => new Overflow({ name: 'The title bar', slack: titlebarSlack }))
  // What the drawer's foot gives way with: its sidebars and views to a ··· beside Commands and Settings.
  const [drawerOverflow] = useState(() => new Overflow({ name: "The drawer's foot" }))
  // Another thread shown closes what was open over the last; the drawer stays while it's a section picked in it
  // (its foot's buttons), on that section's list.
  const shownSection = useRef(sections.section)
  useEffect(() => {
    const switched = shownSection.current !== sections.section
    shownSection.current = sections.section
    if (!switched) setDrawer(false)
    openSheet(false)
    setPanePicker(false)
  }, [selection?.machine, selection?.thread, narrow, sections.section])
  // The installed fonts take seconds to list: read them in the background, for Settings' font pickers.
  useEffect(refreshFontsSoon, [])
  // Actions read the shell as it is when they run.
  useWindowContext({
    openSettings, newThread: openNewThread, newProject: openNewProject, editProject: openEditProject, draftThread, showSection,
    togglePalette: () => { setNavigator(false); setPanePicker(false); setPalette((open) => !open) },
    toggleNavigator: ({ archived } = {}) => { setPalette(false); setPanePicker(false); setNavigator((open) => archived ? { archived } : !open && { archived: false }) },
    togglePanePicker: () => { setPalette(false); setNavigator(false); setPanePicker((open) => !open) },
    showLog: () => setLog(true),
    toggleInspect,
    // With the panes it shows (not those of an extension it goes without), as the window has it.
    // The selected one too while it's not among them (Ego's, hidden; an archived one).
    threadOf: (s) => {
      const found = allThreads[s.machine]?.find((x) => x.id === s.thread) ?? (s.machine === selection?.machine && s.thread === selection.thread ? thread : undefined)
      return found?.panes ? { ...found, panes: shownPanes(registry, { machine: s.machine, thread: found }) } : found
    },
    projects, sidebar: rows, steps, lastThread, fold, appSetting: (key) => watched<SettingsSnapshot>(APP, 'settings.watch', {})?.values[key] as never,
    toggleSidebar: () => narrow ? setDrawer((open) => !open) : sidebar.show(),
    focusSidebar: (id) => {
      const view = id === undefined ? sidebarView : sidebarViews.find((v) => v.id === id)
      if (!view) throw new Error(id === undefined ? 'This window has no sidebar' : `${id} isn't a sidebar in this window`)
      if (narrow) { if (view.id !== sections.section) sections.show(view.id); setDrawer(true) } else showSidebarView(view)
      focusSidebar(view.id)
    },
    sidebars: () => sidebarViews.map((v) => v.id),
    leaveSidebar: () => {
      // The drawer is modal: the prompt behind it takes the keyboard once it's closed (its `finalFocus`).
      if (narrow && drawer) { leaving.current = true; setDrawer(false) } else focusPrompt()
    },
    back: history.back, forward: history.forward,
    railTabs: tabsNow,
  })
  // Each tab's number, for its tooltip.
  const tabNumber = new Map(tabsNow().map((tab, i) => [tab.id, i + 1]))
  useAppearance()
  const fullScreen = useAppEvents(useKeyRouting())
  const setup = useSetup()

  const settingsKeys = useShortcut('app.settings')
  const settingsButton = (
    <RailButton label="Settings" keys={settingsKeys} className="app__settings" on={tab === 'settings'} onClick={() => openSettings()}>
      <GearSixIcon size={18} aria-hidden />
    </RailButton>
  )
  // On a phone, where there's no ⌘K to press: Commands beside Settings at the drawer's foot (and in the thread's sheet).
  const commandsButton = (
    <RailButton label="Commands" className="app__commands" onClick={() => { picked.current = true; setDrawer(false); setNavigator(false); setPanePicker(false); setPalette(true) }}>
      <CommandIcon size={18} aria-hidden />
    </RailButton>
  )
  const sideOpen = sidebarViews.length > 0 && (narrow ? drawer : !sidebar.hidden && tab === 'sidebar')
  // The notices: wide, in the rail above Settings, each a mark that opens to all it says; on a phone, at the drawer's foot.
  const notices = <><AuthNotice rail={!narrow} /><ServiceNotice rail={!narrow} /><BuildNotice rail={!narrow} /><UpdateNotice rail={!narrow} /><LayoutNotice rail={!narrow} /><RevokedUiNotice rail={!narrow} /></>
  // What the sidebar holds: the sidebar view it shows; in the drawer, the notices, the other sidebars and Settings at its foot.
  const sidebarBody = <>
    {narrow && <div className="app__drag" />}
    {sidebarView && <SidebarContent key={sidebarView.id} view={sidebarView} />}
    {narrow && <div className="app__footer">{notices}
      {/* A phone's drawer: two capsules, the other sidebars to switch to and what the layout puts in the drawer; then
          Commands and Settings at the end. Short of room, the views go to a ··· beside Commands, then the other
          sidebars; the one shown last. */}
      <OverflowProvider value={drawerOverflow}>
      <div className="app__drawer-bar overflow-bar" ref={drawerOverflow.setBar}>
        <span className="app__drawer-group">
          {sidebarViews.length > 1 && <>
            {sidebarViews.map((view) => {
              const open = view.id === sections.section && !shownAlone
              return (
                <OverflowBox key={view.id} id={`sidebar:${view.id}`} priority={open ? DRAWER_PRIORITY.shown : DRAWER_PRIORITY.sidebars} row={<OverflowRow icon={view.icon}>{view.title}</OverflowRow>}>
                  <ViewContextMenu view={view.id} place="sidebar"><SidebarButton view={view} open={open} sidebarHidden={false} show={() => { if (!open) sections.show(view.id) }} covered={() => false} narrow /></ViewContextMenu>
                </OverflowBox>
              )
            })}
            <span className="app__drawer-sep" aria-hidden />
          </>}
          <PlacedViews place="drawer" frame={(view, drawn) => (
            <OverflowBox id={`view:${view.id}`} priority={DRAWER_PRIORITY.views} row={<DrawerViewRow view={view} />}>{inDrawer(view, drawn)}</OverflowBox>
          )} />
        </span>
        {/* The room left: what comes back as the drawer widens. */}
        <span className="app__drawer-space" data-keep="0" />
        <span className="app__drawer-end">
          <OverflowMenu className="app__drawer-more" buttonClassName="app__drawer-more-button" label="More" />
          {commandsButton}{settingsButton}
        </span>
      </div>
      </OverflowProvider>
    </div>}
  </>
  // Wide: across the top a title bar (the window's buttons, then where you are, the thread's columns and what the thread
  // says about itself); down the left a rail (what extensions put there, Settings) and the sidebar beside it; the rest holds the
  // thread and its panes. Narrow: one column under a bar of its own, the sidebar a drawer.
  return (
    <OverflowProvider value={narrow ? null : overflow}>
    <div className={`app ${sideOpen ? 'has-sidebar' : ''} ${narrow ? 'is-narrow' : ''} ${window.superego.web ? 'is-web' : ''} ${fullScreen ? 'is-full-screen' : ''} ${sidebarEdge.hiding ? 'is-hiding' : ''}`}
      style={narrow ? undefined : sidebarEdge.style} ref={setApp}>
      {!narrow && (
        <header className="app__drag app__titlebar overflow-bar" ref={overflow.setBar}>
          <BackForward />
          <PlacedViews place="titlebar" frame={withContextMenu('titlebar')} />
          {tab === 'settings'
            ? <span className="titlebar__crumb"><span className="titlebar__seg titlebar__title">Settings</span></span>
            : space ? <SpaceTitle at={space} narrow={false} />
            : draft ? <span className="titlebar__crumb"><span className="titlebar__seg titlebar__title">{draftTitle(draft)}</span></span>
            : selection && thread && machine && <ThreadTitle machine={machine} thread={thread} />}
          <span className="app__titlebar-end">
            <span className="app__strip" ref={setStrip} />
            {tab !== 'settings' && !space && selection && thread && machine && <ThreadTools machine={machine} thread={thread} />}
          </span>
          <OverflowMenu />
        </header>
      )}
      <div className="app__body">
        {!narrow && (
          <nav className="app__rail" aria-label="App" data-tab={tab}>
            <div className="app__rail-group">
              <RailColumn items={rail} move={(id, before) => orderRail(moveBefore(railOrder ?? rail.map((item) => item.view.id), id, before))} render={({ view, kind }) => (
                <RailTabNumber.Provider value={tabNumber.get(view.id)}>
                  {kind === 'rail'
                    ? <PlacedView view={view} place="rail" frame={withContextMenu('rail')} />
                    : <ViewContextMenu view={view.id} place="sidebar">
                      <SidebarButton view={view} open={tab === 'sidebar' && view.id === sidebarView?.id} sidebarHidden={sidebar.hidden} show={(open = true) => showSidebarView(view, open)}
                        covered={view.id === sidebarView?.id ? () => false : covered} />
                    </ViewContextMenu>}
                </RailTabNumber.Provider>
              )} />
            </div>
            <div className="app__rail-group">{notices}{settingsButton}</div>
          </nav>
        )}
        {tab === 'settings' && <main className="app__main" ref={setSettingsPlace} />}
        {!narrow && tab !== 'settings' && sideOpen && <aside className="app__sidebar" data-sidebar={sidebarView?.id} onKeyDown={leaveSidebar}>{sidebarBody}</aside>}
        {!narrow && tab === 'sidebar' && sidebarViews.length > 0 && sidebarEdge.edge}
        {tab !== 'settings' && <main className="app__main">
          {narrow && (
            <BaseUI.Drawer.Root open={drawer && sidebarViews.length > 0} onOpenChange={setDrawer} swipeDirection="left">
            {/* With no sidebar there's no drawer: what stands in for one (the title bar's: the thread picker) and Settings. */}
            {/* As iOS draws a navigation bar: the drawer's button at the leading edge, the title in the middle (a menu:
                the thread's sheet), compose at the trailing edge, each button a circle of glass; no ground of its own,
                what's under it scrolling up beneath, fading out (app.css). */}
            <div className="app__mobilebar">
              {sidebarViews.length > 0
                ? <BaseUI.Drawer.Trigger render={<Button className="app__barbutton" aria-label={sidebarView?.title} />}><ListIcon size={20} aria-hidden /></BaseUI.Drawer.Trigger>
                : <PlacedViews place="titlebar" frame={withContextMenu('titlebar')} />}
              {space
                ? <span className="app__mobiletitle"><SpaceTitle at={space} narrow /></span>
                : thread && machine
                ? (
                  <BaseUI.Drawer.Trigger handle={sheetHandle} className="app__mobiletitle" aria-label={`${thread.title}: the thread's tools`}>
                    <StatusGlyph status={thread.status} quiet={thread.quiet} /><span className="app__mobiletitle-text">{thread.title}</span><CaretDownIcon size={11} weight="bold" aria-hidden />
                  </BaseUI.Drawer.Trigger>
                )
                : <span className="app__mobiletitle">{registry.app.name}</span>}
              {sidebarViews.length > 0 || !placed.titlebar.length ? <Button className="app__barbutton" onClick={() => openNewThread()} aria-label="New thread"><NotePencilIcon size={20} aria-hidden /></Button> : null}
              {!sidebarViews.length && settingsButton}
            </div>
            {sidebarViews.length > 0 && <>
              {/* The edge to swipe it out from: the thread's, not a pane's (the terminal's first column, the editor's
                  gutter, a page), so in the row of columns, where a pane scrolling in takes it away; with no thread,
                  the screen's. */}
              {selection && thread ? swipeEdgeHost && createPortal(<BaseUI.Drawer.SwipeArea className="app__swipe-edge" />, swipeEdgeHost) : <BaseUI.Drawer.SwipeArea className="app__swipe-edge" />}
              <BaseUI.Drawer.Portal container={app}>
                <BaseUI.Drawer.Backdrop className="app__scrim app__scrim--drawer" />
                <BaseUI.Drawer.Viewport className="app__drawer">
                  {/* Opened by a finger, the drawer holds the focus itself (no keyboard over it); from the keyboard, the
                      selected thread. Picking a thread in it (even the open one) closes it. Its content (Base UI's) is
                      to press, not to drag shut with a mouse: a drag would capture the press, and the click with it. */}
                  <BaseUI.Drawer.Popup ref={drawerPopup} className="app__sidebar" data-sidebar={sidebarView?.id} aria-label={sidebarView?.title}
                    initialFocus={popupFocus(drawerPopup, () => drawerPopup.current?.querySelector<HTMLElement>('.superego-list-item.is-selected[tabindex]'))}
                    finalFocus={() => {
                      const back = !picked.current
                      picked.current = false
                      if (leaving.current) { leaving.current = false; return promptField() ?? back }
                      return back
                    }}
                    onClick={(event) => { if ((event.target as HTMLElement).closest('.superego-list-item')) { picked.current = true; setDrawer(false) } }}>
                    <BaseUI.Drawer.Content className="app__drawer-content">{sidebarBody}</BaseUI.Drawer.Content>
                  </BaseUI.Drawer.Popup>
                </BaseUI.Drawer.Viewport>
              </BaseUI.Drawer.Portal>
            </>}
            </BaseUI.Drawer.Root>
          )}
          {space
            ? <SpaceMain at={space} narrow={narrow} />
            : draft ? <ThreadDraftView key={draftId(draft)} machine={machines.find((m) => m.id === draft.machine)} draft={draft} />
            : selection && thread && machine
            ? (
              <StripSlot.Provider value={narrow ? null : strip}><SwipeEdgeRef.Provider value={narrow ? setSwipeEdgeHost : null}>
                <ThreadView key={`${selection.machine}/${selection.thread}`} machine={machine} thread={thread} />
              </SwipeEdgeRef.Provider></StripSlot.Provider>
            )
            : setup && !holdsSpaces ? <SetupPage key={setup} machine={setup} /> : <div className="app__empty">{emptyText()}</div>}
        </main>}
        {tab !== 'settings' && !narrow && where && viewsIn(registry, threadPlaced, 'beside', where).length > 0 && (
          <aside className="app__beside"><PlacedViews place="beside" machine={machine} thread={thread} frame={withMenuButton('beside', where)} /></aside>
        )}
      </div>
      {narrow && !space && sheetMachine && sheetThread && <ThreadSheet machine={sheetMachine} thread={sheetThread} open={sheet.open} onOpenChange={setSheet} handle={sheetHandle} container={app} />}
      {/* One Settings, wide or narrow: the window crossing between them keeps what's being done in it. */}
      {settings.open && <SettingsView machines={machines} onClose={settings.close} place={narrow ? 'dialog' : settingsPlace} />}
      {palette && <Palette onClose={() => setPalette(false)} />}
      {navigator && <Navigator key={String(navigator.archived)} archived={navigator.archived} onClose={() => setNavigator(false)} />}
      {panePicker && where && <PanePicker machine={where.machine} thread={where.thread} onClose={() => setPanePicker(false)} />}
      <Slot name="overlay" props={{}} />
      {/* Other threads' asks, for whatever shows them (useThreadAsks). */}
      <WatchedAsks />
      {/* The sidebar's steps (⌘⇧[ ⌘⇧]), shown or hidden. */}
      {sidebarView?.useSteps && <Contained key={sidebarView.id} name={whose(sidebarView)} scope={scopeOfEntry(sidebarView)} inline>
        <StepsHost view={sidebarView.id} use={sidebarView.useSteps} onSteps={setSaid} />
      </Contained>}
      {sidebarView?.useCovers && <Contained key={`covers:${sidebarView.id}`} name={whose(sidebarView)} scope={scopeOfEntry(sidebarView)} inline>
        <CoversHost view={sidebarView.id} use={sidebarView.useCovers} onCovers={setCovers} />
      </Contained>}
      <LayoutViews />
      <LayoutEditor />
      {inspecting && <InspectLayer where={tab === 'settings' ? undefined : space ? docked : selection ? { machine: selection.machine, thread: selection.thread } : undefined} />}
      {log && <ActionLog router={registry.router.router} onClose={() => setLog(false)} />}
      {newThread.start && <NewThreadDialog start={newThread.start} onClose={newThread.close} />}
      {newProject.start && <NewProjectDialog start={newProject.start} onClose={newProject.close} />}
      {editProject.at && <EditProjectDialog at={editProject.at} onClose={editProject.close} />}
    </div>
    </OverflowProvider>
  )
}

/** Back and forward, at the title bar's start, as a browser has them. */
function BackForward() {
  const { canBack, canForward } = useHistory()
  const dispatch = useDispatch()
  const backKeys = useShortcut('app.back')
  const forwardKeys = useShortcut('app.forward')
  const go = (id: string) => void dispatch(id, {}, { source: 'titlebar' }).catch((error) => console.error(error))
  return (
    <span className="app__history">
      <IconButton label="Back" keys={backKeys} className="app__back" disabled={!canBack} onClick={() => go('app.back')}>
        <ArrowLeftIcon size={15} aria-hidden />
      </IconButton>
      <IconButton label="Forward" keys={forwardKeys} className="app__forward" disabled={!canForward} onClick={() => go('app.forward')}>
        <ArrowRightIcon size={15} aria-hidden />
      </IconButton>
    </span>
  )
}

/**
 * A sidebar's button in the rail: its own (`railButton`), else its icon, lit while the sidebar shows it, and hiding it from
 * there; its tooltip says its number (⌘2). In a phone's drawer, always its icon.
 */
function SidebarButton({ view, open, sidebarHidden, show, covered, narrow = false }: { view: Registry['views'][number]; narrow?: boolean } & SidebarRailProps) {
  const keys = useRailShortcut()
  const info = () => viewInfo(view, narrow ? 'drawer' : 'rail')
  if (view.railButton && !narrow) return <Inspected info={info}><Contained name={whose(view)} scope={scopeOfEntry(view)} inline><view.railButton open={open} sidebarHidden={sidebarHidden} show={show} covered={covered} /></Contained></Inspected>
  const Icon = view.icon
  const shown = open && !sidebarHidden
  return (
    <Inspected info={info}>
      <RailButton label={view.title} keys={keys} on={shown} onClick={() => show(!shown)}>
        {Icon ? <Icon size={18} aria-hidden /> : view.title.slice(0, 1)}
      </RailButton>
    </Inspected>
  )
}

const inDrawer = withContextMenu('drawer')

/** A drawer view's row in the drawer foot's ···: its icon, then what its `menuItem` says, else its title and what it shows ("Unread: 3"). */
function DrawerViewRow({ view }: { view: Registry['views'][number] }) {
  const Item = view.menuItem as ComponentType<ViewProps> | undefined
  return (
    <OverflowRow icon={view.icon}>
      {Item
        ? <Contained name={whose(view)} scope={scopeOfEntry(view)} inline><Item place="drawer" /></Contained>
        : <ShownText id={`view:${view.id}`} title={view.title} />}
    </OverflowRow>
  )
}

/** Draws a sidebar's `useSteps` (shown or hidden), and says what it gives: for ⌘⇧[ and ⌘⇧]. */
function StepsHost({ view, use, onSteps }: { view: string; use: () => SidebarSteps | undefined; onSteps(said: { view: string; steps: SidebarSteps | undefined } | undefined): void }) {
  const steps = use()
  // Said again only when they change, not each time the hook answers a list of its own.
  const same = JSON.stringify(steps ?? null)
  useEffect(() => { onSteps({ view, steps }) }, [view, same])
  useEffect(() => () => onSteps(undefined), [view])
  return null
}

/** Draws a sidebar's `useCovers` (shown or hidden), and says the threads it gives, as `machine/thread`: for the rail's marks. */
function CoversHost({ view, use, onCovers }: { view: string; use: () => readonly Selection[] | undefined; onCovers(said: { view: string; keys: ReadonlySet<string> } | undefined): void }) {
  const keys = (use() ?? []).map((at) => `${at.machine}/${at.thread}`).sort()
  // Said again only when they change, not each time the hook answers a list of its own.
  const same = keys.join('\n')
  useEffect(() => { onCovers({ view, keys: new Set(keys) }) }, [view, same])
  useEffect(() => () => onCovers(undefined), [view])
  return null
}

/**
 * Esc in the sidebar, on a row or a button there: the keyboard back to the prompt, as ⌃T there does. Not from what's
 * typed in, nor from a menu it opened (drawn elsewhere in the page, its Esc closes it).
 */
function leaveSidebar(event: ReactKeyboardEvent<HTMLElement>) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
  const target = event.target as HTMLElement
  if (!event.currentTarget.contains(target) || target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return
  event.preventDefault()
  focusPrompt()
}

/** The open sidebar's view: a window's view (a thread's goes in the thread's places: a sidebar is a section's, whatever thread it shows). */
function SidebarContent({ view }: { view: Registry['views'][number] }) {
  const Component = view.component as ComponentType<ViewProps>
  return <Inspected info={() => viewInfo(view, 'sidebar')}><Contained name={whose(view)} scope={scopeOfEntry(view)}><Component place="sidebar" /></Contained></Inspected>
}

/** Without a sidebar (the core's `core.picker`, at the title bar's start): every thread in a menu, and a new one. */
export function ThreadPicker() {
  const { newThread } = useShell()
  const keys = useShortcut('thread.new')
  return (
    <span className="app__tools">
      <ThreadMenu />
      <IconButton label="New thread" keys={keys} className="app__new" onClick={() => newThread()}>
        <NotePencilIcon size={15} aria-hidden />
      </IconButton>
    </span>
  )
}

/** Every machine's threads in one menu, and a new thread on this computer. */
function ThreadMenu() {
  const machines = useMachines().filter((m) => m.state !== 'disabled')
  const { selection, select } = useSelection()
  const threads = useAllThreads()
  const options = machines.flatMap((m) => (threads[m.id] ?? []).map((s) => ({
    value: `${m.id}/${s.id}`, label: s.title, ...(machines.length > 1 ? { group: m.label } : {}),
  })))
  const { newThread } = useShell()
  return (
    <div className="thread-picker">
      <Select aria-label="Thread" options={options} value={selection ? `${selection.machine}/${selection.thread}` : null}
        nullLabel={options.length ? 'Threads' : 'No threads yet'}
        onChange={(value) => {
          if (!value) return
          const slash = value.indexOf('/')
          select({ machine: value.slice(0, slash), thread: value.slice(slash + 1) })
        }} />
      <Button onClick={() => newThread()}>New</Button>
    </div>
  )
}

/** The app's look, from its settings: fonts, themes, the accent colour and the text size, as CSS variables. */
function useAppearance() {
  const values = useSettings(APP, true)?.values
  const interfaceFont = values?.[INTERFACE_FONT]
  const monoFont = values?.[MONO_FONT]
  const textSize = values?.[TEXT_SIZE]
  useEffect(() => {
    const style = document.documentElement.style
    const set = (variable: string, family: unknown) => typeof family === 'string' ? style.setProperty(variable, `"${family.replace(/"/g, '')}", var(${variable}-fallback)`) : style.removeProperty(variable)
    set('--superego-font', interfaceFont)
    set('--superego-mono', monoFont)
    // The setting's part of the scale: @superego/ui's styles multiply it by the device's (bigger on a phone).
    style.setProperty('--superego-text-size', String(textScale(textSize)))
  }, [interfaceFont, monoFont, textSize])
  // The themes for code and the terminal, and the accent everything takes its colour from (--superego-accent in
  // @superego/ui's styles): the user's, else the themes'.
  useThemeStyle()
}

/**
 * Key presses to the actions bound to them, and the shortcuts bound now told to the main process: a page in a pane
 * (a Browser pane's) that has the keyboard gets key presses before this window could, so the main process takes
 * these ones first and hands them back (`app.key`, see useAppEvents). Answers `runKeys`, which runs the action bound
 * to a shortcut, through the same router the palette and other code dispatch through; with two on one shortcut, the
 * first registered wins (Settings → Hotkeys shows the clash). It says whether one ran. A key press something in the page
 * took first (preventDefault: a field's own key) runs none.
 */
function useKeyRouting() {
  const registry = useRegistry()
  const { selection } = useSelection()
  const keymap = useSettings(APP, true)?.values[KEYMAP] as Keymap | undefined
  const current = useRef({ selection, keymap })
  current.current = { selection, keymap }
  const runKeys = useRef((pressed: string) => {
    const { selection, keymap } = current.current
    const actions = registry.router.all(selection?.machine)
    const bound = bindings(actions, keymap)
    for (const action of actions) {
      if (runsBare(action) && bound.get(action.id) === pressed && registry.router.offered(action.id)) {
        void registry.router.dispatch(action.id, {}, { source: 'keys' }).catch((error) => console.error(error))
        return true
      }
    }
    return false
  }).current
  const actions = useActions(selection?.machine)
  const bound = bindings(actions, keymap)
  const boundKeys = [...new Set(actions.filter(runsBare).map((action) => bound.get(action.id)).filter((k): k is string => Boolean(k)))].sort().join(' ')
  useEffect(() => {
    if (window.superego.web) return
    void window.superego.call(APP, 'app.boundKeys', { keys: boundKeys ? boundKeys.split(' ') : [] }).catch(() => {})
  }, [boundKeys])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Taken already by what has the focus (a field's own key, the navigator's ⌃D): handled once, there.
      if (event.defaultPrevented) return
      const pressed = shortcutOf(event)
      if (pressed && runKeys(pressed)) event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return runKeys
}

/**
 * What comes from outside the page: the mouse's back and forward buttons, and the app's events (threads and Settings
 * shown from the command line, a notification or the menu bar; keys and swipes the main process caught; the app menu's
 * actions; another client's). Answers whether the window is full screen.
 */
function useAppEvents(runKeys: (pressed: string) => boolean): boolean {
  const registry = useRegistry()
  const [fullScreen, setFullScreen] = useState(false)
  const { select } = useSelection()
  const { openSettings } = useShell()
  useEffect(() => {
    document.title = registry.app.name
    // The mouse's back and forward buttons, and the main process's word of them or of a swipe. Some systems send a
    // button both ways; one press goes once.
    let wentAt = 0
    const go = (by: number) => {
      if (performance.now() - wentAt < 150) return
      wentAt = performance.now()
      void registry.router.dispatch(by < 0 ? 'app.back' : 'app.forward', {}, { source: 'pointer' }).catch((error) => console.error(error))
    }
    const onMouse = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return
      // Kept from the browser too, which would go back from the app itself.
      event.preventDefault()
      if (event.type === 'mouseup') go(event.button === 3 ? -1 : 1)
    }
    window.addEventListener('mousedown', onMouse)
    window.addEventListener('mouseup', onMouse)
    const show = ({ open, settings }: { open?: Selection; settings?: boolean }) => {
      if (open) select(open)
      if (settings) openSettings()
    }
    const off = window.superego.onEvent((event) => {
      // Another client asks for one of this window's own actions (see perform.ts). On the desktop the main process
      // sends it to the window in front; in a browser every tab hears it, and the ones on screen run it.
      if (event.method === 'client.perform') {
        const asked = document.visibilityState === 'visible' ? performed(event) : undefined
        if (asked && registry.router.router.has(asked.action)) void registry.router.dispatch(asked.action, asked.params, { source: asked.source }).catch((error) => console.error(error))
        return
      }
      if (event.machine !== APP) return
      if (event.method === 'app.select') show({ open: event.params as Selection })
      if (event.method === 'app.settings') show({ settings: true })
      // Pressed while a page in a pane had the keyboard: the main process caught it before the page (see app.boundKeys).
      if (event.method === 'app.key') runKeys((event.params as { keys: string }).keys)
      if (event.method === 'app.go') go((event.params as { by: number }).by)
      if (event.method === 'app.fullScreen') setFullScreen((event.params as { on: boolean }).on)
      // One of the window's actions, from the app's menu (File → New Window).
      if (event.method === 'app.action') void registry.router.dispatch((event.params as { action: string }).action, {}, { source: 'menu' }).catch((error) => console.error(error))
    })
    void (window.superego.call(APP, 'app.ready', {}) as Promise<{ open?: Selection; settings?: boolean; fullScreen?: boolean }>)
      .then(({ fullScreen = false, ...what }) => { setFullScreen(fullScreen); show(what) })
    // Windows closed for good leave their state behind: dropped here.
    if (!window.superego.web) void (window.superego.call(APP, 'app.windows', {}) as Promise<string[]>).then(forgetWindows, () => {})
    return () => { window.removeEventListener('mousedown', onMouse); window.removeEventListener('mouseup', onMouse); off() }
  }, [])
  return fullScreen
}
