// @vitest-environment happy-dom
// Home's briefing (Superego's page draws it): it paints at once from what the window has (no call first, nothing spinning),
// a greeting and the sections extensions fill (`home.section`), those with nothing to show left out, a calm word when
// none show; compact, a strip of chips, each opening its rows. Where a thread from Home starts.
import { createElement } from 'react'
import { afterEach, expect, it } from 'vitest'
import { defineUiExtension, type SlotProps } from '../src/renderer/extension-api.ts'
import { HomeBriefing, HomeRow, HomeSection, homeStart } from '../src/renderer/Home.tsx'
import { useAllThreads, useMachines } from '../src/renderer/state.tsx'
import type { MachineEntry } from '../src/shared/bridge.ts'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'

const SPINNERS = '[role="progressbar"], [aria-busy="true"], .spinner, .loading'

/** Home at the head of every thread (as the Superego agent's is), and two sections: the blocked threads, and one never with anything. */
const home = defineUiExtension({
  name: 'home-test',
  setup(superego) {
    superego.slot('thread.lead', ({ empty }: SlotProps['thread.lead']) => createElement(HomeBriefing, { machines: useMachines(), compact: empty !== true }))
    superego.slot('home.section', ({ machines }: SlotProps['home.section']) => {
      const threads = useAllThreads()
      const blocked = machines.flatMap((m) => (threads[m.id] ?? []).filter((t) => t.status.state === 'blocked'))
      if (!blocked.length) return null
      return createElement(HomeSection, {
        title: 'Waiting', chip: 'waiting', count: blocked.length,
        children: blocked.map((t) => createElement(HomeRow, { key: t.id, title: t.title, onClick() {} })),
      })
    })
    superego.slot('home.section', () => null)
  },
})

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

const lead = async (empty: boolean | undefined, threads = [testThread({ id: 't1', title: 'Quiet one', status: { state: 'idle' } })]) => {
  const machine = fakeMachine({ threads })
  ui = await mountUi({ extensions: [home], machines: [machine] })
  return { machine, drawn: await ui.render({ slot: 'thread.lead', thread: 't1', props: { empty } }) }
}

it('paints at once, without a call or a spinner, and says so when nothing waits', async () => {
  const { machine, drawn } = await lead(true)
  expect(drawn.find('.home__title')?.textContent).toMatch(/^(Good (morning|afternoon|evening)|Up late)$/)
  expect(machine.calls).toEqual([])
  expect(drawn.container.querySelectorAll(SPINNERS)).toHaveLength(0)
  expect(drawn.container.querySelectorAll('.home-section')).toHaveLength(0)
  expect(drawn.find('.home__calm')?.textContent).toBe('Nothing waiting on you.')
})

it('shows the sections with something in them, and how many threads are working', async () => {
  const { drawn } = await lead(true, [
    testThread({ id: 't1', title: 'Asks a question', status: { state: 'blocked', kind: 'question' } }),
    testThread({ id: 't2', title: 'Busy', status: { state: 'working' } }),
  ])
  expect([...drawn.container.querySelectorAll('.home-section')].map((s) => s.querySelector('.home-section__title')?.textContent)).toEqual(['Waiting1'])
  expect([...drawn.container.querySelectorAll('.home-row')].map((r) => r.textContent)).toEqual(['Asks a question'])
  expect(drawn.find('.home__sub')?.textContent).toBe('1 thread working')
})

it("folds into a strip of chips once there's a conversation, each opening its rows", async () => {
  const { drawn } = await lead(false, [testThread({ id: 't1', title: 'Asks a question', status: { state: 'blocked', kind: 'question' } })])
  expect(drawn.find('.home')).toBeNull()
  expect(drawn.find('.home-chip')?.textContent).toBe('1waiting')
  expect(document.querySelector('.home-section__popover')).toBeNull()
  await drawn.click('.home-chip')
  await ui!.until(() => Boolean(document.querySelector('.home-section__popover .home-row')), 'its rows')
  expect(document.querySelector('.home-section__popover .home-row')?.textContent).toBe('Asks a question')
})

it('picks where a thread from Home starts: the last machine, else this computer, beside its latest thread', () => {
  const m = (id: string, state: MachineEntry['state'] = 'connected'): MachineEntry => ({ id, label: id, state })
  const old = testThread({ id: 'a', activeAt: 1, project: { root: '/a', name: 'a' } })
  const recent = testThread({ id: 'b', activeAt: 2, project: { root: '/b', name: 'b' } })
  const like = (machine: string, thread: { project: { root: string } }) => ({ machine, cwd: thread.project.root })
  expect(homeStart([m('local'), m('box')], { local: [old, recent] }, {}, like)).toMatchObject({ machine: { id: 'local' }, thread: { id: 'b' }, start: { machine: 'local', cwd: '/b' } })
  expect(homeStart([m('local'), m('box')], { box: [old] }, { machine: 'box' }, like)?.start).toEqual({ machine: 'box', cwd: '/a' })
  expect(homeStart([m('local'), m('box', 'disconnected')], {}, { machine: 'box' }, like)?.start).toEqual({ machine: 'local' })
  expect(homeStart([m('local', 'connecting')], {}, {}, like)).toBeUndefined()
})
