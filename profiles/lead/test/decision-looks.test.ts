// A decision about something visual shows it: board_ask's screenshots (`images`), each option's own (`image`) and a
// pane to open (`open`, the mockup), drawn on the board's row and on the decision's card in the lead's thread. Each
// screenshot a thumbnail that opens the lightbox among all of the decision's; one that can't be read says so. Paths are
// checked as it's asked: whole on this machine, a page in a lane's worktree served from that lane's folder.
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { ThreadInfo } from 'superego'
import { callTool, say } from 'superego/testing'
import { BOARD, decisionAsk, PANE, type Board } from '../shared.ts'
import { leadTest } from './harness.ts'

const t = leadTest()

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const row = (text: string) => $$('.lead-board__row').find((r) => r.textContent?.includes(text))
const lightbox = () => $('.lightbox')

/** The lead's folder, with its screenshots (`shots/…`), and a lane's, with the mockup page. */
function folders() {
  const lead = t.dir('lead-looks-')
  mkdirSync(join(lead, 'shots'))
  for (const name of ['overview', 'a', 'b', 'gone']) writeFileSync(join(lead, 'shots', `${name}.png`), PIXEL)
  const lane = t.dir('lane-looks-')
  mkdirSync(join(lane, 'mock'))
  writeFileSync(join(lane, 'mock', 'index.html'), '<h1>Directions</h1>')
  return { lead: realpathSync(lead), lane: realpathSync(lane) }
}

/** A lead in `lead`, with a lane in `lane` (not started on anything). */
async function leadWithLane(dirs: { lead: string; lane: string }) {
  const lead = await t.daemon!.thread(undefined, { cwd: dirs.lead, title: 'Lead' })
  const lane = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, cwd: dirs.lane, title: 'Mockups' })
  return { lead, lane }
}

it("keeps what a decision shows as whole paths, a lane's page served from its folder, and refuses a file that isn't there", async () => {
  const dirs = folders()
  await t.up({ tickMs: 100 }, [
    // Not there: refused, saying which.
    callTool('board_ask', { question: 'Which?', options: [{ label: 'A', image: 'shots/missing.png' }, 'B'] }),
    callTool('board_ask', {
      question: 'Which bulk-select direction?', images: ['shots/overview.png'],
      options: [{ label: 'A', description: 'checkboxes', image: 'shots/a.png' }, { label: 'B', image: join(dirs.lead, 'shots', 'b.png') }, 'C'],
      open: { label: 'Open the mockups', kind: 'browser', params: { path: join(dirs.lane, 'mock', 'index.html'), viewport: { width: 800 } } },
    }),
    say('On the board.'),
  ])
  const { lead, lane } = await leadWithLane(dirs)
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await t.daemon!.send(lead.id, 'Ask')
  await watched.until((b) => b.decisions.length === 1, 'the decision')

  const [refused] = await t.daemon!.toolCalls(lead)
  expect(refused!.result?.isError).toBe(true)
  expect(refused!.result?.text).toContain(`${join(dirs.lead, 'shots', 'missing.png')} isn't there`)
  expect(watched.value.decisions[0]).toMatchObject({
    question: 'Which bulk-select direction?',
    images: [join(dirs.lead, 'shots', 'overview.png')],
    options: [{ label: 'A', description: 'checkboxes', image: join(dirs.lead, 'shots', 'a.png') }, { label: 'B', image: join(dirs.lead, 'shots', 'b.png') }, { label: 'C' }],
    // The page is the lane's: its path in the lane's folder, which serves it.
    open: { label: 'Open the mockups', kind: 'browser', params: { path: 'mock/index.html', thread: lane.id, viewport: { width: 800 } } },
  })
  expect(watched.value.decisions[0]!.options[2]).not.toHaveProperty('image')
}, 20_000)

it("draws what a decision shows on the board and on its card: thumbnails into the lightbox, each option's look, its pane, and a shot that can't be read", async () => {
  const dirs = folders()
  await t.up({ tickMs: 100 }, [
    callTool('board_ask', {
      question: 'Which bulk-select direction?', images: ['shots/overview.png', 'shots/gone.png'],
      options: [{ label: 'A', image: 'shots/a.png' }, { label: 'B', image: 'shots/b.png' }, 'C'],
      open: { label: 'Open the brief', kind: 'editor', params: { path: 'shots/overview.png' } },
    }),
    say('On the board.'),
  ])
  const { lead } = await leadWithLane(dirs)
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await t.daemon!.send(lead.id, 'Ask')
  await watched.until((b) => b.decisions.length === 1, 'the decision')
  const { id } = watched.value.decisions[0]!
  // Gone since it was asked: said where it's drawn, not a blank.
  rmSync(join(dirs.lead, 'shots', 'gone.png'))
  const w = await t.showBoard(lead, { window: true })
  await w.dispatch('pane.open', { thread: lead.id, kind: PANE })

  // The board's row: its screenshots, then the options side by side, each its look over it (C has none).
  await w.until(() => Boolean(row('Which bulk-select direction?')?.querySelector('.lead-board__options.is-looks')), 'the row', 15_000)
  const r = row('Which bulk-select direction?')!
  const shots = () => [...r.querySelectorAll<HTMLButtonElement>('.lead-board__shots.is-decision .lead-board__shot')]
  expect(shots().map((s) => s.getAttribute('aria-label'))).toEqual(['Open overview.png', 'Open gone.png'])
  const looks = [...r.querySelectorAll('.lead-board__look')]
  expect(looks.map((l) => [l.querySelector('.lead-board__shot')?.getAttribute('aria-label') ?? null, l.querySelector('.lead-board__label')?.textContent])).toEqual([
    ['Open a.png', 'A'], ['Open b.png', 'B'], [null, 'C'],
  ])
  await w.until(() => Boolean(shots()[0]!.querySelector('img') && looks.every((l) => !l.querySelector('.lead-board__shot') || l.querySelector('img'))), 'their thumbnails', 10_000)
  // The one gone says it can't be read, and why on hover.
  await w.until(() => shots()[1]!.classList.contains('is-broken'), 'the gone one, broken', 10_000)
  expect(shots()[1]!.textContent).toContain("Can't be read")
  expect(shots()[1]!.title).toContain('gone.png')

  // An option's look opens the lightbox at it, among all the decision's: its screenshots, then the options'.
  looks[1]!.querySelector<HTMLElement>('.lead-board__shot')!.click()
  await w.until(() => Boolean(lightbox()), 'the lightbox')
  expect(lightbox()!.getAttribute('aria-label')).toBe('b.png, 4 of 4')
  expect(lightbox()!.querySelector('.lightbox__caption')!.textContent).toBe('2. B')
  await w.key('right')
  expect(lightbox()!.getAttribute('aria-label')).toBe('overview.png, 1 of 4')
  await w.key('escape')
  await w.until(() => !lightbox(), 'the lightbox closed')
  // Opening it picked nothing.
  expect(watched.value.decisions[0]!.answer).toBeUndefined()

  // Its pane, opened beside the lead.
  r.querySelector<HTMLElement>('.lead-board__open')!.click()
  const editor = async () => (await t.daemon!.call<ThreadInfo[]>('thread.list', {})).find((l) => l.id === lead.id)?.panes?.find((p) => p.kind === 'editor')
  await t.daemon!.until(async () => Boolean(await editor()), 'the editor open')
  const pane = (await editor())!
  expect(pane.params).toEqual({ path: join(dirs.lead, 'shots', 'overview.png') })

  // Its card at the end of the lead's thread: the same screenshots and looks, each opening the lightbox; the link.
  const card = () => $(`.thread__scroll [data-ask="${decisionAsk(id)}"]`)
  await w.until(() => Boolean(card()?.querySelector('.blocks-open__link')), 'the card', 10_000)
  const figures = () => [...card()!.querySelectorAll('.blocks-image')]
  expect(figures().map((f) => f.querySelector('figcaption')?.textContent ?? null)).toEqual([null, null, '1. A', '2. B'])
  expect(card()!.querySelector('.blocks-open__link')!.textContent).toBe('Open the brief')
  await w.until(() => figures()[1]!.querySelector('.blocks-image__missing')?.textContent?.startsWith('Image ') ?? false, "the gone one, saying it can't be read", 10_000)
  await w.until(() => Boolean(figures()[2]!.querySelector('.blocks-image__open')), 'an option drawn')
  figures()[2]!.querySelector<HTMLElement>('.blocks-image__open')!.click()
  await w.until(() => Boolean(lightbox()), 'the lightbox, from the card')
  expect(lightbox()!.getAttribute('aria-label')).toBe('a.png, 3 of 4')
  expect(lightbox()!.querySelector('.lightbox__caption')!.textContent).toBe('1. A')
  await w.key('escape')
  await w.until(() => !lightbox(), 'closed')
}, 40_000)
