// The menu bar item: the app's icon (and a count when threads want a look) while the "Show in menu bar" setting is on.
// Its menu shows what the agents are doing on every machine and is the way back to the app when no window is open.
// On macOS the icon is the app's `resources/trayTemplate.png` (with an @2x beside it): black on transparent, which macOS
// tints for the menu bar it sits in. Elsewhere nothing tints it, and panels are dark or light, so it's the app's own
// icon, a light tile that reads on either. Without one, the app's glyph is drawn as text (macOS only).
import { existsSync } from 'node:fs'
import { app, Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron'
import { isShared, statusWord, unread, type AppConfig, type ThreadInfo } from '@superegotools/protocol'
import type { MachineEntry } from '../shared/bridge.ts'
import type { ServiceState } from '../shared/service.ts'

export type MenuBarModel = {
  machines(): MachineEntry[]
  threads(machine: string): ThreadInfo[]
  /** The threads whose agent uses a Browser pane's page here where no window shows it (pages.ts's `unseen`). */
  unseen(): { machine: string; thread: string }[]
  open(): void
  openThread(machine: string, thread: string): void
  openSettings(): void
  quit(): void
  quitAndStop(): void
  service(): ServiceState
  restart(): void
}

export class MenuBar {
  #tray: Tray | undefined
  #model: MenuBarModel
  #headless: boolean

  #app: AppConfig

  #icon: string | undefined

  constructor(app: AppConfig, model: MenuBarModel, headless: boolean, icon?: string) {
    this.#app = app
    this.#model = model
    this.#headless = headless
    this.#icon = icon && existsSync(icon) ? icon : undefined
  }

  #headlessShown = false
  /** What the item last showed, so an unchanged redraw leaves it (and an open menu) alone. */
  #drawn = ''
  /** Whether the item is up (or, headless, would be). */
  get shown() { return Boolean(this.#tray) || this.#headlessShown }

  /** Show or hide the item, and redraw it from the current machines and threads. */
  update(visible: boolean) {
    if (!visible) {
      this.#tray?.destroy()
      this.#tray = undefined
      this.#headlessShown = false
      this.#drawn = ''
      return
    }
    // Tests run headless: no item appears on the desktop, but they can tell it would, and break where it would.
    if (!app.isReady()) throw new Error('Cannot create Tray before app is ready')
    if (this.#headless) { this.#headlessShown = true; return }
    if (!this.#tray) {
      // On macOS a template image, or else just text: either way it takes the menu bar's own colour, light or dark.
      const image = this.#icon ? nativeImage.createFromPath(this.#icon) : nativeImage.createEmpty()
      if (process.platform === 'darwin') image.setTemplateImage(true)
      // The app icon is 256px; a panel shows a few dozen, twice that on HiDPI.
      this.#tray = new Tray(process.platform === 'darwin' || image.isEmpty() ? image : image.resize({ width: 64, height: 64, quality: 'best' }))
      this.#tray.setToolTip(this.#app.name)
    }
    const machines = this.#model.machines().filter((m) => m.state !== 'disabled')
    // One made for a thread is that thread's: its row says it, and it's no machine of the user's to list.
    const shared = machines.filter(isShared)
    const all = machines.flatMap((m) => this.#model.threads(m.id).map((thread) => ({ machine: m, thread })))
    const wanting = all.filter(({ thread }) => unread(thread))
    const working = all.filter(({ thread }) => thread.status.state === 'working')
    const glyph = this.#app.glyph ?? this.#app.name
    const count = wanting.length ? String(wanting.length) : ''
    const title = this.#icon ? count : count ? `${glyph} ${count}` : glyph
    const tooltip = working.length ? `${this.#app.name}: ${working.length} working` : this.#app.name

    const item = ({ machine, thread }: (typeof all)[number]): MenuItemConstructorOptions => ({
      // What it wants after its title, as the app and notifications say it: "Release notes — Permission".
      label: `${thread.title} — ${statusWord(thread.status, thread.quiet)}${shared.length > 1 && isShared(machine) ? ` · ${machine.label}` : ''}`,
      click: () => this.#model.openThread(machine.id, thread.id),
    })
    const listed = [...wanting, ...working].slice(0, 12)
    // A page the agent uses that no window shows: said, and shown (its thread opened, where the page comes to its pane).
    const unseen = this.#model.unseen().flatMap(({ machine, thread }) => {
      const found = all.find((t) => t.machine.id === machine && t.thread.id === thread)
      return found ? [found] : []
    }).filter((t, i, list) => list.indexOf(t) === i)
    const hidden: MenuItemConstructorOptions[] = unseen.length ? [
      ...unseen.map(({ machine, thread }): MenuItemConstructorOptions => ({
        label: `Show the page the agent is using: ${thread.title}`, click: () => this.#model.openThread(machine.id, thread.id),
      })),
      { type: 'separator' },
    ] : []
    const service = this.#model.service()
    const restart: MenuItemConstructorOptions[] = service.phase === 'current' ? [] : [{
      label: service.phase === 'restarting' ? 'Restarting the daemon…' : service.phase === 'waiting' ? 'Restart waits until agents are idle'
        : service.busy ? 'Restart the daemon when idle' : 'Restart the daemon (update ready)',
      enabled: service.phase === 'required' || service.phase === 'error',
      click: () => this.#model.restart(),
    }, { type: 'separator' }]
    const template: MenuItemConstructorOptions[] = [
      { label: `Open ${this.#app.name}`, click: () => this.#model.open() },
      { type: 'separator' },
      ...restart,
      ...hidden,
      ...(listed.length ? listed.map(item) : [{ label: 'Nothing running', enabled: false }]),
      { type: 'separator' },
      ...shared.map((m): MenuItemConstructorOptions => ({
        label: `${m.label}: ${m.state === 'connected' ? 'running' : m.state}`, enabled: false,
      })),
      { type: 'separator' },
      { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => this.#model.openSettings() },
      { label: `Quit ${this.#app.name}`, click: () => this.#model.quit() },
      { label: 'Quit and Stop Agents', click: () => this.#model.quitAndStop() },
    ]
    const drawn = JSON.stringify([title, tooltip, template.map((item) => [item.label, item.enabled, item.type])])
    if (drawn === this.#drawn) return
    this.#drawn = drawn
    this.#tray.setTitle(title, { fontType: 'monospacedDigit' })
    this.#tray.setToolTip(tooltip)
    this.#tray.setContextMenu(Menu.buildFromTemplate(template))
  }
}
