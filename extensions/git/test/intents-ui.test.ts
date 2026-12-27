// git's Changes pane, by intent: offered once the `diff.intents` setting is on, as its header's By file / By intent;
// what grouping does said first, the model asked only on Group by intent, the files as listed shown while it groups.
// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import type { IntentsAnswer } from '@superegotools/protocol'
import git from '../src/ui.tsx'
import { CHANGES, DIFF, INTENTS, PATCHES, type Changes, type ChangesParams } from '../src/shared.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

const file = (path: string, ...hunks: string[][]) => [`diff --git a/${path} b/${path}`, 'index 1..2 100644', `--- a/${path}`, `+++ b/${path}`, ...hunks.flat()].join('\n')
const diff = [file('src/parse.ts', ['@@ -1,1 +1,2 @@', ' a', '+b'], ['@@ -10,1 +11,1 @@', '-c', '+d']), file('src/view.tsx', ['@@ -1,0 +1,1 @@', '+view'])].join('\n')
const changes: Changes = {
  repo: true, base: 'uncommitted', ref: 'a'.repeat(40), untracked: [], bases: [{ base: 'uncommitted' }, { base: 'staged' }], additions: 3, deletions: 1,
  files: [{ path: 'src/parse.ts', change: 'modified', additions: 2, deletions: 1 }, { path: 'src/view.tsx', change: 'modified', additions: 1, deletions: 0 }],
}
const grouped: IntentsAnswer = { state: 'grouped', diff, model: 'anthropic/claude-haiku', cached: false, intents: [
  { title: 'Parse hunks', why: 'So each can be named.', hunks: ['f0h0'] },
  { title: 'Draw them', why: 'Shown by group.', hunks: ['f0h1', 'f1h0'] },
] }

/** A window with Changes open beside a thread, the setting as given, the machine's grouping as `intents` answers. */
async function changesPane(mode: string | undefined, intents: (params: { group?: boolean }) => IntentsAnswer | Promise<IntentsAnswer>, params?: ChangesParams) {
  const thread = testThread({ id: 't1', title: 'Intents', model: 'claude-opus-4-5', provider: 'anthropic' })
  const machine = fakeMachine({ threads: [thread], extensions: [{ name: 'git', version: '2.1.0' }], methods: {
    [DIFF]: () => changes, [INTENTS]: (params) => intents(params as { group?: boolean }), 'pane.update': () => null,
    [PATCHES]: (asked) => ({ patches: (asked as { files: unknown[] }).files.map(() => ({ patch: '@@ -1 +1 @@\n-x\n+y' })) }),
  } })
  ui = await mountUi({ extensions: [git], machines: [machine] })
  if (mode) await ui.dispatch('app.settings.set', { key: 'diff.intents', value: mode }, { machine: 'app' })
  const pane = await ui.render({ pane: { kind: CHANGES, ...params ? { params } : {} }, thread: 't1' })
  await ui.until(() => pane.text().includes('2 files'), 'the changes read')
  return pane
}
/** The files listed by file (the pane's own list), and those drawn by intent. */
const listed = () => document.querySelectorAll('.git-changes > .diffs-shell .diffs .diffs-file').length
/** The files drawn by intent under `where`, each with its count of the hunks shown. */
const drawn = (where: string) => [...document.querySelectorAll(`${where} .diffs-file`)]
  .map((r) => `${r.querySelector('.diffs-file__path')!.getAttribute('title')} ${r.querySelector('.diffs-file__stat')!.textContent}`)
const drawnAre = (where: string, files: string[]) => () => JSON.stringify(drawn(where)) === JSON.stringify(files)
const intentCalls = () => ui!.calls.filter((c) => c.method === INTENTS).map((c) => c.params)
/** Nothing kept: grouped only when asked to. */
const onAsk = (answer: () => IntentsAnswer | Promise<IntentsAnswer>) => ({ group }: { group?: boolean }) => group ? answer() : { state: 'ungrouped', diff } as IntentsAnswer

it('is By file only, asking nothing, while the setting is off', async () => {
  const pane = await changesPane(undefined, () => grouped)
  expect(pane.find('.intent-toggle')).toBeNull()
  await ui!.until(() => listed() === 2, 'the files listed')
  expect(intentCalls()).toEqual([])
})

it('opens By file with the setting on, asking nothing; By intent, chosen, kept in its params', async () => {
  const pane = await changesPane('cards', () => grouped)
  expect(pane.find('.intent-toggle')?.textContent).toBe('By fileBy intent')
  await ui!.until(() => listed() === 2, 'the files listed')
  expect(intentCalls()).toEqual([])
  await pane.click('By intent')
  const update = () => ui!.calls.find((c) => c.method === 'action.run' && (c.params as { id?: string }).id === 'pane.update')
  await ui!.until(() => Boolean(update()), 'the choice kept')
  expect(update()!.params).toMatchObject({ params: { thread: 't1', params: { view: 'intents' } } })
})

it('By intent, says what grouping does and spends nothing until Group by intent; the diff shown while it groups', async () => {
  let answer!: (got: IntentsAnswer) => void
  const pane = await changesPane('cards', onAsk(() => new Promise((done) => { answer = done })), { view: 'intents' })
  await ui!.until(() => Boolean(pane.find('.intents-intro')), 'the intro shown')
  expect(pane.find('.intents-intro__model')?.textContent).toBe('Runs claude-opus-4-5 once on this diff.')
  expect(intentCalls()).toEqual([{ thread: 't1' }])
  await pane.click('Group by intent')
  await ui!.until(() => pane.find('.intents-line')?.textContent === 'Grouping by intent…', 'grouping said')
  expect(intentCalls()).toEqual([{ thread: 't1' }, { thread: 't1', group: true }])
  await ui!.until(() => listed() === 2, 'the files listed')
  answer(grouped)
  await ui!.until(() => pane.container.querySelectorAll('.intent-card').length === 2, 'the cards drawn')
  expect([...pane.container.querySelectorAll('.intent-card__title')].map((t) => t.textContent)).toEqual(['Parse hunks', 'Draw them'])
  expect(pane.find('.intents-line')).toBeNull()
  // Each card says its files and counts; the first opened on its hunks, drawn by the kit; another opened by a click.
  const cards = [...pane.container.querySelectorAll('.intent-card')]
  expect(cards.map((c) => [c.querySelector('.intent-card__n')!.textContent, c.querySelector('.intent-card__why')!.textContent, c.querySelector('.intent-card__stat')!.textContent]))
    .toEqual([['1', 'So each can be named.', '+1'], ['2', 'Shown by group.', '+2 −1']])
  expect([...cards[1]!.querySelectorAll('.intent-chip')].map((c) => [c.textContent, c.getAttribute('title')])).toEqual([['parse.ts', 'src/parse.ts'], ['view.tsx', 'src/view.tsx']])
  await ui!.until(drawnAre('.intent-card[data-open]', ['src/parse.ts +1 −0']), "the first card's hunks", 10_000)
  ;(cards[1]!.querySelector('.intent-card__head') as HTMLElement).click()
  await ui!.until(drawnAre('.intent-card[data-open]', ['src/parse.ts +1 −0', 'src/parse.ts +1 −1', 'src/view.tsx +1 −0']), "the second card's hunks too", 10_000)
  ;(cards[0]!.querySelector('.intent-card__head') as HTMLElement).click()
  await ui!.until(() => cards[0]!.querySelector('.intent-card__diff') === null, 'the first card folded')
  expect(cards[0]!.querySelector('.intent-card__head')!.getAttribute('aria-expanded')).toBe('false')
})

it('shows a grouping kept for the diff at once, as the outline the setting says', async () => {
  const pane = await changesPane('outline', () => ({ ...grouped, cached: true }), { view: 'intents' })
  await ui!.until(() => Boolean(pane.find('.intent-outline')), 'the outline drawn')
  expect([...pane.container.querySelectorAll('.intent-outline__title')].map((t) => t.textContent)).toEqual(['Parse hunks', 'Draw them'])
  await ui!.until(drawnAre('.intent-outline__diff', ['src/parse.ts +2 −1', 'src/view.tsx +1 −0']), 'the whole diff beside', 10_000)
  expect(intentCalls()).toEqual([{ thread: 't1' }])
  // Each hunk marked where it starts with its group's number and title.
  const marks = () => [...document.querySelectorAll('.intent-outline__diff .intent-mark')].map((m) => m.textContent)
  await ui!.until(() => marks().length === 3, 'its hunks marked', 10_000)
  expect(marks()).toEqual(['1Parse hunks', '2Draw them', '2Draw them'])
  // A group picked: only its hunks, and why; picked again (or All changes), all of them.
  const items = () => [...pane.container.querySelectorAll<HTMLElement>('.intent-outline__item')]
  expect(items().map((i) => i.textContent)).toEqual(['All changes', '1Parse hunks+1', '2Draw them+2 −1'])
  expect(items()[1]!.style.getPropertyValue('--intent-color')).not.toBe(items()[2]!.style.getPropertyValue('--intent-color'))
  items()[1]!.click()
  await ui!.until(drawnAre('.intent-outline__diff', ['src/parse.ts +1 −0']), "the first group's hunks", 10_000)
  expect(items()[1]!.getAttribute('aria-pressed')).toBe('true')
  expect(pane.find('.intent-outline__why')?.textContent).toBe('So each can be named.')
  items()[2]!.click()
  await ui!.until(drawnAre('.intent-outline__diff', ['src/parse.ts +1 −1', 'src/view.tsx +1 −0']), "the second group's hunks", 10_000)
  items()[2]!.click()
  await ui!.until(drawnAre('.intent-outline__diff', ['src/parse.ts +2 −1', 'src/view.tsx +1 −0']), 'all of them again', 10_000)
})

it('says why grouping failed, the diff still there', async () => {
  const pane = await changesPane('cards', onAsk(() => { throw new Error('Opus gave no answer in 180s') }), { view: 'intents' })
  await ui!.until(() => Boolean(pane.find('.intents-intro')), 'the intro shown')
  await pane.click('Group by intent')
  await ui!.until(() => pane.find('.intents-line--problem') !== null, 'the failure said')
  expect(pane.find('.intents-line')?.textContent).toBe("Couldn't group by intent: Opus gave no answer in 180s Retry")
  await ui!.until(() => listed() === 2, 'the files listed')
})

it('shows unavailable upfront without spending tokens, and switches Cards and Outline inline', async () => {
  const pane = await changesPane('cards', () => ({
    state: 'ungrouped',
    diff,
    unavailable: { message: 'Antigravity threads need a Quick model for this', hint: 'Pick a Quick model in Settings → Models & Providers → Model.' },
  }), { view: 'intents' })
  await ui!.until(() => Boolean(pane.find('.intents-intro__problem')), 'the unavailable notice shown')
  expect((pane.find('.intents-intro__go') as HTMLButtonElement).disabled).toBe(true)
  expect(pane.find('.intents-intro__settings')?.textContent).toBe('Open Settings')
  await ui!.unmount()
  ui = undefined

  const groupedPane = await changesPane('cards', () => grouped, { view: 'intents' })
  await ui!.until(() => Boolean(groupedPane.find('.intent-diff__modes')), 'inline layout switcher shown')
  expect(groupedPane.find('.intent-diff__meta')?.textContent).toBe('2 intents · grouped by anthropic/claude-haiku')
  await groupedPane.click('Outline')
  await ui!.until(() => Boolean(groupedPane.find('.intent-outline')), 'switched inline to outline')
})
