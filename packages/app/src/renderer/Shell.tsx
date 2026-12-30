// The shell every app gets: the title bar (the sidebar's button after the window's buttons, back and forward at the
// sidebar's edge, where you are, the thread's columns and what the thread says about itself), the sidebar (the core's:
// its projects, Superego and Settings; collapsed to a column of them; on a phone, a drawer), the selected thread and its panes, the views the layout
// puts in the title bar and beside the thread, Settings, and the app-wide reactions (fonts, ⌘, , threads shown from
// the command line or a notification). It knows no extension: what's where is the layout's (see shared/layout.ts).
import { isLive, isReadable } from './machine-state.ts'
import { UnsavedFiles } from './unsaved-files.tsx'
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import type { SettingsSnapshot } from '@superegotools/protocol'
import { ArrowLeftIcon, ArrowRightIcon, BaseUI, Button, CaretDownIcon, IconButton, ListIcon, NotePencilIcon, PanePlusIcon, popupFocus, SidebarSimpleIcon, StatusGlyph } from '@superegotools/ui'
import { APP, INTERFACE_FONT, KEYMAP, MONO_FONT, TEXT_SIZE, textScale } from '../shared/app-settings.ts'
import { useThemeStyle } from './themes.tsx'
import { useStartsGivenUp } from './away.tsx'
import { call, has, useSettings, watched } from './client.ts'
import { useRegistry, styleScope } from './registry.tsx'
import { shownPanes } from './lookups.ts'
import { focusPrompt, focusSidebar, promptField } from './focus.ts'
import { PlacedViews, Slot, useLayout, viewsIn } from './placement.tsx'
import { forgetWindows } from './local-state.ts'
import { conversationOf } from './sidebar/conversation.ts'
import { LayoutEditor, LayoutViews } from './layout-text.tsx'
import { withContextMenu, withMenuButton } from './view-menu.tsx'
import { refreshFontsSoon } from './fonts.ts'
import { ThreadConnection } from './MachineAuthNotice.tsx'
import { ThreadView } from './ThreadView.tsx'
import { PaneMenu, PaneOpenMenu, ThreadTitle, ThreadTools } from './thread-header.tsx'
import { Overflow, OverflowMenu, OverflowProvider, titlebarSlack } from './overflow.tsx'
import { MachineMark, markWords } from './machine-mark.tsx'
import { ThreadSheet } from './thread-sheet.tsx'
import { StripSlot, SwipeEdgeRef } from './panes.tsx'
import { WatchedAsks } from './asks.tsx'
import { useSidebarEdge } from './sidebar-edge.tsx'
import type { SidebarShown } from './sidebar-mode.ts'
import { SettingsView } from './SettingsView.tsx'
import { Palette } from './Palette.tsx'
import { AllThreads } from './AllThreads.tsx'
import { PanePicker } from './pane-picker.tsx'
import { withWaking } from './waking-panes.ts'
import { InspectLayer, toggleInspect, useInspecting } from './inspect.tsx'
import { HotkeyHints } from './hotkey-hints.tsx'
import { ActionLog, runsBare } from './actions.tsx'
import { answerPaneAct } from './pane-acts.tsx'
import type { MachineEntry } from '../shared/bridge.ts'
import { viewHeard, viewTo } from './window-lease.ts'
import { performed } from './perform.ts'
import { NewThreadDialog } from './NewThread.tsx'
import { draftTitle, ThreadDraftView } from './thread-draft.tsx'
import { draftId } from './history.ts'
import { NewProjectDialog } from './NewProject.tsx'
import { Contained } from './contained.tsx'
import { EditProjectDialog } from './EditProject.tsx'
import { SetupPage, useSetup } from './Setup.tsx'
import { useWindowContext } from './window-context.ts'
import { AppMenuButton, overlay, useWindowControls } from './window-controls.tsx'
import { bindings, shortcutOf, useActions, useShortcut, type Keymap } from './keys.ts'
import { useDestinations, useThread, useAllProjects, useAllThreads, useDraft, useHistory, useEditProjectDialog, useMachines, useNewProjectDialog, useNewThreadDialog, useSelection, useProjects, useSettingsDialog, useShell, useSidebar, useThreadSheet, type Selection } from './state.tsx'
import { markInternal, threadTarget, useDropDestination } from './sidebar/drop.ts'
import { Sidebar, useOpenProject, useSidebarModel } from './sidebar/Sidebar.tsx'
import { CollapsedSidebar } from './sidebar/collapsed.tsx'
import { useHeld } from './sidebar/held.ts'
import { Bundle, BundleNotice, plural, useBundleKeys } from './bundle.tsx'

/** Dispatch an action from this window: `dispatch('app.sidebar')`, `dispatch('thread.select', { machine, thread })`. */
export function useDispatch() {
  return useRegistry().router.dispatch
}

export function Shell() {
  const registry = useRegistry()
  const [palette, setPalette] = useState(false)
  // Where Settings is drawn wide: the window's main area, while it shows Settings.
  const [settingsPlace, setSettingsPlace] = useState<HTMLElement | null>(null)
  // ⌘L's All threads, while it's open: with the archived threads listed from the start (`app.navigator`'s `archived`), or
  // not; or on its Snoozed view (`snoozed`).
  const [navigator, setNavigator] = useState<{ archived: boolean; snoozed?: boolean } | false>(false)
  const [panePicker, setPanePicker] = useState(false)
  const sidebar = useSidebar()
  const { projects } = useProjects()
  const [log, setLog] = useState(false)
  const machines = useMachines()
  // Each machine that takes it is told what this window shows beside its threads (window-lease.ts), afresh as it connects.
  const viewing = machines.map((m) => `${m.id}:${isLive(m) && has(m, 'client-view') ? 1 : 0}`).join()
  useEffect(() => {
    for (const m of machines) viewTo(m.id, isLive(m) && has(m, 'client-view') ? (view) => call(m.id, 'client.view', view) : undefined)
  }, [viewing])
  useEffect(() => window.superego.onEvent((event) => { if (event.method === '$machines') viewHeard(event.params as MachineEntry[]) }), [])
  const { selection, machine, thread } = useSelection()
  // A project's conversation is titled with the project's name, as the title bar wide does.
  const allProjects = useAllProjects()
  const conversation = thread && machine ? conversationOf(thread, machine.machine?.id, allProjects[machine.id]) : undefined
  const threadName = conversation?.name ?? thread?.title
  const { active, previous: { selection: previous }, close } = useDestinations()
  const back = useThread(active && previous?.machine, active && previous?.thread)
  const inspecting = useInspecting()
  const settings = useSettingsDialog()
  const newThread = useNewThreadDialog()
  const newProject = useNewProjectDialog()
  const editProject = useEditProjectDialog()
  const { openSettings, newThread: openNewThread, newProject: openNewProject, editProject: openEditProject, draftThread } = useShell()
  const { draft, moved: draftInPlace } = useDraft()
  useStartsGivenUp(draftInPlace)
  useDropDestination(draft ? draftId(draft) : selection && threadTarget(selection.machine, selection.thread))
  const allThreads = useAllThreads()
  const history = useHistory()
  // The sidebar's rows, for what walks them (⌘⇧[ ⌘⇧], ⌘1–⌘9) as for the sidebar itself.
  const model = useSidebarModel()
  const openProject = useOpenProject()
  // A phone (or a narrow window): the sidebar becomes a drawer over the thread, opened from a bar at the top.
  const { narrow } = useLayout()
  const [drawer, setDrawer] = useState(false)
  // On a phone, what the title bar and the column beside hold for the thread: a sheet from the foot (Base UI's Drawer),
  // opened from its title (or for another thread, from its row in the drawer: `useShell().threadMenu`). Its own drawer,
  // not one nested in the sidebar's, so the title opens it through a handle.
  const [sheet, openSheet] = useThreadSheet()
  const setSheet = (open: boolean) => openSheet(open)
  const [sheetHandle] = useState(() => BaseUI.Drawer.createHandle())
  // Wide, Settings takes the main area's place, the sidebar beside it (its Settings row lit), unless that's hidden.
  const tab: 'settings' | 'sidebar' = !narrow && settings.open ? 'settings' : 'sidebar'
  // Wide, the sidebar's edge resizes it, collapses it dragged narrow and hides it dragged past the column; it says how
  // the sidebar shows, as kept or as a drag would leave it.
  const sidebarEdge = useSidebarEdge()
  const shownAs = sidebarEdge.shown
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
  // The thread's places, as the views it sees resolve.
  const threadPlaced = useLayout(where).placed
  // Where the thread's columns show their tabs: in the title bar, wide.
  const [strip, setStrip] = useState<HTMLElement | null>(null)
  const [swipeEdgeHost, setSwipeEdgeHost] = useState<HTMLElement | null>(null)
  // What the title bar gives way with, short of room (overflow.tsx).
  const [overflow] = useState(() => new Overflow({ name: 'The title bar', slack: titlebarSlack }))
  // Another thread shown closes what was open over the last.
  useEffect(() => {
    setDrawer(false)
    openSheet(false)
    setPanePicker(false)
  }, [selection?.machine, selection?.thread, active, narrow])
  // The installed fonts take seconds to list: read them in the background, for Settings' font pickers.
  useEffect(refreshFontsSoon, [])
  const togglePalette = () => {
    if (drawer) { picked.current = true; setDrawer(false) }
    setNavigator(false); setPanePicker(false); setPalette((open) => !open)
  }
  // Actions read the shell as it is when they run.
  useWindowContext({
    openSettings, newThread: openNewThread, newProject: openNewProject, editProject: openEditProject, draftThread,
    togglePalette,
    // All threads over it all: on a phone, a sheet, the drawer shut under it.
    toggleNavigator: ({ archived, snoozed } = {}) => { picked.current = true; setDrawer(false); setPalette(false); setPanePicker(false); setNavigator((open) => archived || snoozed ? { archived: Boolean(archived), snoozed: Boolean(snoozed) } : !open && { archived: false }) },
    togglePanePicker: () => { setPalette(false); setNavigator(false); setPanePicker((open) => !open) },
    showLog: () => setLog(true),
    toggleInspect,
    // With the panes it shows (not those of an extension it goes without), as the window has it.
    // The selected one too while it's not among them (the Superego agent's, hidden; an archived one).
    threadOf: (s) => {
      const found = allThreads[s.machine]?.find((x) => x.id === s.thread) ?? (s.machine === selection?.machine && s.thread === selection.thread ? thread : undefined)
      return found && withWaking(s.machine, found.panes ? { ...found, panes: shownPanes(registry, { machine: s.machine, thread: found }) } : found)
    },
    projects, steps: model.steps, appSetting: (key) => watched<SettingsSnapshot>(APP, 'settings.watch', {})?.values[key] as never,
    projectsShown: () => model.rows.map((row) => row.id),
    projectShown: () => model.rows.find((row) => row.open)?.id,
    openProject: (id, front) => {
      const row = model.rows.find((r) => r.id === id)
      if (!row) throw new Error(`The sidebar lists no project ${id}`)
      return openProject(row, undefined, undefined, front)
    },
    toggleSidebar: () => narrow ? setDrawer((open) => !open) : sidebar.show(),
    focusSidebar: () => {
      if (narrow) setDrawer(true)
      else if (sidebar.hidden) sidebar.show('collapsed')
      focusSidebar()
    },
    leaveSidebar: () => {
      // The drawer is modal: the prompt behind it takes the keyboard once it's closed (its `finalFocus`).
      if (narrow && drawer) { leaving.current = true; setDrawer(false) } else focusPrompt()
    },
    back: history.back, forward: history.forward,
  })
  useAppearance()
  useWindowControls(app, narrow ? 'mobilebar' : 'titlebar')
  const fullScreen = useAppEvents(useKeyRouting())
  const setup = useSetup()
  // Two or more threads held in the sidebar: the bundle in the thread's place (bundle.tsx).
  const held = useHeld()
  useBundleKeys(selection)
  const holding = held.length >= 2 && tab !== 'settings'

  const sideOpen = narrow ? drawer : shownAs !== 'hidden'
  const collapsed = !narrow && shownAs === 'collapsed'
  const sidebarBody = <>
    {narrow && <div className="app__drag" />}
    <Sidebar model={model} {...(narrow ? { onCommands: togglePalette, onNewThread: () => { setDrawer(false); openNewThread() } } : {})} />
  </>
  // Wide: across the top a title bar (the window's buttons, or the app menu's where the system draws its own at the
  // end, and the sidebar's, then where you are, the thread's columns
  // and what the thread says about itself); down the left the sidebar; the rest holds the thread and its panes. Narrow:
  // one column under a bar of its own, the sidebar a drawer.
  return (
    <OverflowProvider value={narrow ? null : overflow}>
    <div onDragStartCapture={markInternal} className={`app ${sideOpen ? 'has-sidebar' : ''} ${collapsed ? 'is-collapsed' : ''} ${narrow ? 'is-narrow' : ''} ${window.superego.web ? 'is-web' : ''} ${overlay ? 'has-overlay' : ''} ${fullScreen ? 'is-full-screen' : ''} ${sidebarEdge.hiding ? 'is-hiding' : ''}`}
      style={narrow ? undefined : sidebarEdge.style} ref={setApp}>
      {!narrow && (
        <header className="app__drag app__titlebar overflow-bar" ref={overflow.setBar}>
          {overlay && <AppMenuButton />}
          <SidebarButton shown={shownAs} onToggle={() => sidebar.show()} />
          <BackForward />
          <PlacedViews place="titlebar" frame={withContextMenu('titlebar')} />
          {tab === 'settings'
            ? <span className="titlebar__crumb"><span className="titlebar__seg titlebar__title">Settings</span></span>
            : holding ? <span className="titlebar__crumb"><span className="titlebar__seg titlebar__title">{plural(held.length)}</span></span>
            : active ? <span className="titlebar__crumb"><span className="titlebar__seg titlebar__title">{active.label}</span></span>
            : draft ? <span className="titlebar__crumb"><span className="titlebar__seg titlebar__title">{draftTitle(draft)}</span></span>
            : selection && thread && machine && <ThreadTitle machine={machine} thread={thread} />}
          <span className="app__titlebar-end">
            {tab !== 'settings' && active && <Button className="destination-back" onClick={close}>
              <ArrowLeftIcon size={14} aria-hidden /><span>{previous ? `Back to thread${back ? ` · ${back.title}` : ''}` : 'Close'}</span>
            </Button>}
            {/* What comes and goes, then what stays put as it does: the strip and the pane menu, held to the bar's end. */}
            {tab !== 'settings' && !holding && selection && thread && machine && <ThreadTools machine={machine} thread={thread} />}
            <OverflowMenu />
            <span className="app__strip" ref={setStrip} />
            {tab !== 'settings' && !holding && selection && thread && machine && <PaneMenu machine={machine} thread={thread} />}
          </span>
        </header>
      )}
      <div className="app__body">
        {!narrow && sideOpen && <aside className="app__sidebar" onKeyDown={leaveSidebar}>{collapsed ? <CollapsedSidebar model={model} /> : sidebarBody}</aside>}
        {!narrow && sidebarEdge.edge}
        {tab === 'settings' && <main className="app__main" ref={setSettingsPlace} />}
        {tab !== 'settings' && <main className="app__main">
          {narrow && (
            <BaseUI.Drawer.Root open={drawer} onOpenChange={setDrawer} swipeDirection="left">
            {/* As iOS draws a navigation bar: the drawer's button at the leading edge, the title in the middle (a menu:
                the thread's sheet), Open pane at the trailing edge, each button a ghost, on the ground the thread's
                cards sit on (app.css). Hidden while the drawer's open: it would sit over the drawer's edge. */}
            <div className={`app__mobilebar ${drawer ? 'is-covered' : ''}`}>
              <BaseUI.Drawer.Trigger render={<Button className="app__barbutton" aria-label="Projects" />}><ListIcon size={20} aria-hidden /></BaseUI.Drawer.Trigger>
              {active ? (
                <button type="button" className="app__mobiletitle" onClick={close} aria-label={previous ? `Back to thread${back ? ` · ${back.title}` : ''}` : `Close ${active.label}`}>
                  <ArrowLeftIcon size={14} aria-hidden /><span className="app__mobiletitle-text">{active.label}</span>
                </button>
              ) : thread && machine
                ? (
                  <BaseUI.Drawer.Trigger handle={sheetHandle} className="app__mobiletitle" aria-label={`${threadName}${machine.id === 'local' ? '' : ` on ${markWords(machine)}`}: the thread's tools`}>
                    <StatusGlyph status={thread.status} quiet={thread.quiet} /><span className="app__mobiletitle-text">{threadName}</span><MachineMark machine={machine} /><CaretDownIcon size={11} weight="bold" aria-hidden />
                  </BaseUI.Drawer.Trigger>
                )
                : <span className="app__mobiletitle">{registry.app.name}</span>}
              {/* With a thread: its panes to open, each a card in the row, scrolled to as it opens; New thread is in
                  the drawer's head. Without one, New thread. */}
              {!active && thread && machine
                ? (
                  <PaneOpenMenu machine={machine} thread={thread} source="bar" trigger={<Button className="app__barbutton" aria-label="Open pane" />}
                    disabled={<Button className="app__barbutton" aria-label="Open pane" disabled><PanePlusIcon size={20} aria-hidden /></Button>}>
                    <PanePlusIcon size={20} aria-hidden />
                  </PaneOpenMenu>
                )
                : <Button className="app__barbutton" onClick={() => openNewThread()} aria-label="New thread"><NotePencilIcon size={20} aria-hidden /></Button>}
              {overlay && <AppMenuButton narrow />}
            </div>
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
                <BaseUI.Drawer.Popup ref={drawerPopup} className="app__sidebar" aria-label="Projects"
                  initialFocus={popupFocus(drawerPopup, () => drawerPopup.current?.querySelector<HTMLElement>('.superego-list-item.is-selected[tabindex]'))}
                  finalFocus={() => {
                    const back = !picked.current
                    picked.current = false
                    if (leaving.current) { leaving.current = false; return promptField() ?? back }
                    return back
                  }}
                  onClick={(event) => {
                    const item = (event.target as HTMLElement).closest('.superego-list-item')
                    if (item && !item.hasAttribute('data-drawer-keep')) { picked.current = true; setDrawer(false) }
                  }}>
                  <BaseUI.Drawer.Content className="app__drawer-content">{sidebarBody}</BaseUI.Drawer.Content>
                </BaseUI.Drawer.Popup>
              </BaseUI.Drawer.Viewport>
            </BaseUI.Drawer.Portal>
            </BaseUI.Drawer.Root>
          )}
          {holding ? <Bundle />
            : active ? <div className="sheet sheet--page" data-destination={active.id}>
            <Contained key={active.id} name={active.owner.extension} scope={styleScope(active.owner)}><active.component close={close} /></Contained>
          </div> : draft ? <ThreadDraftView key={draftId(draft)} machine={machines.find((m) => m.id === draft.machine)} draft={draft} />
            : selection && thread && machine
            ? (
              <StripSlot.Provider value={narrow ? null : strip}><SwipeEdgeRef.Provider value={narrow ? setSwipeEdgeHost : null}>
                <ThreadView key={`${selection.machine}/${selection.thread}`} machine={machine} thread={thread} />
              </SwipeEdgeRef.Provider></StripSlot.Provider>
            )
            // The sidebar can select a remembered thread before its machine has sent a list this session.
            : selection && machine && (!isReadable(machine) || !allThreads[machine.id])
            ? <div className="sheet sheet--page"><div className="app__empty">
                {isReadable(machine) ? 'Loading…' : <ThreadConnection key={machine.id} machine={machine} />}
              </div></div>
            : setup ? <div className="sheet sheet--page"><SetupPage key={setup} machine={setup} /></div>
            : <div className="sheet sheet--page"><div className="app__empty">Select or start a thread.</div></div>}
          <BundleNotice />
        </main>}
        {tab !== 'settings' && !holding && !narrow && where && viewsIn(registry, threadPlaced, 'beside', where).length > 0 && (
          <aside className="app__beside"><PlacedViews place="beside" machine={machine} thread={thread} frame={withMenuButton('beside', where)} /></aside>
        )}
      </div>
      {narrow && sheetMachine && sheetThread && <ThreadSheet machine={sheetMachine} thread={sheetThread} open={sheet.open} onOpenChange={setSheet} handle={sheetHandle} container={app} />}
      {/* One Settings, wide or narrow: the window crossing between them keeps what's being done in it. */}
      {settings.open && <SettingsView machines={machines} onClose={settings.close} place={narrow ? 'dialog' : settingsPlace} />}
      {palette && <Palette onClose={() => setPalette(false)} />}
      {navigator && <AllThreads key={`${navigator.archived}/${navigator.snoozed}`} archived={navigator.archived} snoozed={navigator.snoozed} onClose={() => setNavigator(false)} />}
      {panePicker && where && <PanePicker machine={where.machine} thread={where.thread} onClose={() => setPanePicker(false)} />}
      <Slot name="overlay" props={{}} />
      {/* Other threads' asks, for whatever shows them (useThreadAsks: a lead's board). */}
      <WatchedAsks />
      <UnsavedFiles />
      <LayoutViews />
      <LayoutEditor />
      <HotkeyHints />
      {inspecting && <InspectLayer where={tab === 'settings' ? undefined : selection ? { machine: selection.machine, thread: selection.thread } : undefined} />}
      {log && <ActionLog router={registry.router.router} onClose={() => setLog(false)} />}
      {newThread.start && <NewThreadDialog start={newThread.start} projects={model.all} onClose={newThread.close} />}
      {newProject.start && <NewProjectDialog start={newProject.start} onClose={newProject.close} />}
      {editProject.at && <EditProjectDialog at={editProject.at} onClose={editProject.close} />}
    </div>
    </OverflowProvider>
  )
}

/**
 * The sidebar's button, right after the window's buttons (macOS's traffic lights; elsewhere, the app menu's):
 * collapses the open sidebar to its column and expands it again, a hidden one coming back collapsed (⌘/).
 */
function SidebarButton({ shown, onToggle }: { shown: SidebarShown; onToggle(): void }) {
  const keys = useShortcut('app.sidebar')
  return (
    <IconButton label={shown === 'open' ? 'Collapse sidebar' : shown === 'collapsed' ? 'Expand sidebar' : 'Show sidebar'} keys={keys} className="app__sidebar-button" onClick={onToggle}>
      <SidebarSimpleIcon size={16} aria-hidden />
    </IconButton>
  )
}

/** Back and forward, as a browser has them: at the sidebar's edge while it shows, else after its button. */
function BackForward() {
  const { canBack, canForward } = useHistory()
  const dispatch = useDispatch()
  const backKeys = useShortcut('app.back')
  const forwardKeys = useShortcut('app.forward')
  const go = (id: string) => void dispatch(id, {}, { source: 'titlebar' }).catch((error) => console.error(error))
  return (
    <span className="app__history">
      <IconButton variant="ghost" label="Back" keys={backKeys} className="app__back" disabled={!canBack} onClick={() => go('app.back')}>
        <ArrowLeftIcon size={15} aria-hidden />
      </IconButton>
      <IconButton variant="ghost" label="Forward" keys={forwardKeys} className="app__forward" disabled={!canForward} onClick={() => go('app.forward')}>
        <ArrowRightIcon size={15} aria-hidden />
      </IconButton>
    </span>
  )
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
    // The setting's part of the scale: @superegotools/ui's styles multiply it by the device's (bigger on a phone).
    style.setProperty('--superego-text-size', String(textScale(textSize)))
  }, [interfaceFont, monoFont, textSize])
  // The themes for code and the terminal, and the accent everything takes its colour from (--superego-accent in
  // @superegotools/ui's styles): the user's, else the themes'.
  useThemeStyle()
}

/**
 * Key presses to the actions bound to them, and the shortcuts bound now told to the main process: a page in a pane
 * (a Browser pane's) that has the keyboard gets key presses before this window could, so the main process takes
 * these ones first and hands them back (`app.key`, see useAppEvents). Answers `runKeys`, which runs the action bound
 * to a shortcut, through the same router the palette and other code dispatch through; with two on one shortcut, the
 * first registered wins (Settings → Shortcuts shows the clash). It says whether one ran. A key press something in the page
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
      // Taken already by what has the focus (a field's own key, All threads' ⌃D): handled once, there.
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
  // Whether a machine takes a window's claim on an act (pane-acts.tsx), as it is when one's asked.
  const machines = useMachines()
  const machinesNow = useRef(machines)
  machinesNow.current = machines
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
      // A machine asks for an act in a pane drawn here (pane-acts.tsx): answered by the pane, or not at all.
      if (event.method === 'pane.act') return answerPaneAct(event, (machine, params) => registry.router.dispatch('pane.answer', params, { machine, source: 'pane' }), has(machinesNow.current.find((m) => m.id === event.machine), 'pane-claim'))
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
