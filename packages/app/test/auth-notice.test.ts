// @vitest-environment happy-dom
// The sidebar's sign-in notices (AuthNotice): one per provider that rejected a machine's credentials, dismissed per
// rejection. A machine's dismissals are dropped only once its rejections are known again: one offline keeps them.
import { afterEach, expect, it } from 'vitest'
import { fakeMachine, mountUi, type TestWindow } from '../../sdk/src/testing.ts'
import { AUTH_REJECTED, type ProviderRejection } from '@superegotools/protocol'

const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const labels = () => $$('.auth-notice:not(.machine-auth-notice) .service-notice__label').map((el) => el.textContent)

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; localStorage.clear() })

const rejection = (summary: string): ProviderRejection =>
  ({ provider: 'anthropic', name: 'Anthropic', summary, detail: 'invalid x-api-key', since: 1000, threads: ['t1'] })

it("keeps an offline machine's dismissed sign-in notice dismissed when another machine's is dismissed", async () => {
  const one = fakeMachine({ id: 'one', label: 'One', values: { [AUTH_REJECTED]: [rejection('One rejected')] } })
  const two = fakeMachine({ id: 'two', label: 'Two', values: { [AUTH_REJECTED]: [rejection('Two rejected')] } })
  ui = await mountUi({ window: true, machines: [one, two] })
  await ui.until(() => labels().length === 2, "both machines' notices")

  const dismiss = (text: string) => $$('.auth-notice').find((el) => el.textContent?.includes(text))!.querySelector<HTMLElement>('.auth-notice__dismiss')!.click()
  dismiss('One rejected')
  await ui.until(() => labels().length === 1, "One's dismissed")

  // One goes offline; Two's is dismissed meanwhile.
  await ui.setMachine('one', { state: 'disconnected' })
  dismiss('Two rejected')
  await ui.until(() => labels().length === 0, "Two's dismissed")

  // One's back, still rejected: its notice stays dismissed.
  await ui.setMachine('one', { state: 'connected' })
  await ui.settle()
  expect(labels()).toEqual([])
})
