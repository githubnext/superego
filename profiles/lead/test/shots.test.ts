// A lane's proof shots on Lead's board open in the window's lightbox, at the one clicked, with the lane's others to go
// through (←/→, its buttons), each read whole from the lane's machine: here, or another the window reaches. The board
// behind keeps as it was: a click in the lightbox doesn't fold the row, a key the board has isn't the board's, and Esc
// closes only the lightbox.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { ThreadInfo } from 'superego'
import { callTool, say } from 'superego/testing'
import { BOARD, PANE, type Board } from '../shared.ts'
import { git, leadTest } from './harness.ts'

const t = leadTest()

/** A lane's bash making two shots, one pixel each, then looking at both: its proof's shots. */
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const shooting = [
  callTool('bash', { command: `mkdir -p look && echo ${PIXEL} | base64 -d > shot.png && cp shot.png look/after.png` }),
  callTool('read', { path: 'shot.png' }),
  callTool('read', { path: 'look/after.png' }),
]

const row = (text: string) => [...document.querySelectorAll<HTMLElement>('.lead-board__row')].find((r) => r.textContent?.includes(text))
const lightbox = () => document.querySelector<HTMLElement>('.lightbox')

/** Open `title`'s row to its proof, then go through its shots in the lightbox and close it. */
async function goThroughShots(title: string) {
  const w = t.window!
  await w.until(() => Boolean(row(title)?.querySelector('.lead-board__chips')), 'its proof chips', 15_000)
  if (!row(title)!.querySelector('.lead-board__proof')) row(title)!.querySelector<HTMLElement>('.lead-board__chips')!.click()
  await w.until(() => Boolean(row(title)?.querySelector('.lead-board__proof')), 'its proof')
  const shots = () => [...row(title)!.querySelectorAll<HTMLButtonElement>('.lead-board__shot')]
  expect(shots().map((s) => s.getAttribute('aria-label'))).toEqual(['Open shot.png', 'Open after.png'])
  await w.until(() => shots().every((s) => s.querySelector('img')), 'their thumbnails, read from its machine', 10_000)

  // The second opens the lightbox at it, named by its file, its path under it, with the lane's other.
  shots()[1]!.click()
  await w.until(() => Boolean(lightbox()), 'the lightbox')
  expect(lightbox()!.getAttribute('aria-label')).toBe('after.png, 2 of 2')
  expect(lightbox()!.querySelector('.lightbox__caption')!.textContent).toBe('look/after.png')
  // The whole of it, read from the lane's machine (its thumbnail, the board's, meanwhile).
  const thumbnail = shots()[1]!.querySelector('img')!.getAttribute('src')
  const shown = () => lightbox()!.querySelector('img.lightbox__image')?.getAttribute('src')
  await w.until(() => Boolean(shown()) && shown() !== thumbnail, 'read whole', 10_000)
  expect(lightbox()!.querySelector('.lightbox__broken')).toBeNull()

  await w.key('right')
  expect(lightbox()!.getAttribute('aria-label')).toBe('shot.png, 1 of 2')
  await w.key('left')
  expect(lightbox()!.getAttribute('aria-label')).toBe('after.png, 2 of 2')
  // Its buttons are its own: the board behind doesn't hear them.
  lightbox()!.querySelector<HTMLElement>('[aria-label="Next image"]')!.click()
  await w.until(() => lightbox()!.getAttribute('aria-label') === 'shot.png, 1 of 2', 'the next one')
  expect(row(title)!.querySelector('.lead-board__proof')).not.toBeNull()
  // A key the board has (? for its keys) isn't the board's while the lightbox is open; Esc closes only the lightbox.
  await w.key('?')
  expect(document.querySelector('.lead-board__help')).toBeNull()
  await w.key('escape')
  await w.until(() => !lightbox(), 'the lightbox closed')
  expect(row(title)!.querySelector('.lead-board__proof')).not.toBeNull()
  expect(document.querySelector('.lead-board__help')).toBeNull()
}

it("opens a lane's shots in the lightbox, at the one clicked, to go through them", async () => {
  await t.up({ tickMs: 100 }, [...shooting, say('Shot it.')])
  const root = t.repo()
  const lead = await t.daemon!.thread(undefined, { cwd: root, title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  const lane = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, cwd: root, title: 'Shots', options: { worktrees: true } })
  await t.parent.send(lane.id, 'Shoot it', { from: lead.id })
  await watched.until((b) => Boolean(b.reports.find((r) => r.id === lane.id)?.proof), 'its report, with its proof')
  expect(watched.value.reports.find((r) => r.id === lane.id)!.proof!.shots).toEqual(['shot.png', 'look/after.png'])

  await t.showBoard(lead, { window: true })
  await t.window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  await goThroughShots('Shots')
}, 30_000)

it("opens the shots of a lane on another machine in the lightbox, read there", async () => {
  await t.upWithBox({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Shoot it', title: 'Shots', machine: 'box', worktree: true }), say('Started.'),
    say('Noted.'), say('Ok.'), say('Ok.'),
  ], [...shooting, say('Shot it.')])
  const here = t.repo()
  mkdirSync(join(here, '.superego'), { recursive: true })
  writeFileSync(join(here, '.superego', 'project.json'), JSON.stringify({ id: 'remote-shots' }))
  git(here, 'add', '.')
  git(here, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'project')
  const there = join(t.dir('lead-box-'), 'checkout')
  execFileSync('git', ['clone', '-q', here, there])
  await t.daemon!.dispatch('project.create', { path: here })
  await t.box!.dispatch('project.create', { path: there })
  const lead = await t.daemon!.thread('Shoot it there', { cwd: here, title: 'Lead' })

  await t.showBoard(lead, { window: true })
  await t.window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  await t.window!.until(() => Boolean(row('Shots')?.querySelector('.lead-board__machine')), 'its row, on box', 15_000)
  await goThroughShots('Shots')
}, 40_000)

it("lists a lane's shots in lane_read as whole paths, for the lead to pass on (board_ask's images)", async () => {
  await t.up({ tickMs: 100 }, [...shooting, say('Shot it.')])
  const root = t.repo()
  const lead = await t.daemon!.thread(undefined, { cwd: root, title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  const lane = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, cwd: root, title: 'Shots', options: { worktrees: true } })
  await t.parent.send(lane.id, 'Shoot it', { from: lead.id })
  await watched.until((b) => Boolean(b.reports.find((r) => r.id === lane.id)?.proof), 'its report, with its proof')
  // The lane's id is known only now: the lead reads it on a script of its own.
  await t.daemon!.restart({ model: [callTool('lane_read', { thread: lane.id }), say('Read.')] })
  await t.daemon!.send(lead.id, 'How did it go?')
  const { cwd } = await t.daemon!.info(lane.id)
  const [read] = (await t.daemon!.toolCalls(lead)).filter((c) => c.name === 'lane_read')
  expect(read!.result?.text).toContain(`Screenshots: ${join(cwd, 'shot.png')}, ${join(cwd, 'look/after.png')}`)
}, 30_000)
