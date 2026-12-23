// Lead at work, for the public site's hero (run by `test/look.sh <dir> lead`): a thread on Superego's own Lead profile
// with lanes under it in the sidebar (one working, one waiting on you; publishing landed and archived), its transcript
// (the request, the lanes started, publishing's report handled without a word as one line, then its question), the Board
// beside it with the plan, a decision and publishing's report with its proof, and its own question over the composer. Then
// the line opened (`lead-batch`), its name opening the board at publishing's row, its proof (`lead-proof`); the board alone and maximized, the window at 1440×900, and a gate asked at length (`lead-gate-*`),
// its card in the lead's thread answered there.
// Light and dark, into $SUPEREGO_SHOWCASE_OUT. Nothing
// is dressed up: the turns are scripted (test/showcase/lead.mjs), and everything else is the daemon's and the profile's.
// Last, the lead's lanes on other machines (`lead-board-remote`), which are made up on their way to the window (as
// machines.mjs makes up its machines): two on workbox (one at its tests, its Change a draft; one done, its pull request
// approved, opened from its row rather than landed here, with no Proof card), one on mbp, away; and the push rule.
// Then workbox's lane at its tests stalled, made up the same way: its chip and its menu (`lead-stalled`,
// `lead-stalled-menu`), its card on its row (`lead-card-stalled`), and the board once it's ignored (`lead-stalled-ignored`). Last, the push
// grant: offered in the rules, granted, its header line, its remote repointed (`lead-push-*`), and a lane in review's
// Archive (`lead-archive-review`).
import { writeFileSync } from 'node:fs'
import { ipcMain, app } from 'electron'
import { openApp, threadRow as row } from './harness.mjs'
import { CHILDREN, EARLIER, LEAD, LONG_GATE, MORE, PLAN, REQUEST } from './showcase/lead.mjs'

// Off until the scene's last part: the lead's id and this machine's daemon id, which its lanes there name, known then.
const remote = { on: false, lead: '', self: '', away: 0, stall: 0, ignored: false, push: undefined, granted: '' }
const WORKBOX = { id: 'workbox', label: 'workbox', state: 'connected', features: [], extensions: [], machine: { id: 'workbox-id', hostname: 'mikker-workbox' }, colour: 4 }
const MBP = { id: 'mbp', label: 'mbp', state: 'offline', features: [], extensions: [], machine: { id: 'mbp-id', hostname: 'Mikkels-MBP.localdomain' }, colour: 2 }
const farm = { root: '/home/me/hamster-farm', name: 'hamster-farm' }
/** workbox's threads: the lead's two lanes there. */
const there = () => {
  const now = Date.now()
  const lane = (id, title, status, activeAt) => ({ id, title, cwd: farm.root, createdAt: now - 3_600_000, activeAt, project: farm, status, parentAt: { machine: remote.self, thread: remote.lead } })
  return [
    lane('wb7', 'Wheel physics', { state: 'working' }, now),
    lane('wb9', 'Sound effects', { state: 'idle' }, now - 6 * 60_000),
  ]
}
/** What the lead's machine reads of them (`lead.lanes`): workbox's call and branches, mbp's as last kept. */
const lanesThere = () => [
  {
    id: 'workbox-id/wb7', answer: null, work: true, merged: false,
    remote: { machine: 'workbox-id', label: 'workbox', thread: 'wb7', title: 'Wheel physics', activity: { tool: 'bash', subject: 'npm test -- test/wheel.test.mjs', since: Date.now(), intent: 'test' } },
  },
  {
    id: 'workbox-id/wb9', answer: 'Squeaks, the wheel\'s rattle and a chime for the shop, off until the first click; 6 tests added.', work: true, merged: false,
    remote: { machine: 'workbox-id', label: 'workbox', thread: 'wb9', title: 'Sound effects', changes: { files: [{ path: 'src/sound.mjs', added: 118, removed: 0 }, { path: 'index.html', added: 9, removed: 2 }], added: 127, removed: 2 } },
  },
  { id: 'mbp-id/41', answer: null, work: null, merged: null, remote: { machine: 'mbp-id', label: 'mbp', thread: '41', title: 'Save sync', unread: true } },
]
const withMachines = (list) => remote.on ? [...list.filter((m) => m.id !== 'workbox' && m.id !== 'mbp'), WORKBOX, MBP] : list
const WHEEL_TESTS = { tool: 'bash', subject: 'npm test -- test/wheel.test.mjs', intent: 'test' }
/** Sound effects' report, as the lead's machine kept it when it reported: kept, though its pull request lands it. */
const SOUND_REPORT = {
  id: 'workbox-id/wb9', title: 'Sound effects', outcome: 'done', work: true, merged: false,
  answer: "Squeaks, the wheel's rattle and a chime for the shop, all off until the first click (browsers won't play before one).\n\n" +
    '- `src/sound.mjs`: one `AudioContext`, made on the first click\n- 6 tests added in `test/sound.test.mjs`\n\nWorth knowing:\n- The chime is a placeholder: swap in a real one before the release.',
  proof: { checks: [{ command: 'npm test', ok: true, at: 0 }, { command: 'npm run lint', ok: true, at: 0 }], shots: [] },
}
/**
 * Their reviews, as the lead's machine reads them off their threads there: Sound effects' pull request approved, its
 * checks passing; Wheel physics' Change a draft, its checks running. And the push rule: review branches to origin.
 */
const REVIEWS = {
  'workbox-id/wb9': { provider: 'github', key: 'github.com/mikker/hamster-farm#42', repo: 'mikker/hamster-farm', number: 42, url: 'https://github.com/mikker/hamster-farm/pull/42', bound: 'branch', title: 'Sound effects', state: 'open', checks: 'passing', failing: 0, review: 'approved' },
  'workbox-id/wb7': { provider: 'reforge', key: 'mikker/hamster-farm#7', repo: 'mikker/hamster-farm', number: 7, url: 'https://reforge.build/mikker/hamster-farm/changes/7', bound: 'branch', title: 'Wheel physics', state: 'draft', checks: 'pending', failing: 0, review: 'none' },
}
const ORIGIN = 'git@github.com:mikker/hamster-farm.git'
const REMOTES = [{ name: 'fork', urls: ['https://github.com/hamster-fan/hamster-farm.git'] }, { name: 'origin', urls: [ORIGIN] }]
/** The push rule as the board has it: granted for origin, until the scene's push part (`lead-push-*`) changes it. */
const PUSH = { remote: 'origin', url: ORIGIN, base: 'main', remotes: REMOTES }
/** The board's value with mbp unreachable since `remote.away`, workbox's lane at its tests stalled since `remote.stall`, Sound effects' report and their reviews. */
const boardOf = (value) => remote.on && value && typeof value === 'object' ? {
  ...value, unreachable: { 'mbp-id': remote.away }, remoteReports: [{ ...SOUND_REPORT, at: remote.away + 30 * 60_000 }],
  reviews: { ...value.reviews, ...REVIEWS }, push: remote.push ?? PUSH,
  ...(remote.stall ? { stalled: { ...value.stalled, 'workbox-id/wb7': { since: remote.stall, title: 'Wheel physics', activity: { ...WHEEL_TESTS, since: remote.stall } } } } : {}),
} : value
/** Each board the window watches, by lead: its watch and its value as last sent, to send again once mbp is away. */
const boards = new Map()
let longPlan

const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, run) => handle(channel, channel === 'superego:machines'
  ? async (...args) => withMachines(await run(...args))
  : channel === 'superego:call'
    ? async (event, machine, method, params) => {
      if (machine === 'workbox' || machine === 'mbp') {
        const value = method === 'threads.watch' && machine === 'workbox' && !params?.hidden ? there() : method === 'threads.watch' ? [] : null
        return { ok: true, result: method.endsWith('.watch') ? { sub: `${machine}-${method}`, value } : null }
      }
      // A grant from the board's rules: made up too (the scene's repository has no remotes), the board's rule with it.
      if (remote.on && machine === 'local' && method === 'action.run' && params?.id === 'lead.push') {
        remote.granted = params.params?.remote ?? 'none'
        remote.push = params.params?.remote ? { remote: params.params.remote, url: REMOTES.find((r) => r.name === params.params.remote).urls[0], base: 'main', remotes: REMOTES } : { base: 'main', remotes: REMOTES }
        return { ok: true, result: null }
      }
      // Its stall ignored on the board: the lead's machine has none to let be (it's made up), so it goes here.
      if (remote.stall && machine === 'local' && method === 'action.run' && params?.id === 'lead.quietStall' && params.params?.lane === 'workbox-id/wb7') {
        remote.stall = 0
        remote.ignored = true
      }
      const answer = await run(event, machine, method, params)
      if (answer.ok && machine === 'local' && method === 'value.watch' && params?.key === 'lead.board') boards.set(params.scope, { ...answer.result })
      if (longPlan && answer.ok && method === 'value.watch' && params?.key === 'lead.board') return { ...answer, result: { ...answer.result, value: { ...answer.result.value, plan: longPlan } } }
      if (!remote.on || !answer.ok || machine !== 'local') return answer
      if (method === 'lead.lanes' && params?.id === remote.lead) return { ...answer, result: [...answer.result, ...lanesThere()] }
      if (method === 'value.watch' && params?.key === 'lead.board' && params.scope === remote.lead) return { ...answer, result: { ...answer.result, value: boardOf(answer.result.value) } }
      return answer
    }
    : run)
app.on('web-contents-created', (_event, contents) => {
  const send = contents.send.bind(contents)
  contents.send = (channel, message, ...rest) => {
    if (channel === 'superego:event' && message?.method === '$machines') message = { ...message, params: withMachines(message.params) }
    if (channel === 'superego:event' && message?.method === 'value.changed' && message.params?.key === 'lead.board') {
      for (const watch of boards.values()) if (watch.sub === message.params.sub) watch.value = message.params.value
      message = { ...message, params: { ...message.params, value: longPlan ? { ...message.params.value, plan: longPlan } : boardOf(message.params.value) } }
    }
    return send(channel, message, ...rest)
  }
})

await openApp({ name: 'lead', timeout: 240_000 }, async (t) => {
  const { run, until } = t
  const [width, height] = (process.env.LOOK_SIZE ?? '1100x760').split('x').map(Number)
  await t.resize(width, height)
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  const list = () => t.call('thread.list', {})
  // Archived ones too: the publish lane is landed and archived as the scene goes.
  const byTitle = (title) => `Promise.all([window.superego.call('local', 'thread.list', {}), window.superego.call('local', 'thread.list', { archived: true })]).then(([l, a]) => [...l, ...a].find((t) => t.title === ${JSON.stringify(title)}))`

  // Hamster Farm, a project: the lead is its conversation. Its history: threads from before, done with.
  const farm = await t.call('action.run', { id: 'project.create', params: { path: project, name: 'Hamster Farm', icon: '🐹' } })
  for (const title of EARLIER) {
    const { id } = await t.call('thread.start', { cwd: project, title })
    await t.call('thread.seen', { thread: id })
  }
  const lead = await t.call('thread.start', { cwd: project, title: LEAD, profile: 'lead' })
  if (lead.profile?.name !== 'lead' || lead.profile.scope !== 'app') t.fail(`the lead runs ${JSON.stringify(lead.profile)}, not Superego's lead`)
  await t.call('thread.send', { thread: lead.id, text: REQUEST })

  // The lanes as the lead starts them, under it.
  for (const { title } of Object.values(CHILDREN)) {
    const child = await until(byTitle(title), `${title} started`, 60_000)
    if (child.parent !== lead.id) t.fail(`${title} is under ${child.parent}, not the lead (${lead.id})`)
  }
  // Each where the scene wants it: the shop working, publishing landed and archived by the lead without a word, breeding and the
  // lead each waiting on a question.
  const state = (title) => `${byTitle(title)}.then((t) => t?.status.state)`
  await until(`${byTitle(CHILDREN.publish.title)}.then((t) => t?.archived)`, 'publishing landed and archived', 60_000)
  await until(`${state(CHILDREN.breeding.title)}.then((s) => s === 'blocked')`, 'breeding asking', 60_000)
  await until(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === ${JSON.stringify(lead.id)})?.status.state === 'blocked')`, 'the lead asking', 60_000)
  // Titled after its plan, as it planned.
  if (!(await list()).some((t) => t.id === lead.id && t.title === PLAN)) t.fail(`the lead isn't titled after its plan (${PLAN})`)
  await t.check(`${state(CHILDREN.shop.title)}.then((s) => s === 'working')`, 'the shop still working')
  for (const thread of await list()) if (thread.status.state === 'error') t.fail(`${thread.title} failed: ${thread.status.msg}`)

  // The lead shown, its board beside it with the plan, the decision and breeding's question.
  // Its row is the project's: Hamster Farm, its conversation's title under it; opened, the title bar is the project's too.
  await until(`Boolean(${row(CHILDREN.breeding.title)})`, 'the lanes listed under Hamster Farm')
  await until(`document.querySelector('.psb-row[data-project="${farm.id}"] .psb-row__work')?.textContent === ${JSON.stringify(PLAN)}`, "Hamster Farm's row saying what its conversation is on")
  await run(`document.querySelector('.psb-row[data-project="${farm.id}"]').click()`)
  await until(`document.querySelector('.app__titlebar .thread__title')?.textContent === 'Hamster Farm' && document.querySelector('.app__titlebar .thread__title')?.dataset.title === ${JSON.stringify(PLAN)}`, 'the lead shown, titled as its project')
  await t.check(`!document.querySelector('.app__titlebar .thread__profile') && Boolean(document.querySelector('.app__titlebar .titlebar__icon'))`, "the conversation's title bar: the project's icon, no profile chip")
  await until(`Boolean(document.querySelector('.lead-board'))`, 'the board open')
  await until(`(() => { const b = document.querySelector('.lead-board')?.textContent ?? ''; return b.includes('Where should it live?') && b.includes(${JSON.stringify(PLAN)}) && b.includes('A full cage') })()`, 'the board filled in')
  await until(`Boolean(document.querySelector('.composer')?.closest('.thread')?.textContent.includes('Fix the README as well'))`, 'the question over the composer')
  await until(`document.querySelectorAll('.transcript .msg, .transcript .msg-from').length >= 3`, 'the transcript in')
  // Publishing's report handled without a word: one line in the thread, its report and proof on the board.
  await until(`document.querySelector('.transcript__activity')?.textContent === '1 update · 2 steps'`, 'the batch line')
  const loose = await run(`[...document.querySelectorAll('.transcript > .msg-from:not(.transcript__batch)')].map((m) => m.textContent)`)
  if (loose.some((m) => m.includes(CHILDREN.publish.title))) t.fail(`publishing's report not folded into the line: ${JSON.stringify(loose)}`)
  const publishRow = `[...document.querySelectorAll('.lead-board__row')].find((r) => r.querySelector('.lead-board__title')?.textContent === ${JSON.stringify(CHILDREN.publish.title)})`
  await until(`Boolean(${publishRow}?.querySelector('.lead-board__mark--landed'))`, "publishing landed on its row", 60_000)
  // What the children's branches changed: the board's tick works it out every 30s.
  await until(`Boolean(document.querySelector('.lead-board .is-live .lead-board__stat') && ${publishRow}.querySelector('.lead-board__totals .stat--add'))`, 'the branches\' changes on the board', 60_000)
  // What the working lane is at: its tests, a Test badge on its row.
  await until(`document.querySelector('.lead-board .lead-board__intent')?.textContent === 'Test'`, 'the shop\'s Test badge', 60_000)
  await run(`document.activeElement?.blur()`)
  const end = `document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight })`
  await t.both('lead', end)
  // More landed than fits, with another screen of plans below the working lanes.
  const original = boards.get(lead.id).value.plan
  const history = (count) => {
    const watch = boards.get(lead.id)
    const past = Array.from({ length: count }, (_, i) => ({ lanes: [{ ref: `Farm upgrade ${i + 1}`, landed: { sha: (0xabc0000 + i).toString(16) } }] }))
    const future = { lanes: Array.from({ length: 40 }, (_, i) => `Next release ${i + 1}`) }
    longPlan = count ? { ...original, waves: [...past, ...original.waves, future] } : undefined
    t.contents().send('superego:event', { machine: 'local', method: 'value.changed', params: { sub: watch.sub, key: 'lead.board', value: watch.value } })
  }
  const body = `document.querySelector('.lead-board__body')`
  const back = `[...document.querySelectorAll('button')].find(b => b.textContent === 'Back to Now')`
  const current = `(() => {
    const b = ${body}, view = b.getBoundingClientRect(), now = b.querySelector('.lead-board__now').getBoundingClientRect()
    const end = b.querySelector('.lead-board__row.is-live').getBoundingClientRect().bottom
    const target = Math.min(now.top - view.top - 8, Math.max(now.top - view.top - b.clientHeight * .45, end - view.bottom + 22))
    return Math.abs(target) < 1 && now.top >= view.top && end <= view.bottom && b.scrollTop > 500 && b.scrollHeight - b.scrollTop > b.clientHeight + 500
  })()`
  history(45)
  await until(current, 'Now between long history and future')
  await run(`${body}.closest('[data-column]').querySelector('.panes__close').click()`)
  await until(`!${body}`, 'board closed')
  await run(`document.querySelector('.lead-ask__board').click()`)
  await until(`${body} && ${body}.querySelector('.lead-board__row.is-live') && ${current}`, 'opening on Now with overflowing history')
  const start = await run(`${body}.scrollTop`)
  await t.resize(width, height + 180)
  await until(`${body}.scrollTop < ${start - 40} && ${current} && !${back}`, 'Now follows the taller viewport')
  await t.resize(width, height)
  await until(`Math.abs(${body}.scrollTop - ${start}) < 2 && ${current}`, 'Now follows the shorter viewport')
  const completed = (verb) => `[...document.querySelectorAll('button')].find(b => b.textContent === '${verb} completed')`
  await run(`${completed('Hide')}.click()`)
  await until(`!${body}.querySelector('.is-past') && !${back}`, 'history hidden')
  await run(`${completed('Show')}.click()`)
  await until(`${current} && !${back}`, 'history restored at Now')
  history(55)
  await until(`${body}.scrollTop > ${start + 200} && ${current}`, 'following new landings')
  await t.shot('lead-board-follow', `${body}.closest('[data-column]')`)
  await run(`${body}.scrollTop = 0`)
  await until(`Boolean(${back})`, 'away reading history')
  history(60)
  await until(`${body}.textContent.includes('Farm upgrade 60')`, 'another landing while reading')
  await t.check(`${body}.scrollTop === 0`, 'still reading history')
  await t.shot('lead-board-history', `${body}.closest('[data-column]')`)
  await run(`${back}.click()`)
  await until(`${current} && !${back}`, 'back to Now')
  const here = await run(`${body}.scrollTop`)
  await run(`${body}.scrollTop += 600`)
  await until(`Boolean(${back})`, 'away reading plans')
  await run(`${body}.scrollTop = ${here}`)
  await until(`!${back}`, 'scrolling back resumes following')
  history(65)
  await until(`${body}.scrollTop > ${here + 100} && ${current}`, 'following after return')
  // A keyboard inspection wins over following, without folding the proof on the next update.
  const press = (key) => run(`${body}.closest('.lead-board').dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true }))`)
  await press('k')
  await until(`${publishRow}.classList.contains('is-cursor')`, 'moved up from the first active lane')
  await press(' ')
  await until(`Boolean(${publishRow}.querySelector('.lead-board__proof'))`, 'proof opened by keyboard')
  await t.check(`[...${publishRow}.querySelectorAll('.lead-board__pchip')].map((c) => c.textContent).join() === '1 check,2 to know'`, "publishing's proof on its row")
  const reading = await run(`${body}.scrollTop`)
  history(70)
  await until(`${body}.textContent.includes('Farm upgrade 70')`, 'new landing during inspection')
  await t.check(`${body}.scrollTop === ${reading} && Boolean(${publishRow}.querySelector('.lead-board__proof'))`, 'inspection preserved')
  await press(' ')
  await until(`!${publishRow}.querySelector('.lead-board__proof')`, 'proof closed by keyboard')
  await run(`${back}.click()`)
  history(0)
  await until(`!${body}.textContent.includes('Farm upgrade')`, 'original plan restored')
  // The batch line opened, and its name opening the board at publishing's row: its report and proof.
  await run(`document.querySelector('.transcript__batch summary').click()`)
  await until(`Boolean(document.querySelector('.transcript__batch-items .msg-from'))`, 'the batch opened')
  await t.both('lead-batch', `document.querySelector('.transcript__batch').scrollIntoView({ block: 'center' })`)
  await run(`document.querySelector('.transcript__batch-items .turn-end a').click()`)
  await run(`document.querySelector('.transcript__batch summary').click()`)
  await until(`Boolean(${publishRow}?.querySelector('.lead-board__proof'))`, "publishing's row opened to its proof")
  await t.check(`${publishRow}.querySelector('.lead-board__check')?.textContent === 'node --test test/publish.test.mjspassed'`, 'its check, passed')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`lead-proof-${theme}`, `${publishRow}`)
  }
  // Closed again for the board's own shots.
  await run(`${publishRow}.querySelector('.lead-board__chips').click()`)
  await until(`!${publishRow}.querySelector('.lead-board__proof')`, "publishing's row closed")
  await run(`document.activeElement?.blur()`)
  // The board alone, then the window roomier.
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`lead-board-${theme}`, `document.querySelector('.lead-board').closest('[data-column]')`)
  }
  // The board maximized: each lane's live line in a second column.
  await run(`document.querySelector('.lead-board').closest('[data-column]').querySelector('.panes__maximize').click()`)
  await until(`Boolean(document.querySelector('.panes > .is-maximized .lead-board'))`, 'the board maximized')
  await t.both('lead-board-max')
  await run(`document.querySelector('.panes > .is-maximized .panes__maximize').click()`)
  await until(`!document.querySelector('.panes.has-maximized')`, 'the board restored')
  // Every spinning node turns on its rail: each phase of its turn, the arc's centre is the node's (where its rails
  // meet), at 1× and at 4×, and its ring (the rails knocked out around it) just takes the arc's outer edge. Frames of
  // each spinning lane at 4× (`lead-spin-<node>-<n>`), across a turn (the Now node rests still when the lead is idle).
  const spinning = `[...document.querySelectorAll('.lead-board__dot')].filter((d) => d.querySelector('.superego-glyph__spin'))`
  /** Each spinning node, its spinner held at `ms` into its turn: how far the arc's centre is from the node's, its ring and the arc's outer edge. */
  const at = (ms) => run(`${spinning}.map((d) => {
    const spin = d.querySelector('.superego-glyph__spin')
    for (const a of spin.getAnimations()) { a.pause(); a.currentTime = ${ms} }
    const c = spin.querySelector('circle').getBoundingClientRect(), n = d.getBoundingClientRect(), box = spin.getBoundingClientRect()
    const scale = spin.offsetWidth / 16
    return { node: d.dataset.node, dx: c.x + c.width / 2 - (n.x + n.width / 2), dy: c.y + c.height / 2 - (n.y + n.height / 2), ring: Number(d.dataset.ring),
      outer: (Number(spin.querySelector('circle').getAttribute('r')) + Number(spin.querySelector('circle').getAttribute('stroke-width')) / 2) * scale }
  })`)
  const spinsOn = async (zoom) => {
    const phases = [0, 200, 400, 600, 800, 1000, 1200, 1400]
    const seen = []
    for (const ms of phases) seen.push(...await at(ms))
    if (seen.length < phases.length) t.fail(`expected a working lane spinning, found ${seen.length / phases.length}`)
    for (const s of seen) {
      // A CSS pixel at 1×; at 4×, a device pixel's worth (a quarter of one).
      if (Math.hypot(s.dx, s.dy) > 0.3 / zoom) t.fail(`${s.node}'s spinner turns off its centre at ${zoom}×: ${s.dx.toFixed(2)}, ${s.dy.toFixed(2)}px`)
      if (s.outer > s.ring || s.ring - s.outer > 0.5) t.fail(`${s.node}'s ring (${s.ring}px) doesn't fit its arc (outer edge ${s.outer}px)`)
    }
  }
  await spinsOn(1)
  t.contents().setZoomFactor(4)
  await until(`${spinning}.length >= 1`, 'the board at 4×')
  await spinsOn(4)
  const nodes = await run(`${spinning}.map((d) => d.dataset.node)`)
  for (const node of nodes) {
    await run(`document.querySelector('[data-node=${JSON.stringify(node)}]').scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })`)
    await t.settled()
    // One box for its frames, so they line up: the node with room around it, in the page's pixels at 4× (the capture's at 1×).
    const box = await run(`(() => { const r = document.querySelector('[data-node=${JSON.stringify(node)}]').getBoundingClientRect(); return { x: (r.x - 14) * 4, y: (r.y - 14) * 4, width: (r.width + 28) * 4, height: (r.height + 28) * 4 } })()`)
    for (const [i, ms] of [0, 400, 800, 1200].entries()) {
      await at(ms)
      await t.shot(`lead-spin-${node.replace(/[^a-z0-9]+/gi, '-')}-${i + 1}`, `({ getBoundingClientRect: () => (${JSON.stringify(box)}) })`)
    }
  }
  t.contents().setZoomFactor(1)
  await run(`${spinning}.forEach((d) => d.querySelector('.superego-glyph__spin').getAnimations().forEach((a) => a.play()))`)
  const startLanes = async (lanes) => {
    for (const { title, prompt } of lanes) await t.call('thread.start', { cwd: project, parent: lead.id, title, prompt })
  }
  const pair = MORE.slice(0, 2)
  await t.resize(width, 980)
  await startLanes(pair)
  // Four branches meeting at Review, in a narrow pane.
  longPlan = { ...original, waves: original.waves.map((w) => w.title === 'Build'
    ? { ...w, lanes: [...w.lanes, ...pair.map(({ title }) => ({ ref: title }))] } : w) }
  const watch = boards.get(lead.id)
  t.contents().send('superego:event', { machine: 'local', method: 'value.changed', params: { sub: watch.sub, key: 'lead.board', value: watch.value } })
  await run(`(() => { const col = ${body}.closest('[data-column]'); col.style.flex = '0 0 420px'; col.style.width = '420px' })()`)
  await until(`(() => {
    const b = ${body}, label = b.querySelector('.is-now').getBoundingClientRect()
    const curves = [...b.querySelectorAll('.lead-board__wire')].filter(p => p.getAttribute('d').includes('C'))
    const first = b.querySelector('.lead-board__now + .lead-board__row .lead-board__dot').getBoundingClientRect()
    return curves.length === 8 && curves.every(p => p.getBoundingClientRect().right < label.left - 10)
      && first.top - label.bottom > 40 && b.scrollWidth <= b.clientWidth
  })()`, 'four branches clear Now and have room to turn before the first node')
  await run(`${body}.querySelector('.lead-board__now').scrollIntoView({ block: 'start' })`)
  await t.theme('light')
  await t.shot('lead-board-four', `${body}.closest('[data-column]')`)
  history(0)
  // Seven lanes live at once, past the board's five tracks: none folded away, the gutter wider for them.
  await t.resize(width, height)
  await startLanes(MORE.slice(2))
  for (const { title } of MORE) await until(`${state(title)}.then((s) => s === 'working')`, `${title} working`, 60_000)
  await until(`(() => { const b = document.querySelector('.lead-board'); return ${JSON.stringify(MORE.map((m) => m.title))}.every((t) => b?.textContent.includes(t)) && !b.querySelector('[data-key="more"]') })()`, 'every live lane on the board', 30_000)

  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`lead-board-many-${theme}`, `document.querySelector('.lead-board').closest('[data-column]')`)
  }
  await run(`(() => { const col = document.querySelector('.lead-board').closest('[data-column]'); col.style.flex = ''; col.style.width = '' })()`)
  // The site's hero (../site/shots.sh): the window's buttons drawn in, and the thread holding the focus.
  await t.resize(1440, 900)
  await t.emulateFocus()
  await t.lights()
  await t.both('lead-wide', `${end}; document.querySelector('.thread__scroll').focus({ preventScroll: true, focusVisible: true })`)

  // A gate asked at length (`lead-gate-*`): the lead's own question answered, its next turn asks how to announce it, a
  // long Markdown question and three long options with long descriptions. Its question drawn as Markdown, clamped with
  // "more" (opened too); each option's label on its own lines, wrapping, never clipped, its description under it at
  // full width; nothing spilling out of its row or into the rows around it. At 420px, 520px and maximized, each at 4×
  // too (`…@4x`).
  // Tall enough for the row opened at 420px, whole.
  await t.resize(width, 1500)
  await run(`[...document.querySelectorAll('.thread .ask-option')].find((b) => b.textContent.includes('Fix both')).click()`)
  const gate = `document.querySelector('.lead-board [data-key=${JSON.stringify(`lane:${LONG_GATE.about}`)}]')`
  await until(`Boolean(${gate}?.querySelector('.lead-board__options')) && ${gate}.textContent.includes('How should we announce it?')`, 'the gate asked at length', 60_000)
  await run(`document.activeElement?.blur()`)
  /** What's wrong with the gate's row as drawn now: none, or each thing in words. */
  const problems = (opened) => run(`(() => {
    const row = ${gate}, out = []
    const r = row.getBoundingClientRect()
    const rows = [...row.parentElement.children].filter((el) => el.matches('.lead-board__row, .lead-board__now'))
    const i = rows.indexOf(row)
    if (rows[i - 1] && rows[i - 1].getBoundingClientRect().bottom > r.top + 0.5) out.push('it overlaps the row above')
    if (rows[i + 1] && rows[i + 1].getBoundingClientRect().top < r.bottom - 0.5) out.push('it overlaps the row below')
    for (const el of row.querySelectorAll('.lead-board__q *, .lead-board__options *')) {
      const b = el.getBoundingClientRect()
      if (!b.width) continue
      if (b.right > r.right + 0.5 || b.left < r.left - 0.5 || b.bottom > r.bottom + 0.5) out.push(el.className + ' spills out of its row')
    }
    for (const el of row.querySelectorAll('.lead-board__label, .lead-board__desc')) if (el.scrollWidth > el.clientWidth + 1) out.push(el.textContent.slice(0, 30) + '… is clipped')
    const words = row.querySelector('.lead-board__words')
    const room = row.querySelector('.lead-board__options').getBoundingClientRect().width
    for (const option of row.querySelectorAll('.lead-board__options button:not(.lead-board__other)')) {
      const column = option.querySelector('.lead-board__option'), d = option.querySelector('.lead-board__desc')
      const label = option.querySelector('.lead-board__label').getBoundingClientRect(), desc = d.getBoundingClientRect(), own = column.getBoundingClientRect()
      if (desc.top < label.bottom - 0.5 || Math.abs(desc.left - label.left) > 0.5) out.push('a description beside its label, not under it')
      if (desc.width < own.width - 0.5) out.push('a description narrower than its option')
      // Wrapping onto more lines while there's room beside it: squeezed.
      const wraps = desc.height > parseFloat(getComputedStyle(d).lineHeight) * 1.5
      const cap = parseFloat(getComputedStyle(column).maxWidth) || Infinity
      if (wraps && own.width < Math.min(room - 40, cap) - 10) out.push('a description squeezed to ' + Math.round(own.width) + 'px')
    }
    if (!words.querySelector('strong') || !words.querySelector('code')) out.push('the question not drawn as Markdown')
    if (words.textContent.includes('**')) out.push('Markdown shown raw')
    if (${opened} ? words.querySelector('.md--clamped') : !words.querySelector('.md--clamped')) out.push(${opened} ? 'still clamped' : 'not clamped')
    if (!row.querySelector('.lead-board__more')) out.push('no more')
    if (row.querySelector('.lead-board__more').textContent !== (${opened} ? 'less' : 'more')) out.push('more says ' + row.querySelector('.lead-board__more').textContent)
    return out
  })()`)
  const debug = t.contents().debugger
  if (!debug.isAttached()) debug.attach()
  /** The gate's row as `lead-gate-<name>-<theme>`, and at 4× (`@4x`), each checked. */
  const gateShots = async (name) => {
    await run(`${gate}.scrollIntoView({ block: 'center', behavior: 'instant' })`)
    for (const opened of [false, true]) {
      if (opened) await run(`${gate}.querySelector('.lead-board__more').click()`)
      await t.settled()
      const wrong = await problems(opened)
      if (wrong.length) t.fail(`the gate at length, ${name}${opened ? ', opened' : ''}: ${wrong.join('; ')}`)
      for (const theme of ['light', 'dark']) {
        await t.theme(theme)
        const file = `lead-gate-${name}${opened ? '-opened' : ''}-${theme}`
        const path = await t.shot(file, gate)
        if (!path) continue
        // 4× the page's own pixels, whatever the screen's.
        const box = await run(`(() => { const r = ${gate}.getBoundingClientRect(); return { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height), scale: 4 / devicePixelRatio } })()`)
        const { data } = await debug.sendCommand('Page.captureScreenshot', { format: 'png', clip: box })
        writeFileSync(path.replace(/\.png$/, '@4x.png'), Buffer.from(data, 'base64'))
      }
    }
    // Folded again for the next.
    await run(`${gate}.querySelector('.lead-board__more').click()`)
  }
  const column = `document.querySelector('.lead-board').closest('[data-column]')`
  for (const px of [420, 520]) {
    await run(`(() => { const col = ${column}; col.style.flex = '0 0 ${px}px'; col.style.width = '${px}px' })()`)
    await gateShots(`${px}`)
  }
  await run(`(() => { const col = ${column}; col.style.flex = ''; col.style.width = '' })()`)
  await run(`${column}.querySelector('.panes__maximize').click()`)
  await until(`Boolean(document.querySelector('.panes > .is-maximized .lead-board'))`, 'the board maximized')
  await gateShots('max')
  await run(`document.querySelector('.panes > .is-maximized .panes__maximize').click()`)
  await until(`!document.querySelector('.panes.has-maximized')`, 'the board restored')
  // The same gate, a card at the end of the lead's thread, beside the conversation: no "Answering:" line, the message box
  // the lead's (`lead-gate-card`). Answered on its card, the board shows it decided there, its question gone.
  await t.resize(width, height)
  const card = `[...document.querySelectorAll('.thread__scroll .ask')].find((c) => c.textContent.includes('How should we announce it?'))`
  await until(`Boolean(${card})`, "the gate's card in the lead's thread")
  if (await run(`Boolean(document.querySelector('.dock .answering'))`)) t.fail("the gate's card holds the message box")
  await run(`${card}.scrollIntoView({ block: 'end', behavior: 'instant' })`)
  await t.both('lead-gate-card')
  await run(`[...${card}.querySelectorAll('.ask-option')].find((b) => b.textContent.includes('Announce as-is')).click()`)
  await until(`Boolean(${gate}?.textContent.includes('You decided Announce as-is & stop in the thread')) && !${gate}.querySelector('.lead-board__options')`, 'the gate decided in the thread, on the board', 30_000)
  await until(`!(${card})`, 'its card gone')

  // Lanes on other machines: the lanes here past the first three put away, workbox's two and mbp's drawn, each its
  // machine's chip after its title in its colour; one at its tests, one in review (its pull request on its row), mbp's muted, away since 40
  // minutes ago.
  for (const { title } of MORE) {
    const { id } = await run(byTitle(title))
    await t.call('thread.stop', { thread: id })
    await t.call('action.run', { id: 'thread.archive', params: { thread: id } })
  }
  Object.assign(remote, { on: true, lead: lead.id, self: await run(`window.superego.machines().then((l) => l.find((m) => m.id === 'local').machine.id)`), away: Date.now() - 40 * 60_000 })
  t.contents().send('superego:event', { machine: 'app', method: '$machines', params: await run(`window.superego.machines()`) })
  // The board's value again, with mbp away.
  const watched = boards.get(lead.id)
  if (!watched) t.fail("the board's value isn't watched")
  t.contents().send('superego:event', { machine: 'local', method: 'value.changed', params: { sub: watched.sub, key: 'lead.board', value: watched.value } })
  // workbox's lane to land, opened where it's folded past the last track.
  await run(`document.querySelector('.lead-board [data-key="more"]')?.click()`)
  const board = `document.querySelector('.lead-board')`
  await until(`(() => { const b = ${board}; return b?.querySelectorAll('.lead-board__machine').length === 3 && Boolean(b.querySelector('.lead-board__review[data-review="github.com/mikker/hamster-farm#42"]')) && b.textContent.includes('mbp · unreachable since') && !${JSON.stringify(MORE.map((m) => m.title))}.some((t) => b.textContent.includes(t)) })()`, 'the lanes on other machines', 30_000)
  await run(`document.activeElement?.blur(); ${board}.querySelector('.lead-board__review[data-review="github.com/mikker/hamster-farm#42"]').closest('.lead-board__row').scrollIntoView({ block: 'end' })`)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`lead-board-remote-${theme}`, `${board}.closest('[data-column]')`)
  }

  // workbox's lane at its tests stalled 17 minutes: its chip says it's been running that long, Stop beside it, and the
  // line of what needs the user names it. The chip's menu: Ignore, or Remind me in 15 min or 1 hour. Ignored, it's off
  // the board.
  const resend = () => t.contents().send('superego:event', { machine: 'local', method: 'value.changed', params: { sub: watched.sub, key: 'lead.board', value: watched.value } })
  // Mid-minute: the board's clock ticks every 20 seconds.
  remote.stall = Date.now() - 17.5 * 60_000
  resend()
  const stalled = `${board}.querySelector('.lead-board__stall')`
  await until(`${stalled}?.textContent === 'running 17m' && ${board}.querySelector('.lead-board__needs').textContent.includes('Wheel physics running long')`, 'the lane at its tests stalled')
  await run(`document.activeElement?.blur(); ${stalled}.closest('.lead-board__row').scrollIntoView({ block: 'center' })`)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`lead-stalled-${theme}`, `${board}.closest('[data-column]')`)
  }
  // The stall's flag on its row (It's fine, a reply to the lane), not in the lead's thread (it's the board's); Send
  // back's field opened. Sound effects has none: its pull request lands it, and its row says how that stands.
  const laneCard = (key) => `document.querySelector('.lead-board__flag[data-flag="${key}"]')`
  await until(`Boolean(${laneCard('stalled:workbox-id/wb7')})`, "the lane's Stalled flag on the board")
  if (await run(`Boolean(${laneCard('proof:workbox-id/wb9')})`)) t.fail('a Proof flag on a lane its pull request lands')
  if (await run(`Boolean(document.querySelector('.thread__scroll .lead-board__flag'))`)) t.fail('a Stalled flag in the thread')
  await run(`${laneCard('stalled:workbox-id/wb7')}.querySelector('[data-action="reply"]').click()`)
  await until(`Boolean(${laneCard('stalled:workbox-id/wb7')}.querySelector('.lead-board__reply'))`, 'its reply opened')
  for (const [file, key] of [['lead-card-stalled', 'stalled:workbox-id/wb7']]) {
    await run(`document.activeElement?.blur(); ${laneCard(key)}.closest('.lead-board__row').scrollIntoView({ block: 'center' })`)
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await t.shot(`${file}-${theme}`, `${board}.closest('[data-column]')`)
    }
  }
  await t.mouse('.lead-board__stall')
  await until(`[...document.querySelectorAll('.superego-menu .superego-menu__item')].map((i) => i.textContent).join() === 'Ignore,Remind me in 15 min,Remind me in 1 hour'`, "the stall's menu")
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`lead-stalled-menu-${theme}`, `${board}.closest('[data-column]')`)
  }
  await t.click('.superego-menu .superego-menu__item', 'Ignore')
  for (const end = Date.now() + 10_000; !remote.ignored;) {
    if (Date.now() > end) t.fail('Ignore never asked the lead to let the stall be')
    await new Promise((r) => setTimeout(r, 50))
  }
  resend()
  await until(`!${stalled} && !${board}.querySelector('.lead-board__needs')?.textContent.includes('Wheel physics')`, 'the stall off the board')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`lead-stalled-ignored-${theme}`, `${board}.closest('[data-column]')`)
  }

  // The push rule (`lead-push-*`): none granted, the board's ··· → Pushing and keys offers each remote; granted for
  // origin there, its line in the header; origin repointed since, the line red and the rules offering it again. And
  // Sound effects' Archive, its pull request still open: it says it still lands when that merges.
  remote.push = { base: 'main', remotes: REMOTES }
  resend()
  await until(`!${board}.querySelector('.lead-board__push')`, 'no push line while none is granted')
  await run(`document.querySelector('.lead-board__more[aria-label="More"]').click()`)
  await until(`[...document.querySelectorAll('.superego-menu .superego-menu__item')].some((i) => i.textContent === 'Pushing and keys…')`, 'Pushing and keys in ···')
  await t.click('.superego-menu .superego-menu__item', 'Pushing and keys…')
  const offer = (name) => `[...document.querySelectorAll('.lead-board__grants button')].find((b) => b.textContent.startsWith('Let it push review branches to ${name}'))`
  await until(`Boolean(${offer('origin')} && ${offer('fork')})`, 'each remote offered')
  await run(`document.activeElement?.blur()`)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`lead-push-offer-${theme}`, `${board}.closest('[data-column]')`)
  }
  await run(`${offer('origin')}.click()`)
  for (const end = Date.now() + 10_000; remote.granted !== 'origin';) {
    if (Date.now() > end) t.fail('Let it push never asked lead.push')
    await new Promise((r) => setTimeout(r, 50))
  }
  resend()
  await until(`!${offer('origin')} && Boolean(${offer('fork')}) && [...document.querySelectorAll('.lead-board__grants button')].some((b) => b.textContent === 'Ask before every push') && ${board}.querySelector('.lead-board__rule p').textContent.startsWith('Pushes review branches to origin (github.com/mikker/hamster-farm) without asking.')`, 'granted, in the rules')
  await run(`document.activeElement?.blur()`)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`lead-push-granted-${theme}`, `${board}.closest('[data-column]')`)
  }
  await run(`${board}.querySelector('.lead-board__help').click()`)
  await until(`!${board}.querySelector('.lead-board__help') && ${board}.querySelector('.lead-board__push')?.textContent === 'Pushes review branches to origin'`, 'its line in the header')
  await run(`document.activeElement?.blur()`)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`lead-push-line-${theme}`, `${board}.closest('[data-column]')`)
  }
  remote.push = { remote: 'origin', problem: `origin points to git@github.com:someone-else/hamster-farm.git now (granted for ${ORIGIN})`, base: 'main', remotes: [REMOTES[0], { name: 'origin', urls: ['git@github.com:someone-else/hamster-farm.git'] }] }
  resend()
  await until(`Boolean(${board}.querySelector('.lead-board__push.is-problem'))`, 'the problem in red')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`lead-push-problem-${theme}`, `${board}.closest('[data-column]')`)
  }
  await run(`${board}.querySelector('.lead-board__push').click()`)
  await until(`Boolean(${offer('origin')})`, 'origin offered again')
  await run(`document.activeElement?.blur()`)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`lead-push-problem-rules-${theme}`, `${board}.closest('[data-column]')`)
  }
  await run(`${board}.querySelector('.lead-board__help').click()`)
  const archiveSound = `[...${board}.querySelectorAll('.lead-board__row')].find((r) => r.textContent.includes('Sound effects'))?.querySelector('[aria-label^="Archive"]')`
  await until(`${archiveSound}?.getAttribute('aria-label') === 'Archive (lands when PR #42 merges)'`, "Sound effects' Archive")
  await run(`${archiveSound}.setAttribute('data-look-archive', ''); ${archiveSound}.closest('.lead-board__row').scrollIntoView({ block: 'center' })`)
  await t.hover('[data-look-archive]')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.hover('[data-look-archive]')
    await new Promise((r) => setTimeout(r, 900))
    await t.shot(`lead-archive-review-${theme}`, `${board}.closest('[data-column]')`)
  }
})
