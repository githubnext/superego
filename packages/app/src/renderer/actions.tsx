// The window's side of actions. Window actions run here with the shell's context; machine and app actions are
// forwarded to where they run (see `dispatch`). Every dispatch from this window is logged, and the log is one action
// away (Show action log).
import { useEffect, useState } from 'react'
import { bool, createRouter, int, isAway, isStart, placeKey, lit, obj, offers, opt, str, type Router, union, type ActionDef, type ActionInfo, type ActionLogEntry, type AppConfig, type SettingsSnapshot, type Exposure, type Json, type JsonSchema, type Static } from '@superegotools/protocol'
import { Dialog } from '@superegotools/ui'
import type { HandoffDraftResult, Pane, ReturnedMessage, ThreadInfo } from '@superegotools/protocol'
import { awake } from './away.tsx'
import { closeWaking, isHeld, isWaking, openWaking } from './waking-panes.ts'
import { isLive, isWakeable, resting } from './machine-state.ts'
import type { MachineEntry } from '../shared/bridge.ts'
import { APP, PANE_KEEP_THREAD, PANE_LAYOUT, type PaneLayout } from '../shared/app-settings.ts'
import type { NewProjectStart, NewThreadStart, ProjectAt, Selection, ThreadDraft } from './state.tsx'
import { stepBeside, type Project, type SidebarSteps } from './projects.ts'
import { isPinned, pinAt, PINS, pinsOf, unpin, type Pin } from './pins.ts'
import { askFocus, focusBeside, focusPrompt, focusThread } from './focus.ts'
import { scrollHalfPage } from './scroll.ts'
import { startRename } from './rename.ts'
import { threadMention } from './thread-mention.ts'
import { copyText } from './copy-text.ts'
import { draftId } from './history.ts'
import { readLocalState, setLocalState, windowState } from './local-state.ts'
import { MACHINES } from './settings/tabs.ts'
import { giveBack } from './returned.ts'
import { watched } from './client.ts'
import { clearProblem, reportProblem } from './machine-problems.ts'
import { openSetup } from './Setup.tsx'
import { forgetAsked, noteAsked } from './asked-here.ts'
import { askGiveUp } from './away-asks.tsx'
import { beforeThread, columnOrder, moveColumn } from './pane-order.ts'
import { maximizedStore, THREAD_COLUMN, toggleMaximized } from './maximized.ts'
import { matchesMedia, NARROW, TABLET_PORTRAIT } from './media.ts'
import { reveal } from './reveal.ts'
import { GONE_FROM_CONTEXT, withGone } from './gone.ts'
import { leaveUnsaved, unsavedInPane } from './unsaved-files.tsx'
import { toggleHotkeyHints } from './hotkey-hints.tsx'
import { hasPaneAct, runPaneAct } from './pane-acts.tsx'
import { isMinimized, setMinimized } from './minimized-panes.ts'
import { localFocus, noteLocalFocus } from './pane-focus.ts'

/** What a window action gets besides its parameters. */
export type WindowContext = {
  app: AppConfig
  machines: MachineEntry[]
  selection: Selection | undefined
  select(selection: Selection | undefined): void
  /** Settings: at a tab (its target, see settings/tabs.ts), or as it was left. */
  openSettings(at?: string): void
  newThread(start?: NewThreadStart): void
  /** An empty conversation in the main area, a thread not started yet (`useShell().draftThread`). */
  draftThread(draft: ThreadDraft): void
  /** The New project dialog, starting as `start` says. */
  newProject(start?: NewProjectStart): void
  /** The Edit project dialog, for a project on a machine. */
  editProject(at: ProjectAt): void
  togglePalette(): void
  showLog(): void
  toggleInspect(): void
  /** The thread a selection points at, as the window has it. */
  threadOf(selection: Selection): ThreadInfo | undefined
  /** Every machine's threads by project, newest first (projects.ts): what ⌘U and ⌘. walk. */
  projects: Project[]
  /** What the sidebar steps through, as it shows them now (⌘⇧[ and ⌘⇧]). */
  steps: SidebarSteps
  /** The projects the sidebar lists, by id, in its order (⌘1–⌘9 go to them). */
  projectsShown(): string[]
  /**
   * Open a project the sidebar lists, as a click on its row does: its conversation (`front`: its own panes, Lead's board,
   * in front). Throws when it isn't listed.
   */
  openProject(id: string, front?: boolean): Promise<void>
  /** The project the sidebar lists the shown thread under, by id (a lane is its conversation's project's). */
  projectShown(): string | undefined
  toggleSidebar(): void
  /** Show the sidebar (shown if it was hidden; on a phone, its drawer opened) and focus its selected row, else its first. */
  focusSidebar(): void
  /** The keyboard from the sidebar back to the prompt; on a phone, its drawer closed first (the prompt is behind it). */
  leaveSidebar(): void
  /**
   * Open or close ⌘L's navigator; `archived`, opened (open still, if it was) with the archived threads listed too;
   * `snoozed`, opened on its Snoozed view.
   */
  toggleNavigator(options?: { archived?: boolean; snoozed?: boolean }): void
  /** The picker of panes to open beside the selected thread (⌘⇧P). */
  togglePanePicker(): void
  /** Back and forward through the threads (and Settings) this window has shown. */
  back(): void
  forward(): void
  /** One of the app's settings as it is now (`useAppSetting` in components). */
  appSetting<T extends Json>(key: string): T | undefined
  dispatch: Dispatch
}

/** A window action's context, what went from it before 5.75 (`sidebar`, `lastThread`, `fold`) refusing with a word (gone.ts). */
const contextOf = (context: WindowContext) => withGone(context, GONE_FROM_CONTEXT, 'context')

/**
 * Run an action by id, wherever it runs: a window action here; an app action in the main process; a machine action on
 * `options.machine`, else the selected thread's machine, else this computer. A thread action takes the selected
 * thread when its `id` isn't given.
 */
export type Dispatch = (id: string, params?: Record<string, unknown>, options?: { source?: string; machine?: string }) => Promise<unknown>

/**
 * An action that runs in the window. `when` says whether it applies now (a thread is selected, a pane has the focus):
 * keys and the palette offer it only then. Dispatching it from code runs it regardless.
 */
export type WindowAction = ActionDef<any, unknown, WindowContext> & { when?: (context: WindowContext) => boolean }

/**
 * Define a window action: with a pi-schema `params`, `run` gets them typed, and the window's context. `runs` is the
 * window's; `when`, if given, says when keys and the palette offer it.
 */
export function defineWindowAction<S extends JsonSchema | undefined = undefined, R = unknown>(
  def: Omit<ActionInfo, 'params' | 'expose' | 'runs'> & {
    params?: S; expose?: Exposure[]
    run(params: S extends JsonSchema ? Static<S> : Record<string, never>, context: WindowContext): R | Promise<R>
    when?: (context: WindowContext) => boolean
  },
): WindowAction {
  return { expose: ['ui'], ...def, runs: 'window' } as WindowAction
}

/** `paneKey`: the params that tell a kind's panes apart (`PaneKindAbout.key`), as far as this window knows. */
export function createWindowRouter({ paneKey }: { paneKey?: (kind: string) => string[] | undefined } = {}) {
  const router = createRouter<WindowContext>()
  /** When each window action applies, for those that say. */
  const conditions = new Map<string, (context: WindowContext) => boolean>()
  /** The shell keeps this current; actions read it when they run. */
  let context: WindowContext | undefined
  /** What the app and each machine offer, by target (`APP` or a machine id). */
  const remote = new Map<string, ActionInfo[]>()
  const listeners = new Set<() => void>()
  let version = 0

  /**
   * The params of `target`'s action `id` the log keeps as `•••` (dispatched with `params`): those it says hold secrets,
   * and a secret setting's value as it's set; or all of them while the window doesn't know it (one registered after it
   * listed them: a profile's, as it loads), or knows it takes a key it doesn't say it does (a machine without `secrets`).
   */
  const secretOf = (target: string, id: string, params?: Record<string, unknown>): string[] | 'all' => {
    const action = remote.get(target)?.find((a) => a.id === id)
    if (!action) return 'all'
    if (target !== APP && UNDECLARED_SECRETS.has(id) && !offers(context?.machines.find((m) => m.id === target), 'secrets')) return 'all'
    return [...action.secret ?? [], ...(id === 'settings.set' && target !== APP && secretSetting(target, params?.key) ? ['value'] : [])]
  }

  const dispatch: Dispatch = (id, params = {}, { source = 'ui', machine } = {}) => {
    if (router.has(id)) {
      if (!context) return Promise.reject(new Error('The window is not ready'))
      return router.dispatch(id, params, context, { source })
    }
    if (machine === APP || remote.get(APP)?.some((a) => a.id === id)) {
      return router.track(id, params, source, () => window.superego.call(APP, id, params), { secret: secretOf(APP, id, params) })
    }
    const target = machine ?? (typeof params.machine === 'string' ? params.machine : undefined) ?? context?.selection?.machine ?? 'local'
    const action = remote.get(target)?.find((a) => a.id === id)
    const { machine: _machine, ...rest } = params
    let filled: Record<string, unknown> = action?.thread && rest.thread === undefined && context?.selection?.machine === target ? { ...rest, thread: context.selection.thread } : rest
    // Archiving a start gives it up: asked first while it runs, whoever asks (a menu, a key, a swipe).
    if (id === 'thread.archive' && typeof filled.thread === 'string' && isStart(filled.thread) && context?.threadOf({ machine: target, thread: filled.thread })?.status.state === 'working') {
      const start = filled.thread
      return askGiveUp(start).then((yes) => yes ? router.track(id, filled, `${source} → ${target}`, () => window.superego.call(target, 'action.run', { id, params: filled })) : null)
    }
    // Through action.run: it finds actions registered after this window connected (a profile's, as it loads).
    // Focus asked for here is this window's (pane-focus.ts): kept by the thread as where the user last was, not followed
    // by other windows (`quiet`, where the machine takes it).
    if (id === 'pane.focus' && typeof filled.thread === 'string') {
      noteLocalFocus({ machine: target, thread: filled.thread }, typeof filled.pane === 'string' ? filled.pane : undefined)
      if (offers(context?.machines.find((m) => m.id === target), 'pane-resume')) filled = { ...filled, quiet: true }
    }
    // One of those still on their way here (waking-panes.ts): this window's alone.
    if (typeof filled.pane === 'string' && isWaking(filled.pane)) {
      if (id === 'pane.focus') return Promise.resolve(null)
      if (id === 'pane.close') { closeWaking(filled.pane); return Promise.resolve(null) }
    }
    const run = () => window.superego.call(target, 'action.run', { id, params: filled })
    // A pane picked where the machine rests: it's woken for it, and the pane's place says so until it's there. One that
    // couldn't be opened, picked again, is tried again there.
    if (id === 'pane.open' && typeof filled.thread === 'string' && typeof filled.kind === 'string') {
      const at = { machine: target, thread: filled.thread }
      const pane = { kind: filled.kind, ...(typeof filled.title === 'string' ? { title: filled.title } : {}), ...(filled.params === undefined ? {} : { params: filled.params as Json }), key: paneKey?.(filled.kind) }
      const entry = context?.machines.find((m) => m.id === target)
      if ((resting(entry) && !isAway(filled.thread)) || isHeld(at, pane)) {
        return router.track(id, filled, `${source} → ${target}`, () => openWaking(at, pane, {
          panes: context?.threadOf(at)?.panes ?? [],
          wake: () => awake(dispatch, context?.machines.find((m) => m.id === target), 'panes'),
          open: () => run() as Promise<Pane | null>,
        }), { secret: secretOf(target, id, filled) })
      }
    }
    // A machine put away from here: what that asks over the window is asked in this one (asked-here.ts).
    const put = id === 'machine.delete' ? `${String(filled.id)}/`
      : id === 'thread.archive' && typeof filled.thread === 'string' && context?.machines.find((m) => m.id === target)?.thread === filled.thread ? placeKey({ machine: target, thread: filled.thread }) : undefined
    if (put) noteAsked(put)
    const focus = id === 'pane.open' ? askFocus() : undefined
    const ran = router.track(id, filled, `${source} → ${target}`, run, { secret: secretOf(target, id, filled) })
    if (put) void ran.then(() => {}, () => forgetAsked(put))
    // A pane opened from this window was asked for here: the focus goes into it. (The agent's open beside, unfocused.)
    if (focus) void ran.then((pane) => {
      const opened = (pane as { id?: string } | null)?.id
      if (!opened) return
      // Open already, and minimized here: back in the row.
      if (typeof filled.thread === 'string') setMinimized({ machine: target, thread: filled.thread, pane: opened }, false)
      focus(opened)
    }, () => {})
    // A stop from this window gives the messages you'd queued back to the thread's composer here, to write again: this
    // window's, as it pressed Stop (one window, so they come back once). An older daemon answers null: they're gone.
    if (id === 'thread.stop' && typeof filled.thread === 'string') {
      const thread = filled.thread
      void ran.then((stopped) => giveBack(target, thread, (stopped as { returned?: ReturnedMessage[] } | null)?.returned ?? []), () => {})
    }
    return ran
  }

  /** Cached `all(machine)` results per `version`, so `useActions` / `useBindings` share one array while nothing changes. */
  const allCache = new Map<string | undefined, ActionInfo[]>()
  const bump = () => {
    version++
    allCache.clear()
    for (const listener of listeners) listener()
  }

  return {
    router,
    dispatch,
    /** Add a window action; the returned function removes it again. */
    register(action: WindowAction): () => void {
      const { when, ...def } = action
      const off = router.register({ ...def, runs: 'window' })
      if (when) conditions.set(action.id, when)
      bump()
      return () => { off(); if (conditions.get(action.id) === when) conditions.delete(action.id); bump() }
    },
    /**
     * Whether keys and the palette offer `id` now: an action elsewhere always; a window action while its `when` holds.
     * `over`: asked of the context with these instead (`{ selection: undefined }`: whatever thread is shown).
     */
    offered(id: string, over?: Partial<Omit<WindowContext, 'dispatch'>>): boolean {
      const when = conditions.get(id)
      if (!when) return true
      if (!context) return false
      try { return when(over ? contextOf({ ...context, ...over }) : context) } catch (error) { console.error(`${id}: when failed`, error); return false }
    },
    setContext(next: Omit<WindowContext, 'dispatch'>) { context = contextOf({ ...next, dispatch }) },
    /** Fetch what `target` offers (`APP`, or a connected machine's id). */
    async load(target: string) {
      const what = 'Fetching its actions'
      try {
        remote.set(target, await window.superego.call(target, 'action.list', {}) as ActionInfo[])
      } catch (error) {
        return reportProblem(target, what, error)
      }
      clearProblem(target, what)
      bump()
    },
    secretOf,
    /** Every action this window can dispatch: its own, the app's, and `machine`'s. */
    all(machine?: string): ActionInfo[] {
      const cached = allCache.get(machine)
      if (cached) return cached
      const list = [...router.list(), ...(remote.get(APP) ?? []), ...(machine ? remote.get(machine) ?? [] : [])]
      allCache.set(machine, list)
      return list
    },
    /** The machine an action of a machine's runs on unless said: the selected thread's. */
    selectedMachine: (): string | undefined => context?.selection?.machine,
    /** Changes whenever what `all` returns may have. */
    version: () => version,
    onChange(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
}
export type WindowRouter = ReturnType<typeof createWindowRouter>

/**
 * Actions a machine without the `secrets` feature (0.1.10) takes a key or a sign-in's answer with, without saying
 * which of their params hold it (`ActionInfo.secret`): the log keeps all their params as `•••`.
 */
const UNDECLARED_SECRETS = new Set(['auth.signIn', 'auth.respond', 'providers.save'])

/**
 * Whether `machine`'s setting `key` holds a secret: one kept as a secret, or (a 0.1.10 machine's, before `secrets`) a
 * text field it masks, where keys were kept; any, while the window doesn't have that machine's settings (Settings
 * shows them).
 */
function secretSetting(machine: string, key: unknown): boolean {
  const snapshot = watched<SettingsSnapshot>(machine, 'settings.watch', {})
  const setting = snapshot?.sections.flatMap((s) => s.settings).find((s) => s.key === key)
  if (!snapshot || !setting) return true
  return setting.type === 'secret' || (setting.type === 'string' && (setting as { secret?: boolean }).secret === true)
}

/** The dev server's restart endpoint, defined only when the window is served by it (see dev-packages.ts). */
declare const __SUPEREGO_DEV_SERVER__: string | undefined

/** The selected thread's pane layout: its own, else the app's default. */
const paneLayoutOf = (c: WindowContext): PaneLayout =>
  (c.selection && c.threadOf(c.selection)?.paneLayout) || (c.appSetting<PaneLayout>(PANE_LAYOUT) ?? 'stack')

/** The shell's own actions. Extensions add theirs with `superego.action`. */
export const coreActions = (app: AppConfig): WindowAction[] => [
  defineWindowAction({ id: 'app.palette', title: 'Commands', keys: 'mod+k', run: (_p, c) => c.togglePalette() }),
  defineWindowAction({
    id: 'app.navigator', title: 'All threads', keys: 'mod+l',
    description: '`archived`: opened (not toggled) with the archived threads listed too, as ⌥A in it does; `snoozed`: opened on the snoozed threads, as ⌥S does',
    params: obj({ archived: opt(bool()), snoozed: opt(bool()) }),
    run: ({ archived, snoozed }, c) => c.toggleNavigator({ archived, snoozed }),
  }),
  // The panes the selected thread can open, as its pane menu has them: only while one is shown.
  defineWindowAction({
    id: 'pane.pick', title: 'Open a pane…', keys: 'mod+shift+p',
    when: (c) => Boolean(c.selection && c.threadOf(c.selection)),
    run: (_p, c) => { if (c.selection && c.threadOf(c.selection)) c.togglePanePicker() },
  }),
  defineWindowAction({ id: 'app.sidebar', title: 'Collapse or expand sidebar', keys: 'mod+/', run: (_p, c) => c.toggleSidebar() }),
  // A project the sidebar lists, by its place there (`index`, from 1) or its id: its conversation, as its row opens it.
  defineWindowAction({
    id: 'project.goto', title: 'Go to a project',
    description: '`index`: its place in the sidebar, from 1; or `project`: its id. `front`: its conversation’s own panes (Lead’s board) in front',
    params: obj({ index: opt(int()), project: opt(str()), front: opt(bool()) }),
    run: ({ index, project, front }, c) => {
      const id = project ?? (index !== undefined ? c.projectsShown()[index - 1] : undefined)
      if (!id) throw new Error(project === undefined && index !== undefined ? `The sidebar lists no project ${index}` : 'Name a project, by `index` or `project`')
      return c.openProject(id, front)
    },
  }),
  // ⌘1–⌘9: the projects in the sidebar's order.
  ...Array.from({ length: PROJECT_KEYS }, (_, i) => defineWindowAction({
    id: `project.goto${i + 1}`, title: `Go to project ${i + 1}`, keys: `mod+${i + 1}`,
    when: (c) => c.projectsShown().length > i,
    run: (_p, c) => c.dispatch('project.goto', { index: i + 1 }, { source: 'keys' }),
  })),
  // Through the threads the window's sidebar lists, as it shows them; and between its projects, each at its conversation.
  defineWindowAction({ id: 'thread.next', title: 'Next thread', keys: 'mod+shift+]', run: (_p, c) => stepThread(c, 1) }),
  defineWindowAction({ id: 'thread.previous', title: 'Previous thread', keys: 'mod+shift+[', run: (_p, c) => stepThread(c, -1) }),
  defineWindowAction({ id: 'project.next', title: 'Next project', run: (_p, c) => stepProject(c, 1) }),
  defineWindowAction({ id: 'project.previous', title: 'Previous project', run: (_p, c) => stepProject(c, -1) }),
  // Where this window has been, as a browser goes back and forward.
  defineWindowAction({ id: 'app.back', title: 'Back', keys: 'mod+[', run: (_p, c) => c.back() }),
  defineWindowAction({ id: 'app.forward', title: 'Forward', keys: 'mod+]', run: (_p, c) => c.forward() }),
  // Focus: the region beside (sidebar, thread, each pane), and the prompt.
  defineWindowAction({ id: 'focus.left', title: 'Focus the region to the left', keys: 'mod+alt+arrowleft', run: () => focusBeside(-1) }),
  defineWindowAction({ id: 'focus.right', title: 'Focus the region to the right', keys: 'mod+alt+arrowright', run: () => focusBeside(1) }),
  defineWindowAction({ id: 'focus.prompt', title: 'Focus the prompt', keys: 'ctrl+i', run: () => focusPrompt() }),
  // ⌃T: the keyboard in the sidebar, on its selected row (shown first, if it was hidden); pressed there, back to the
  // prompt (a phone's drawer closed first). Esc there goes back too (Shell.tsx).
  defineWindowAction({
    id: 'focus.sidebar', title: 'Focus the sidebar', keys: 'ctrl+t',
    run: (_p, c) => { if (document.activeElement?.closest('.app__sidebar')) c.leaveSidebar(); else c.focusSidebar() },
  }),
  defineWindowAction({ id: 'focus.thread', title: 'Focus the thread', run: () => focusThread() }),
  // The column the user is in (last pressed on or focused; the thread from its prompt) scrolls half a page.
  defineWindowAction({ id: 'scroll.down', title: 'Scroll down half a page', keys: 'ctrl+d', run: () => scrollHalfPage(1) }),
  defineWindowAction({ id: 'scroll.up', title: 'Scroll up half a page', keys: 'ctrl+u', run: () => scrollHalfPage(-1) }),
  // Within a thread: the thread itself, then each pane beside it.
  defineWindowAction({ id: 'pane.next', title: 'Next pane', keys: 'ctrl+tab', run: (_p, c) => stepPane(c, 1) }),
  defineWindowAction({ id: 'pane.previous', title: 'Previous pane', keys: 'ctrl+shift+tab', run: (_p, c) => stepPane(c, -1) }),
  // The focused pane a place along, as dragging its tab in the strip moves it; the thread stays first.
  defineWindowAction({ id: 'pane.moveLeft', title: 'Move pane left', keys: 'mod+alt+shift+arrowleft', when: (c) => Boolean(paneMove(c, -1)), run: (_p, c) => movePane(c, -1) }),
  defineWindowAction({ id: 'pane.moveRight', title: 'Move pane right', keys: 'mod+alt+shift+arrowright', when: (c) => Boolean(paneMove(c, 1)), run: (_p, c) => movePane(c, 1) }),
  // In the pane with the keyboard, by its own handlers (pane-acts.tsx): the ones its agent's acts go through too. An
  // editor's Go to line…; Changes' next and previous change.
  defineWindowAction({ id: 'pane.goToLine', title: 'Go to line…', keys: 'mod+alt+g', when: (c) => Boolean(paneActHere(c, 'goToLine')), run: (_p, c) => runPaneActHere(c, 'goToLine', {}) }),
  defineWindowAction({ id: 'pane.nextChange', title: 'Next change', keys: 'alt+arrowdown', when: (c) => Boolean(paneActHere(c, 'step')), run: (_p, c) => runPaneActHere(c, 'step', { by: 1 }) }),
  defineWindowAction({ id: 'pane.previousChange', title: 'Previous change', keys: 'alt+arrowup', when: (c) => Boolean(paneActHere(c, 'step')), run: (_p, c) => runPaneActHere(c, 'step', { by: -1 }) }),
  // The panes side by side, scrolling past the window's edge, or stacked in one column, for the selected thread: `layout`, else the other one.
  defineWindowAction({
    id: 'pane.layout', title: 'Toggle stacked panes', keys: 'mod+shift+\\',
    params: obj({ layout: opt(union([lit('scroll'), lit('stack')])) }),
    run: ({ layout }, c) => {
      const next: PaneLayout = layout ?? (paneLayoutOf(c) === 'stack' ? 'scroll' : 'stack')
      const thread = c.selection && c.threadOf(c.selection)
      // A daemon from before per-thread layouts: the default, for every thread, as then.
      return thread && offers(c.machines.find((m) => m.id === c.selection!.machine), 'pane-layout')
        ? c.dispatch('pane.setLayout', { thread: thread.id, layout: next }, { machine: c.selection!.machine, source: 'panes' })
        : c.dispatch('app.settings.set', { key: PANE_LAYOUT, value: next }, { machine: APP, source: 'panes' })
    },
  }),
  // Scrolled, the thread kept at the left while its panes scroll beside it: `keep`, else the other way.
  defineWindowAction({
    id: 'pane.keepThread', title: 'Keep thread in view',
    params: obj({ keep: opt(bool()) }),
    when: (c) => paneLayoutOf(c) !== 'stack',
    run: ({ keep }, c) => c.dispatch('app.settings.set', {
      key: PANE_KEEP_THREAD, value: keep ?? !keepsThread(c),
    }, { machine: APP, source: 'panes' }),
  }),
  // Another window (in a browser, another tab), starting as a copy of this one: the same thread and sidebar, shown or hidden,
  // from where each goes its own way.
  defineWindowAction({
    id: 'app.newWindow', title: 'New window', keys: 'mod+shift+n',
    run: async () => { if (window.superego.web) window.open(location.href, '_blank'); else await window.superego.call(APP, 'app.newWindow', { state: windowState() }) },
  }),
  // In dev only: restart the window's dev server so packages linked since it started resolve (see dev-packages.ts).
  ...(typeof __SUPEREGO_DEV_SERVER__ === 'string' ? [defineWindowAction({
    id: 'app.reloadPackages', title: 'Reload, picking up new packages', 
    run: async () => {
      const answer = await fetch(__SUPEREGO_DEV_SERVER__, { method: 'POST' })
      if (!answer.ok) throw new Error(`The dev server didn't restart (${answer.status})`)
    },
  })] : []),
  defineWindowAction({ id: 'app.settings', title: 'Settings', keys: 'mod+,', run: (_p, c) => c.openSettings() }),
  // Another machine's Superego, updated from its own checkout there. Its progress shows in Settings → Manage machines…
  defineWindowAction({
    id: 'machine.update', title: `Update ${app.name} on a machine`,
    params: obj({ machine: opt(str()) }),
    when: (c) => c.machines.some(updates),
    run: async ({ machine }, c) => {
      const id = machine ?? updatable(c)
      // Settings, at Machines, where the update's output shows.
      c.openSettings(MACHINES)
      if (!id) return
      await window.superego.call(APP, 'app.updateMachine', { machine: id })
    },
  }),
  // What holding ⌘ (Ctrl) shows, kept up without holding it: for whoever can't hold a key, or wants them to stay.
  defineWindowAction({ id: 'app.hotkeys', title: 'Show shortcuts on controls', run: () => toggleHotkeyHints() }),
  defineWindowAction({ id: 'app.inspect', title: 'Inspect views', keys: 'mod+shift+i', run: (_p, c) => c.toggleInspect() }),
  defineWindowAction({ id: 'app.log', title: 'Show action log', run: (_p, c) => c.showLog() }),
  // First-run setup again, where it shows: with nothing selected.
  defineWindowAction({ id: 'app.setup', title: 'Set up models…', run: (_p, c) => { c.select(undefined); openSetup() } }),
  // Panes of the selected thread.
  defineWindowAction({
    // The pane with the focus; the focus moves left, to the pane before it or the thread. The thread itself stays.
    id: 'pane.closeFocused', title: 'Close pane', keys: 'mod+w',
    run: async (_p, c) => {
      const thread = c.selection && c.threadOf(c.selection)
      if (!c.selection || !thread?.panes?.length) return
      const { columns, index, id } = paneRow(c, thread)
      if (index < 0 || id === THREAD_COLUMN) return
      // Its edits not yet saved asked about first (unsaved-files.tsx).
      if (!await leaveUnsaved(unsavedInPane(c.selection.machine, c.selection.thread, id))) return
      const left = columns[index - 1]
      const focus = askFocus()
      await c.dispatch('pane.close', { thread: c.selection.thread, pane: id }, { machine: c.selection.machine, source: 'panes' })
      focus(left === THREAD_COLUMN ? undefined : left)
    },
  }),
  // A column (the thread's or a pane's) over the whole of the thread's area for a while (see maximized.ts), and back:
  // `column`, else the focused one.
  defineWindowAction({
    id: 'pane.maximize', title: 'Maximize or restore column', keys: 'mod+shift+enter',
    description: '`column`: a pane\'s id, or `thread` for the thread\'s own; else the one with the focus',
    params: obj({ column: opt(str()) }),
    when: (c) => Boolean(maximizable(c)),
    run: ({ column }, c) => {
      const at = maximizable(c)
      if (!at) return
      maximizedStore.set((all) => toggleMaximized(all, at.key, at.panes, column, focusedColumn(c, at.thread) ?? THREAD_COLUMN))
    },
  }),
  defineWindowAction({
    id: 'thread.startRename', title: 'Rename thread…', 
    run: (_p, c) => { if (c.selection) startRename(c.selection.machine, c.selection.thread) },
  }),
  // The ref an @ mention of the thread writes (`@thread:42`, `@thread:workbox/42`), on the clipboard: `thread` on
  // `machine`, else the selected thread. Answers the ref.
  defineWindowAction({
    id: 'thread.copyRef', title: 'Copy thread ref',
    description: 'As an @ mention writes it, to paste into another thread',
    params: obj({ machine: opt(str()), thread: opt(str()) }),
    when: (c) => Boolean(c.selection),
    run: async ({ machine, thread }, c) => {
      const at = machine && thread ? { machine, thread } : c.selection
      if (!at) throw new Error('No thread to copy the ref of')
      const entry = c.machines.find((m) => m.id === at.machine)
      if (!entry) throw new Error(`No machine ${at.machine} in this window`)
      const ref = threadMention(entry, at.thread)
      await copyText(ref)
      return { ref }
    },
  }),
  // Pins are the app's (see pins.ts): `thread` on `machine`, else the selected thread.
  defineWindowAction({
    id: 'thread.pin', title: 'Pin thread',
    description: 'To the top of the sidebar; pinned already, `at` moves it (0 is first)',
    params: obj({ machine: opt(str()), thread: opt(str()), at: opt(int()) }),
    when: (c) => Boolean(c.selection && pinnable(c, c.selection) && !isPinned(pinsNow(c), c.selection)),
    run: ({ machine, thread, at }, c) => setPins(c, pinAt(pinsNow(c), pinOf(c, { machine, thread }), at)),
  }),
  defineWindowAction({
    id: 'thread.unpin', title: 'Unpin thread',
    params: obj({ machine: opt(str()), thread: opt(str()) }),
    when: (c) => Boolean(c.selection && isPinned(pinsNow(c), c.selection)),
    run: ({ machine, thread }, c) => {
      const at = machine && thread ? { machine, thread } : c.selection
      if (!at) throw new Error('No thread to unpin')
      return setPins(c, unpin(pinsNow(c), at))
    },
  }),
  defineWindowAction({
    id: 'thread.new', title: 'New thread…', keys: 'mod+n',
    params: obj({}), run: (_p, c) => c.newThread(),
  }),
  // A thread not started yet, in the main area: its first message starts it (thread-draft.tsx).
  defineWindowAction({
    id: 'thread.draft', title: 'Start a thread from an empty conversation',
    description: '`machine`: where; `cwd`: the folder there; `profile`, `model`, `thinking`, `title`, `options` (for the profile): what it starts with (the user may pick another profile, model and thinking); `heading`, `note`: what its screen says of it (its heading, a line under it); `conversation`: its project\'s empty conversation, made the project\'s as it starts; `place`: a place to start it at, by its id, from `cwd` on this computer; `prompt`: initial editable composer text; `handoff`: source thread metadata for an editable sibling handoff. Nothing is made until its first message.',
    params: obj({
      machine: str(), cwd: opt(str()), profile: opt(str()), model: opt(str()), thinking: opt(str()), title: opt(str()),
      options: opt(obj({}, { open: true })), heading: opt(str()), note: opt(str()), conversation: opt(bool()), place: opt(str()),
      prompt: opt(str()),
      handoff: opt(obj({
        machine: opt(str()),
        thread: str(), title: str(), runtime: str(), at: opt(int()),
        omitted: opt(obj({ attachments: int(), images: int(), truncated: bool() })),
      })),
    }),
    run: (draft, c) => {
      const raw = draft as ThreadDraft
      const next: ThreadDraft = raw.handoff && !raw.handoff.machine
        ? { ...raw, handoff: { ...raw.handoff, machine: raw.machine } }
        : raw
      if (next.prompt) {
        const key = `draft.new.${draftId(next)}`
        if (!readLocalState<string>(key, '', { shared: true })) setLocalState(key, next.prompt, '', { shared: true })
      }
      c.draftThread(next)
    },
  }),
  // Prepare a deterministic, editable sibling handoff in an ordinary visible thread draft (no inference, no auto-send).
  defineWindowAction({
    id: 'thread.handoffSibling', title: 'Hand off to new thread…',
    description: 'Open an editable sibling handoff draft from a thread (optionally up to entry `at`). Preserves the original thread and folder, lets you pick any destination runtime or model, and sends nothing until you submit.',
    params: obj({ machine: opt(str()), thread: opt(str()), at: opt(int()) }),
    when: (c) => {
      if (!c.selection) return false
      const info = c.threadOf(c.selection)
      const machine = c.machines.find((m) => m.id === c.selection!.machine)
      return Boolean(info && isWakeable(machine, info) && !info.hidden && !info.owner && offers(machine, 'thread-handoff-draft'))
    },
    run: async ({ machine, thread, at }, c) => {
      const targetMachine = machine ?? c.selection?.machine ?? 'local'
      const targetThread = thread ?? c.selection?.thread
      if (!targetThread) throw new Error('No thread to hand off')
      await awake(c.dispatch, c.machines.find((m) => m.id === targetMachine), 'handoff')
      const built = await c.dispatch(
        'thread.handoffDraft',
        { thread: targetThread, ...(at !== undefined ? { at } : {}) },
        { machine: targetMachine, source: 'handoff' },
      ) as HandoffDraftResult
      const draft: ThreadDraft = {
        machine: targetMachine,
        cwd: built.cwd,
        title: built.title,
        heading: `Handoff from ${built.source.title}`,
        options: { worktrees: false },
        prompt: built.prompt,
        handoff: {
          machine: targetMachine,
          thread: built.source.thread,
          title: built.source.title,
          runtime: built.source.runtime,
          ...(built.source.at !== undefined ? { at: built.source.at } : {}),
          omitted: built.omitted,
        },
      }
      await c.dispatch('thread.draft', draft as unknown as Record<string, unknown>, { source: 'handoff' })
      return draft
    },
  }),
  // New project: a folder on a machine, its name and icon (NewProject.tsx); asked for one, it starts there.
  defineWindowAction({
    id: 'project.new', title: 'New project…',
    description: '`machine`, `path`: the folder to start on; `name`, `icon` (an emoji or an icon\'s name): what to start with',
    params: obj({ machine: opt(str()), path: opt(str()), name: opt(str()), icon: opt(str()) }),
    run: (start, c) => c.newProject(start),
  }),
  // Edit project: a project's name and icon (EditProject.tsx).
  defineWindowAction({
    id: 'project.edit', title: 'Edit project…',
    description: '`id`: the project; `machine`: the one to change it on (this computer unless given)',
    params: obj({ id: str(), machine: opt(str()) }),
    run: ({ id, machine }, c) => c.editProject({ machine: machine ?? 'local', id }),
  }),
  // A thread, at a place in it if asked: a tool call (`call`, its id) or a question it asks (`ask`, its id), scrolled
  // into view and lit once drawn. Settles once it's shown; fails saying why it can't be.
  defineWindowAction({
    id: 'thread.select', title: 'Show a thread',
    description: '`call`: a tool call of its to show, by its id; `ask`: a question it asks, by its id',
    params: obj({ machine: str(), thread: str(), call: opt(str()), ask: opt(str()) }),
    run: async ({ machine, thread, call, ask }, c) => {
      if (call !== undefined && ask !== undefined) throw new Error('Show a call or a question, not both')
      const shown = call !== undefined ? reveal(machine, thread, { call }) : ask !== undefined ? reveal(machine, thread, { ask }) : undefined
      c.select({ machine, thread })
      await shown
    },
  }),
]

/** A machine this app can update: another one, reached now, not one an extension looks after (that one's page does). */
const updates = (m: MachineEntry) => Boolean(m.remote) && isLive(m) && !m.owner

/**
 * The machine Update means without one named: the selected thread's, when it's another machine; else the one machine
 * running an older Superego than this computer. None when that's not one machine: Settings → Manage machines… lists them all.
 */
function updatable(c: WindowContext): string | undefined {
  const selected = c.machines.find((m) => m.id === c.selection?.machine && updates(m))
  if (selected) return selected.id
  const behind = c.machines.filter((m) => updates(m) && (m.drift?.state === 'behind' || m.drift?.state === 'unknown'))
  return behind.length === 1 ? behind[0]!.id : undefined
}

/**
 * The project `by` from the one shown in the sidebar's order (around at the ends; from none, the first or the last),
 * opened as its row opens it: its conversation.
 */
function stepProject(c: WindowContext, by: number) {
  const shown = c.projectsShown()
  if (!shown.length) return
  const index = shown.indexOf(c.projectShown() ?? '')
  const next = shown[index < 0 ? (by > 0 ? 0 : shown.length - 1) : (index + by + shown.length) % shown.length]
  return next ? c.openProject(next) : undefined
}

const pinsNow = (c: WindowContext) => pinsOf(c.appSetting(PINS))
const setPins = (c: WindowContext, pins: Pin[]) => c.dispatch('app.settings.set', { key: PINS, value: pins }, { machine: APP, source: 'pins' }).then(() => null)
/** A thread the sidebar lists: not archived, nor one no list shows (the Superego agent's). */
const pinnable = (c: WindowContext, at: Pin) => { const info = c.threadOf(at); return Boolean(info && !info.archived && !info.hidden) }
/** The thread a pin action is for: the one named, else the selected; one the sidebar lists. */
function pinOf(c: WindowContext, { machine, thread }: { machine?: string; thread?: string }): Pin {
  const at = machine && thread ? { machine, thread } : c.selection
  if (!at) throw new Error('No thread to pin')
  if (!pinnable(c, at)) throw new Error(`Only a thread the sidebar lists can be pinned, not ${at.thread} on ${at.machine}`)
  return at
}

/** How many projects ⌘1–⌘9 reach. */
const PROJECT_KEYS = 9

/** The thread `by` from the selected one in the window's sidebar, as it shows them. */
function stepThread(c: WindowContext, by: number) {
  const next = stepBeside(c.steps, c.selection, by)
  if (next) c.select(next)
}

/**
 * The column with the focus: where keyboard focus is, when it's in one (the thread's: undefined); else the one focused
 * in this window (pane-focus.ts). Keyboard focus is current; what the thread reports may still be on its way.
 */
function focusedColumn(c: WindowContext, thread: ThreadInfo | undefined): string | undefined {
  const column = (document.activeElement?.closest('.app__main [data-column]') as HTMLElement | null)?.dataset.column
  if (column) return column === 'thread' ? undefined : column
  return thread && c.selection ? localFocus(c.selection.machine, thread) : undefined
}

/** The pane the keyboard is in, of the selected thread, if it does `act` (pane-acts.tsx). */
function paneActHere(c: WindowContext, act: string) {
  const pane = (document.activeElement?.closest('.app__main [data-column]') as HTMLElement | null)?.dataset.column
  if (!c.selection || !pane || pane === 'thread') return undefined
  const where = { machine: c.selection.machine, thread: c.selection.thread, pane }
  return hasPaneAct(where, act) ? where : undefined
}

/** `act` in the pane the keyboard is in, as the user's; what it refused, logged (the pane says it). */
async function runPaneActHere(c: WindowContext, act: string, args: Record<string, Json>) {
  const where = paneActHere(c, act)
  if (!where) return
  const done = await runPaneAct(where, act, args, { by: 'user' })
  if (done && !done.ok) console.warn(`pane ${where.pane}: ${act}: ${done.message}`)
}

/** The selected thread and its panes' ids, for maximizing a column: none without panes, or in a window as narrow as a phone's. */
function maximizable(c: WindowContext) {
  const thread = c.selection && c.threadOf(c.selection)
  if (!c.selection || !thread || matchesMedia(NARROW)) return undefined
  const panes = columnsOf(c.selection.machine, thread)
  return panes.length ? { key: `${c.selection.machine}/${c.selection.thread}`, thread, panes } : undefined
}

/** A thread's panes with a column in this window, by id: not those minimized. */
const columnsOf = (machine: string, thread: ThreadInfo) => (thread.panes ?? []).map((p) => p.id).filter((pane) => !isMinimized({ machine, thread: thread.id, pane }))

const keepsThread = (c: WindowContext) => c.appSetting<boolean | null>(PANE_KEEP_THREAD) ?? !matchesMedia(TABLET_PORTRAIT)

function paneRow(c: WindowContext, thread: ThreadInfo) {
  const key = `${c.selection!.machine}/${thread.id}`
  const free = matchesMedia(NARROW) || (paneLayoutOf(c) === 'scroll' && !keepsThread(c))
  const columns = columnOrder(columnsOf(c.selection!.machine, thread), free ? beforeThread.get()[key] : undefined)
  const id = focusedColumn(c, thread) ?? THREAD_COLUMN
  return { key, free, columns, id, index: columns.indexOf(id) }
}

/** Around the row in visual order. */
async function stepPane(c: WindowContext, by: number) {
  const thread = c.selection && c.threadOf(c.selection)
  if (!c.selection || !thread?.panes?.length) return
  const { columns, index } = paneRow(c, thread)
  const column = columns[(index + by + columns.length) % columns.length]
  const next = column === THREAD_COLUMN ? undefined : column
  const focus = askFocus()
  await c.dispatch('pane.focus', { thread: thread.id, ...(next ? { pane: next } : {}) }, { machine: c.selection.machine, source: 'keys' })
  focus(next)
}

/** The focused pane of the selected thread and where it'd go, `by` a place along: none at the end, or where the machine can't. */
function paneMove(c: WindowContext, by: -1 | 1) {
  const thread = c.selection && c.threadOf(c.selection)
  const machine = c.machines.find((m) => m.id === c.selection?.machine)
  if (!c.selection || !thread?.panes?.length || !offers(machine, 'pane-move')) return
  const { key, free, columns, id, index } = paneRow(c, thread)
  const to = index + by
  if (index < 0 || !columns[to] || (!free && (index === 0 || to === 0))) return
  return { machine: c.selection.machine, thread: thread.id, key, columns, id, to }
}

async function movePane(c: WindowContext, by: -1 | 1) {
  const move = paneMove(c, by)
  if (!move) return
  const change = moveColumn(move.key, move.columns, move.id, move.to)
  if (!change) return
  // A one-step move either swaps with Thread locally or moves a pane, never both.
  await c.dispatch('pane.move', { thread: move.thread, pane: move.id, to: change.to }, { machine: move.machine, source: 'keys' })
}

/** Whether an action can run with no parameters (after the selection fills in a thread's): keys and the palette. */
export function runsBare(action: ActionInfo): boolean {
  const required = ((action.params as { required?: string[] } | undefined)?.required ?? [])
    .filter((name) => !(action.thread && (name === 'thread' || name === 'machine')))
  return required.length === 0
}

/** The action log: this window's dispatches, newest first, live. */
export function ActionLog({ router, onClose }: { router: Router<WindowContext>; onClose(): void }) {
  const [entries, setEntries] = useState<ActionLogEntry[]>(() => router.log())
  useEffect(() => router.onDispatch(() => setEntries(router.log())), [router])
  const time = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour12: false })
  return (
    <Dialog title="Action log" size="large" onClose={onClose} className="action-log">
      <table className="action-log__table">
        <thead><tr><th>time</th><th>action</th><th>from</th><th>ms</th><th>params</th></tr></thead>
        <tbody>
          {[...entries].reverse().map((e, i) => (
            <tr key={`${e.at}-${i}`} className={e.ok ? '' : 'is-error'}>
              <td>{time(e.at)}</td>
              <td>{e.id}{e.error && <div className="action-log__error">{e.error}</div>}</td>
              <td>{e.source}</td>
              <td>{e.ms}</td>
              <td><code>{e.params === undefined ? '' : JSON.stringify(e.params)}</code></td>
            </tr>
          ))}
          {entries.length === 0 && <tr><td colSpan={5} className="action-log__none">Nothing dispatched yet</td></tr>}
        </tbody>
      </table>
    </Dialog>
  )
}
