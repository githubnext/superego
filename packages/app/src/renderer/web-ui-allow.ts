// A browser's say over the other machines' UI that runs in its window (see profile-ui.ts): the app's `profileUi.*`
// answers and `profile.allowUi` / `declineUi` / `revokeUi` actions, as the desktop's main process has them, kept instead
// by the daemon serving the page, for the device this browser is paired as (`web.ui`, `web.allowUi`…, the daemon's
// web-ui.ts). What the daemon says changed (`web.uiChanged`, from any window of this device) is told as the desktop
// tells it.
import type { AllowedUi, WebUiLists } from '@superegotools/protocol'
import type { BrowserAppHandlers, SuperegoEvent } from '../shared/bridge.ts'
import { APP } from '../shared/app-settings.ts'
import type { PageAppAction } from './page-app.ts'

/** A UI to allow or decline, as the window says it. */
type Source = Omit<AllowedUi, 'at'>

export function webUiAllow(daemon: (method: string, params: unknown) => Promise<unknown>, emit: (event: SuperegoEvent) => void) {
  const tell = ({ allowed, declined }: WebUiLists) => {
    emit({ machine: APP, method: 'profileUi.allowed', params: allowed })
    emit({ machine: APP, method: 'profileUi.declined', params: declined })
  }
  const list = () => daemon('web.ui', {}) as Promise<WebUiLists>
  const action = (id: string, title: string, run: (params: never) => Promise<unknown>): PageAppAction =>
    ({ info: { id, title, runs: 'app', expose: ['ui'] }, run })
  // Only what the window asks for: a source's fields, nothing else it carries (a pending UI's `declined`).
  const source = ({ machine, profile, hash, files }: Source): Source => ({ machine, profile, hash, files })
  return {
    answers: {
      'profileUi.allowed': async () => (await list()).allowed,
      'profileUi.declined': async () => (await list()).declined,
    } satisfies Pick<BrowserAppHandlers, 'profileUi.allowed' | 'profileUi.declined'>,
    actions: {
      'profile.allowUi': action('profile.allowUi', "Let a machine's profile UI run in this window", (params: Source) => daemon('web.allowUi', source(params))),
      'profile.declineUi': action('profile.declineUi', "Not now: don't ask about a machine's profile UI again until it changes", (params: Source) => daemon('web.declineUi', source(params))),
      'profile.revokeUi': action('profile.revokeUi', "Revoke a machine's profile UI in this window", ({ machine, dir }: { machine: string; dir: string }) => daemon('web.revokeUi', { machine, dir })),
    } satisfies Record<string, PageAppAction>,
    /** The daemon's news: its lists for this device, changed. */
    heard(method: string, params: unknown) { if (method === 'web.uiChanged') tell(params as WebUiLists) },
    /** Connected again: what changed while away, told. */
    async reconnected() { tell(await list()) },
  }
}
