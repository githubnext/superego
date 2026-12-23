// Notifications and the app icon's count on the desktop. The app follows every machine's threads and rejected
// providers (machines.ts), so it alone decides, whatever windows are open: a notification when a thread starts wanting
// a look, or a provider rejects a machine's credentials (shared/notifications.ts's rule), unless a window is in front.
// The count leaves out the thread shown in the window with the focus (each window says what it shows: `app.shown`).
import { app, Notification } from 'electron'
import { isShared, unreadThreads, type ProviderRejection, type ThreadInfo } from '@superegotools/protocol'
import type { SettingsRegistry } from '@superegotools/settings'
import type { ThreadRef } from '../shared/bridge.ts'
import { BADGE, createNotices, desktopNotification, NOTIFY, type ThreadNotification } from '../shared/notifications.ts'
import type { Machines } from './machines.ts'

/** Its callbacks are never called while it's being made: what they reach may be made after it. */
export type NotifierOptions = {
  headless: boolean
  settings: SettingsRegistry
  machines: Pick<Machines, 'allThreads' | 'allLinks' | 'linkOf'>
  /** Whether a window has the focus: nothing shows over it. */
  windowFocused(): boolean
  /** The thread shown in the window with the focus, if one has it: being looked at. */
  lookedAt(): ThreadRef | undefined
  /** Show a thread, as clicking its notification asks. */
  open(thread: ThreadRef): void
  /** How a notification is shown, `click` run when it's clicked: Electron's (`electronNotification`) unless said. */
  show?: ShowNotification
}

/** A notification as the desktop shows it. */
export type DesktopNotification = ReturnType<typeof desktopNotification>
/** Show `notification`; run `click` when it's clicked. */
export type ShowNotification = (notification: DesktopNotification, click: () => void) => void

/** Electron's notifications (the desktop's own: Notification Center, Windows' toasts, a Linux notification service). */
function electronNotifications(): ShowNotification {
  /**
   * The notifications shown, kept until clicked or closed: one Electron lets go of (garbage collected) is taken out of
   * Notification Center, its click with it.
   */
  const shown = new Set<Notification>()
  return (content, click) => {
    if (!Notification.isSupported()) return
    const notification = new Notification(content)
    notification.on('click', () => {
      shown.delete(notification)
      click()
    })
    notification.on('close', () => shown.delete(notification))
    shown.add(notification)
    notification.show()
  }
}

export type Notifier = ReturnType<typeof createNotifier>

export function createNotifier({ headless, settings, machines, windowFocused, lookedAt, open, show = electronNotifications() }: NotifierOptions) {
  const notices = createNotices()

  /** A machine's threads as now heard. */
  function track(machine: string, threads: ThreadInfo[]) {
    for (const notice of notices.threads(machine, threads)) notify(notice)
  }
  /** A machine's providers that rejected its credentials, as now heard. */
  function rejected(machine: string, rejections: ProviderRejection[]) {
    for (const notice of notices.rejections(machine, rejections)) notify(notice)
  }

  let badge = 0
  /**
   * The app icon's count (the Dock's on macOS): every machine's unread threads, but the one shown in the window with
   * the focus (being looked at), while the setting is on. On macOS it shows only with the app allowed to notify.
   * Headless (tests), nothing shows: a test may read it in `globalThis.superegoBadge`.
   */
  function refreshBadge() {
    if (!app.isReady()) return
    const count = settings.get(BADGE) === true ? unreadThreads(machines.allThreads(), lookedAt()).length : 0
    if (count === badge) return
    badge = count
    if (headless) (globalThis as { superegoBadge?: number }).superegoBadge = count
    else app.setBadgeCount(count)
  }

  /**
   * Show a notification, while the setting is on and no window has the focus; clicking it shows the thread. Headless
   * (tests), nothing shows: a test may collect them in `globalThis.superegoNotifications`.
   */
  function notify(notice: ThreadNotification) {
    if (settings.get(NOTIFY) !== true || windowFocused()) return
    if (headless) return void (globalThis as { superegoNotifications?: ThreadNotification[] }).superegoNotifications?.push(notice)
    // One made for a thread is that thread's: naming it would say its title twice.
    const several = machines.allLinks().filter((link) => link.state === 'connected' && isShared(link.entry())).length > 1 && !machines.linkOf(notice.machine)?.entry().thread
    show(desktopNotification(notice, { label: machines.linkOf(notice.machine)?.label ?? notice.machine, several }), () => open({ machine: notice.machine, thread: notice.thread }))
  }

  /** The pages the agent used where no window shows them, as last heard (`machine thread pane`). */
  let unseenBefore = new Set<string>()
  /**
   * The pages the agent uses where no window shows them, as now (pages.ts's `unseen`): one newly so is notified once
   * while nothing else says it (`elsewhere`: a window open shows it in the thread's header and row, the menu bar's item
   * lists it). Clicking it shows the thread, whose window takes the page.
   */
  function unseen(panes: { machine: string; thread: string; pane: string }[], elsewhere: boolean) {
    const now = new Set(panes.map((p) => `${p.machine} ${p.thread} ${p.pane}`))
    for (const pane of panes) {
      if (elsewhere || unseenBefore.has(`${pane.machine} ${pane.thread} ${pane.pane}`)) continue
      const title = machines.allThreads().find((t) => t.machine === pane.machine && t.thread.id === pane.thread)?.thread.title ?? 'A thread'
      notify({ machine: pane.machine, thread: pane.thread, title, text: 'The agent is using a page no window shows. Open the thread to watch it, or take over.' })
    }
    unseenBefore = now
  }

  return { track, rejected, refreshBadge, unseen }
}
