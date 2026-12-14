// The board in brief on the project's page (board.tsx's `BoardStrip`; the page Project pages', on here), in a real
// daemon and a whole window: drawn for the project whose conversation the lead is, once it has a plan (the plan's title
// and summary, what waits on the user, lane counts), read only; Open the board opens it
// beside the conversation. A project whose conversation has no plan, or isn't a lead, has none.
import { expect, it } from 'vitest'
import type { Project, ThreadInfo } from 'superego'
import { callTool, say } from 'superego/testing'
import projectPages from '@superegotools/project-pages/ui'
import { about as projectPagesAbout } from '@superegotools/project-pages/shared'
import { stripCounts } from '../board.tsx'
import { EMPTY_BOARD, PANE } from '../shared.ts'
import { daemonId, leadTest } from './harness.ts'

const t = leadTest()

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const strip = () => $('.project-page .lead-strip')
const rows = () => [...strip()!.querySelectorAll<HTMLElement>('.project-row__button')]
  .map((r) => `${r.querySelector('.project-row__title')!.textContent} · ${r.querySelector('.project-row__detail')?.textContent ?? ''}`)

it("shows the lead's board in brief on its project's page once it has a plan, and opens the board beside the conversation", async () => {
  await t.upWithBox({ tickMs: 100 }, [
    callTool('board_plan', { title: 'Polish', summary: 'Make the farm **feel** good.\n\nThen sound.', waves: [{ lanes: ['Saves', 'Sound'] }] }),
    callTool('board_ask', { question: 'Some context.\n\nShip the shop first?', options: ['Ship', 'Wait'] }),
    say('Planned.'),
    callTool('ask_user', { question: 'Keep v2 saves loadable?', options: ['Migrate', 'Wipe'] }),
    say('Ok.'), say('Ok.'),
  ], [
    callTool('ask_user', { question: 'Enable sound?', options: ['Yes', 'No'] }),
  // The page is Project pages': on, in the daemon and the window.
  ], [projectPagesAbout])
  const dir = t.dir('lead-strip-')
  const project = await t.daemon!.dispatch<Project>('project.create', { path: dir, name: 'Farm' })
  const lead = await t.daemon!.call<ThreadInfo>('thread.start', { cwd: dir, title: 'Farm', profile: 'lead', conversation: true })
  // Another project, its conversation not a lead: none there.
  const other = t.dir('lead-strip-plain-')
  const plain = await t.daemon!.dispatch<Project>('project.create', { path: other, name: 'Plain' })
  await t.daemon!.call<ThreadInfo>('thread.start', { cwd: other, title: 'Plain', noProfile: true, conversation: true })

  const w = await t.showBoard(lead, { window: true, extensions: [projectPages] })
  await w.select({ project: project.id })
  await w.until(() => $('.project-page')?.dataset.project === project.id, 'its page')
  await w.until(() => Boolean($('.project-page__sections')), 'its sections')
  // No plan yet: no strip.
  await new Promise((r) => setTimeout(r, 100))
  await w.settle()
  expect(strip()).toBeNull()

  await t.daemon!.send(lead.id, 'Plan it')
  const saves = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, cwd: dir, title: 'Saves', prompt: 'Do the saves' })
  await t.daemon!.until(async () => (await t.lanesOf(lead.id)).some((l) => l.id === saves.id && l.status.state === 'blocked'), 'the lane asking')

  await w.until(() => Boolean(strip()) && rows().length === 1 && Boolean(strip()?.querySelector('.lead-strip__progress [data-state=asking]')), 'the strip, with what waits', 10_000)
  // Between Cards and Threads.
  const sections = [...$('.project-page__sections')!.querySelectorAll<HTMLElement>('.project-section')].map((s) => s.getAttribute('aria-label'))
  expect(sections.indexOf('Board')).toBeLessThan(sections.indexOf('Threads'))
  if (sections.includes('Cards')) expect(sections.indexOf('Cards')).toBeLessThan(sections.indexOf('Board'))
  expect(strip()!.querySelector('.lead-strip__title')!.textContent).toBe('Polish')
  expect(strip()!.querySelector('.lead-strip__summary')!.textContent).toBe('Make the farm feel good.')
  expect(strip()!.querySelector('.lead-strip__needs')!.textContent).toBe('2 need you')
  expect(rows()).toEqual(['Ship the shop first? · Decision'])
  expect(strip()!.querySelector('.lead-strip__progress')!.textContent).toBe('Lanes1 asking')
  expect($('.project-section[aria-label="Threads"] .project-row__button .project-row__title')?.textContent).toBe('Saves')
  // Read only: no options to answer there.
  expect(strip()!.querySelector('.ask-option, .lead-board__options')).toBeNull()

  const parentAt = { machine: await daemonId(t.daemon!), thread: lead.id }
  await t.box!.call('thread.start', { title: 'Other lead', parentAt: { ...parentAt, machine: 'other' } })
  await t.box!.call('thread.start', { title: 'Sound', parentAt, prompt: 'Do the sound' })
  await w.until(() => strip()?.querySelector('.lead-strip__needs')?.textContent === '3 need you', 'the remote question')
  expect(strip()!.querySelector('.lead-strip__progress')!.textContent).toBe('Lanes2 asking')
  expect(rows()).toEqual(['Ship the shop first? · Decision'])

  // Open the board: the conversation shown, the board beside it.
  ;[...strip()!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Open the board')!.click()
  await w.until(() => !$('.project-page'), 'the conversation shown')
  await t.daemon!.until(async () => ((await t.daemon!.info(lead.id)).panes ?? []).some((p) => p.kind === PANE), 'the board open beside it')
  await w.until(() => Boolean($('.lead-board')), 'the board drawn')

  await w.select({ project: plain.id })
  await w.until(() => $('.project-page')?.dataset.project === plain.id, "the other's page")
  await new Promise((r) => setTimeout(r, 100))
  await w.settle()
  expect(strip()).toBeNull()
}, 30_000)

it('counts each lane once, surfacing failures and stalls ahead of its thread status', () => {
  const lanes = ['working', 'working', 'blocked', 'error', 'working', 'idle'].map((state, i) => ({ id: String(i), status: { state } } as ThreadInfo))
  expect(stripCounts(new Map(lanes.map((t) => [t.id, t])), {
    ...EMPTY_BOARD, failed: { 0: { title: 'Build', since: 1 } }, stalled: { 0: { since: 1 }, 1: { since: 2 } },
    queued: [{ id: 'next', title: 'Next', at: 1 }],
  })).toEqual({ failed: 2, stalled: 1, asking: 1, working: 1, idle: 1, queued: 1 })
})

it('keeps failures, stalls and work separate for the same thread id across machines', () => {
  const lane = { id: '7', status: { state: 'working' } } as ThreadInfo
  const lanes = new Map([['7', lane], ['box/7', lane], ['other/7', lane]])
  expect(stripCounts(lanes, {
    ...EMPTY_BOARD, failed: { 'box/7': { title: 'Build', since: 1 } }, stalled: { '7': { since: 2 } },
  })).toEqual({ failed: 1, stalled: 1, asking: 0, working: 1, idle: 0, queued: 0 })
})
