// Lead's board with lanes on another machine, two real daemons (./harness.ts's `upWithBox`) and a window reaching both:
// a lane there is a row as any other, its machine's chip after its title and its live line read there; its question
// answered there (the lead told), shown in context there, mentioned; muted while its machine is away, saying since
// when; landed from the board with Land.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { ThreadInfo, Worktree } from 'superego'
import { callTool, say } from 'superego/testing'
import mentions from '@superegotools/mentions/daemon'
import { BOARD, PANE, type Board } from '../shared.ts'
import { initials } from '../board-nodes.tsx'
import { daemonId, git, leadTest } from './harness.ts'

const t = leadTest()
/** How many times `text` is in a thread's transcript, as its JSON has it (quotes and new lines escaped). */
const said = (thread: string, text: string) => t.said(thread, JSON.stringify(text).slice(1, -1))

/** The project, on mac (where the lead works) and cloned on box; each daemon told it's the project. */
async function project() {
  const here = t.repo()
  mkdirSync(join(here, '.superego'), { recursive: true })
  writeFileSync(join(here, '.superego', 'project.json'), JSON.stringify({ id: 'remote-board' }))
  git(here, 'add', '.')
  git(here, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'project')
  const there = join(t.dir('lead-box-'), 'checkout')
  execFileSync('git', ['clone', '-q', here, there])
  await t.daemon!.dispatch('project.create', { path: here })
  await t.box!.dispatch('project.create', { path: there })
  return { here, there }
}
/** The lanes box has for a lead of mac's. */
const boxLanes = async () => (await t.box!.call<ThreadInfo[]>('thread.list', {})).filter((l) => l.parentAt)
const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const row = (text: string) => [...document.querySelectorAll<HTMLElement>('.lead-board__row')].find((r) => r.textContent?.includes(text))
/** The window showing the lead's board, beside it. */
async function board(lead: ThreadInfo) {
  await t.showBoard(lead, { window: true })
  await t.window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
}

it("names a machine in two letters as the Projects sidebar does, told apart from the window's others", () => {
  expect(initials('workbox')).toBe('wo')
  expect(initials('old box')).toBe('ob')
  expect(initials('workbox', ['workbox', 'workstation'])).toBe('wb')
  expect(initials('workstation', ['workbox', 'workstation'])).toBe('ws')
})

it("draws a lane there as a row: its machine's chip, its live line, its question answered there, shown and mentioned", async () => {
  const checking = t.hold('check')
  const check = `${checking.command} || pnpm test`
  await t.upWithBox({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Fix the dates', title: 'Dates', machine: 'box' }), say('Started.'),
    say('Ok.'), say('Ok.'), say('Ok.'), say('Ok.'),
  ], [
    callTool('bash', { command: check }),
    callTool('ask_user', { question: 'Keep v2 saves loadable?', options: ['Migrate', 'Wipe'] }),
    say('Dates fixed.'),
  ], [mentions])
  const { here } = await project()
  const lead = await t.daemon!.thread('Fix the dates there', { cwd: here, title: 'Lead' })
  const [lane] = await boxLanes()
  await board(lead)

  // Its row, its machine's chip after its title, in its colour; what it's at, read there.
  await t.window!.until(() => Boolean(row('Dates')?.querySelector('.lead-board__intent')), 'its live line', 10_000)
  const chip = row('Dates')!.querySelector<HTMLElement>('.lead-board__machine')!
  expect(chip.textContent).toBe('bo')
  expect(chip.getAttribute('aria-label')).toBe('box')
  expect(chip.style.color).toBe('var(--superego-machine-4)')
  expect(row('Dates')!.querySelector('.lead-board__intent')!.textContent).toBe('Test')
  expect(row('Dates')!.querySelector('.lead-board__step')!.textContent).toMatch(/^bash · head -n 1 /)
  // Named by its key, box's daemon id and its id there: a machine's name may have a slash in it, or be another's too.
  const key = `${await daemonId(t.box!)}/${lane!.id}`
  expect($('.lead-board__now ~ .lead-board__row .lead-board__title')!.getAttribute('href')).toBe(`thread:${key}`)

  // It asks: its question on its row, with its options, Other…, Show context and Mention.
  checking.release()
  await t.window!.until(() => row('Keep v2 saves loadable?')?.classList.contains('is-ask') ?? false, 'its question on its row', 10_000)
  const asking = () => row('Keep v2 saves loadable?')!
  expect([...asking().querySelectorAll('.lead-board__options button')].map((b) => b.textContent)).toEqual(['1Migrate', '2Wipe', '3Other…'])
  expect(asking().querySelector('.lead-board__machine')?.textContent).toBe('bo')

  // Mention: `@lane-ask:<box's daemon id>/<id>` in the lead's message box, which the lead reads as the lane's question there.
  const box = () => $('.composer textarea') as HTMLTextAreaElement | null
  asking().querySelector<HTMLElement>('.lead-board__mention')!.click()
  await t.window!.until(() => box()?.value.includes(`@lane-ask:${key}`) ?? false, 'its question mentioned')
  await t.daemon!.send(lead.id, `About @lane-ask:${key}: let's talk`)
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, `"Dates" (thread ${lane!.id} on box) (id ${lane!.id}) waits on the user`)) > 0, 'the mention read', 10_000)

  // Show context: the lane, on box, at its question.
  asking().querySelector<HTMLElement>('.lead-board__context')!.click()
  await t.window!.until(() => $('.thread__title')?.textContent === 'Dates', 'the lane shown')
  await t.window!.until(() => Boolean($('.thread__scroll [data-ask].is-revealed')), 'its question lit')

  // Answered by number: it goes to the lane there, and the lead hears how.
  await t.window!.select({ machine: 'local', thread: lead.id })
  await t.window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  await t.window!.until(() => Boolean(row('Keep v2 saves loadable?')), 'the board again')
  $('.lead-board')!.focus()
  await t.window!.key('n')
  await t.window!.key('2')
  t.undo.due()
  await t.box!.waitFor(lane!.id, async () => (await t.box!.toolCalls(lane!.id)).some((c) => c.name === 'ask_user' && c.result?.text.includes('Wipe')), 'the lane answered there')
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, `On the board, the user answered "Dates" (thread ${lane!.id} on box): Keep v2 saves loadable?\n→ Wipe`)) > 0, 'the lead told')
  await t.window!.until(() => !row('Keep v2 saves loadable?'), 'the question gone')
}, 40_000)

it("keeps a lane there drawn while its machine is away, muted, saying since when, and as it stands once it's back", async () => {
  const build = t.hold('build')
  await t.upWithBox({ tickMs: 100, awayMs: 300 }, [
    callTool('lane_start', { prompt: 'Build', title: 'Build', machine: 'box' }), say('Started.'),
    say('Noted.'), say('Noted.'), say('Noted.'),
  ], [callTool('bash', { command: build.command }), say('Built.')])
  const { here } = await project()
  const lead = await t.daemon!.thread('Build there', { cwd: here, title: 'Lead' })
  await t.box!.until(async () => (await boxLanes())[0]?.status.state === 'working', 'the lane working')
  await board(lead)
  await t.window!.until(() => Boolean(row('Build')?.querySelector('.lead-board__doing')), 'its row, working', 10_000)
  expect($('.lead-working')?.textContent).toBe('1 lane working')
  expect(row('Build')!.classList.contains('is-away')).toBe(false)

  await t.box!.restart({
    model: [say('Built.')],
    whileStopped: async () => {
      // The lead's machine tells it's away, and since when; so does the window's.
      const note = 'box is unreachable (since '
      await t.daemon!.waitFor(lead.id, async () => (await t.daemon!.transcript(lead.id)).includes(note), 'the lead told box is away', 10_000)
      const value = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
      const at = Object.values((await value.until((b) => Boolean(b.unreachable), 'on the board')).unreachable!)[0]!
      await value.stop()
      const since = new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      await t.window!.setMachine('box', { state: 'disconnected' })
      await t.window!.until(() => row('Build')?.classList.contains('is-away') ?? false, 'its row muted', 10_000)
      await t.window!.until(() => row('Build')!.textContent!.includes(`box · unreachable since ${since}`), 'since when', 10_000)
      expect(row('Build')!.querySelector('.lead-board__machine')?.textContent).toBe('bo')
      expect(row('Build')!.querySelector('.lead-board__doing')).toBeNull()
      expect($('.lead-working')).toBeNull()
    },
  })
  // Back: drawn as it stands there again.
  await t.window!.setMachine('box', { state: 'connected' })
  await t.window!.until(() => row('Build')?.classList.contains('is-away') === false, 'back', 10_000)
}, 40_000)

it("lands a lane there that's done from the board: Land (or l) fast-forwards main here, and the lead is told", async () => {
  await t.upWithBox({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Do A', title: 'A', machine: 'box', worktree: true }), say('Started A.'),
    say('Noted A.'), say('Ok.'), say('Ok.'),
  ], [
    callTool('bash', { command: 'echo a > a.md && git add a.md && git -c user.email=t@t -c user.name=t commit -qm a.md' }),
    say('A done.'),
  ])
  const { here } = await project()
  const lead = await t.daemon!.thread('Start A', { cwd: here, title: 'Lead' })
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'Noted A.')) > 0, 'A reported')
  const [a] = await boxLanes()
  const tip = git((a!.facts!.worktrees as Worktree).path, 'rev-parse', 'HEAD').trim()
  await board(lead)

  await t.window!.until(() => row('ready to land')?.textContent?.includes('A') ?? false, 'to land', 10_000)
  expect(document.body.textContent).toContain('1 to land')
  // Land is its Proof flag's, on its row (the row's own only without one); l lands it as ever.
  await t.window!.until(() => Boolean(row('ready to land')!.querySelector('.lead-board__flag[data-kind="Proof"] [data-action="land"]')), 'its Proof flag', 10_000)
  expect(row('ready to land')!.querySelector('.lead-board__land')).toBeNull()
  row('ready to land')!.click()
  await t.window!.key('l')
  await t.daemon!.until(async () => git(here, 'rev-parse', 'HEAD').trim() === tip, 'main here at its tip', 10_000)
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, `On the board, the user pressed Land: Landed "A" (thread ${a!.id} on box)`)) > 0, 'the lead told')
  // Landed on the board: its branch is in main, mirrored there.
  await t.window!.until(() => !row('ready to land') && Boolean(row('A')?.querySelector('.lead-board__mark--landed')), 'landed', 10_000)
}, 40_000)
