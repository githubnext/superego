// Lead at work, for the public site's hero (run by `test/look.sh <dir> lead`): a thread on Superego's own Lead profile
// with three lanes under it in the sidebar (one working, one done, one waiting on you), its transcript (the request, the
// lanes started, their reports relayed), the Board beside it with the plan and a decision, and its own question over
// the composer. Then the board alone and maximized, and the window at 1440×900. Light and dark, into $SUPEREGO_SHOWCASE_OUT. Nothing
// is dressed up: the turns are scripted (test/showcase/lead.mjs), and everything else is the daemon's and the profile's.
import { openApp } from './harness.mjs'
import { CHILDREN, EARLIER, LEAD, MORE, REQUEST } from './showcase/lead.mjs'

await openApp({ name: 'lead', timeout: 240_000 }, async (t) => {
  const { run, until } = t
  const [width, height] = (process.env.LOOK_SIZE ?? '1100x760').split('x').map(Number)
  await t.resize(width, height)
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  const list = () => t.call('thread.list', {})
  const byTitle = (title) => `window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.title === ${JSON.stringify(title)}))`

  // The project's history: threads from before, done with.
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
  // Each where the scene wants it: home working, docs done, deploy and the lead each waiting on a question.
  const state = (title) => `${byTitle(title)}.then((t) => t?.status.state)`
  await until(`${state(CHILDREN.docs.title)}.then((s) => s === 'done')`, 'the docs done', 60_000)
  await until(`${state(CHILDREN.deploy.title)}.then((s) => s === 'blocked')`, 'deploy asking', 60_000)
  await until(`${state(LEAD)}.then((s) => s === 'blocked')`, 'the lead asking', 60_000)
  await t.check(`${state(CHILDREN.home.title)}.then((s) => s === 'working')`, 'the home page still working')
  for (const thread of await list()) if (thread.status.state === 'error') t.fail(`${thread.title} failed: ${thread.status.msg}`)

  // The lead shown, its board beside it with the plan, the decision and deploy's question.
  const row = (title) => `[...document.querySelectorAll('.threads-project .superego-list-item')].find((li) => li.querySelector('.threads__title')?.textContent === ${JSON.stringify(title)})`
  await until(`Boolean(${row(CHILDREN.deploy.title)})`, 'the children listed')
  await run(`${row(LEAD)}.click()`)
  await until(`document.querySelector('.thread__title')?.textContent === ${JSON.stringify(LEAD)}`, 'the lead shown')
  await until(`Boolean(document.querySelector('.lead-board'))`, 'the board open')
  await until(`(() => { const b = document.querySelector('.lead-board')?.textContent ?? ''; return b.includes('Where should the site live?') && b.includes('Public site') && b.includes('Publish with') })()`, 'the board filled in')
  await until(`Boolean(document.querySelector('.composer')?.closest('.thread')?.textContent.includes('Fix the README as well'))`, 'the question over the composer')
  await until(`document.querySelectorAll('.transcript .msg, .transcript .msg-from').length >= 3`, 'the transcript in')
  // What the children's branches changed: the board's tick works it out every 30s.
  await until(`document.querySelectorAll('.lead-board .lead-board__stat').length >= 2`, 'the branches\' changes on the board', 60_000)
  // What the working lane is at: its tests, a Test badge on its row.
  await until(`document.querySelector('.lead-board .lead-board__intent')?.textContent === 'Test'`, 'the home page\'s Test badge', 60_000)
  await run(`document.activeElement?.blur()`)
  const end = `document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight })`
  await t.both('lead', end)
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
  // Seven lanes live at once, past the board's five tracks: none folded away, the gutter wider for them.
  for (const { title, prompt } of MORE) await t.call('thread.start', { cwd: project, parent: lead.id, title, prompt })
  for (const { title } of MORE) await until(`${state(title)}.then((s) => s === 'working')`, `${title} working`, 60_000)
  await until(`(() => { const b = document.querySelector('.lead-board'); return ${JSON.stringify(MORE.map((m) => m.title))}.every((t) => b?.textContent.includes(t)) && !b.querySelector('[data-key="more"]') })()`, 'every live lane on the board', 30_000)
  // At 420px.
  await run(`(() => { const col = document.querySelector('.lead-board').closest('[data-column]'); col.style.flex = '0 0 420px'; col.style.width = '420px' })()`)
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
})
