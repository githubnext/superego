// A thread's task group and its steps (run by `test/look.sh <dir> work-folds`): each fold's chevron after its title on
// the title's line, nothing hung in the gutter left of the text, at a normal width and a narrow one; the row folded by a
// click on its title and by the keyboard (Enter, Space) on the focused row. Screenshots into $SUPEREGO_SHOWCASE_OUT.
import { openApp, threadRow } from './harness.mjs'
import { threads } from './showcase/threads.mjs'

await openApp({ name: 'work-folds', timeout: 240_000, size: [1100, 760] }, async (t) => {
  const { run, until, check } = t
  await until(`Boolean(document.querySelector('.app__empty'))`, 'the window')
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  const thread = threads[0]
  const { id } = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)}, title: 'Offline seeds' })`)
  const state = `window.superego.call('local', 'thread.list', {}).then((list) => list.find((s) => s.id === '${id}')?.status.state)`
  for (const text of [thread.prompt, ...thread.followUps]) {
    await run(`window.superego.call('local', 'thread.send', { thread: '${id}', text: ${JSON.stringify(text)} })`)
    await until(`${state}.then((s) => s === 'done' || s === 'error')`, 'the answer')
  }
  await until(`(() => { const li = ${threadRow('Offline seeds')}; li?.click(); return Boolean(li) })()`, 'the thread in the sidebar')
  await until(`Boolean(document.querySelector('details.task'))`, 'a task in the thread')

  const TASK = `[...document.querySelectorAll('details.task')].find((d) => d.textContent.includes('Fixing the offline seeds'))`
  // Where the task's row and its chevron are, against the thread's column: the chevron after the title, on its line,
  // and nothing of the row left of the column (the gutter a narrow thread hasn't got).
  const placed = (label) => check(`(() => {
    const task = ${TASK}
    const summary = task.querySelector(':scope > summary')
    const chevron = summary.querySelector('.row__chevron').getBoundingClientRect()
    const title = summary.querySelector('.task__title').getBoundingClientRect()
    const icon = summary.querySelector('.task__icon, .superego-status').getBoundingClientRect()
    const column = task.closest('.thread__column').getBoundingClientRect()
    const row = summary.getBoundingClientRect()
    const scroll = task.closest('.thread__scroll').getBoundingClientRect()
    const mid = (r) => r.top + r.height / 2
    return chevron.left >= title.right - 1 && Math.abs(mid(chevron) - mid(title)) < 3 && icon.left >= column.left - 1
      && row.left >= scroll.left && chevron.right <= column.right + 6
  })()`, `${label}: the chevron after the task's title, on its line, the row inside the thread`)

  for (const [label, width] of [['normal', 1100], ['narrow', 600]]) {
    await t.resize(width, 760)
    await run(`(() => { const task = ${TASK}; task.dataset.look = ''; task.open = false; task.scrollIntoView({ block: 'center' }) })()`)
    await t.settled()
    await t.hover(`details.task[data-look] > summary .task__title`)
    await until(`getComputedStyle(${TASK}.querySelector('.row__chevron')).opacity === '1'`, `${label}: the chevron shown on hover`)
    await placed(label)
    await t.shot(`work-folds-${label}`)
    // A real click on the title opens it; its steps under it, each one's chevron after its own title.
    await t.mouse(`details.task[data-look] > summary .task__title`)
    await until(`${TASK}.open && ${TASK}.querySelectorAll('.run__steps .step').length > 0`, `${label}: the task opened by a click`)
    await placed(`${label}, open`)
    await check(`[...${TASK}.querySelectorAll('.run__steps summary.row')].every((row) => {
      const chevron = row.querySelector('.row__chevron').getBoundingClientRect()
      const label = row.querySelector('.row__label').getBoundingClientRect()
      return chevron.left >= label.right - 1 && row.firstElementChild !== row.querySelector('.row__chevron')
    })`, `${label}: each step's chevron after its label`)
    // A step's verb (sans), subject (mono) and +N −N on one baseline: where an empty inline-block sits in each (its
    // bottom is its baseline), the same to the pixel; the row as tall as it was.
    await check(`[...${TASK}.querySelectorAll('.run__steps summary.row')].filter((row) => row.querySelector(':scope > .row__arg')).every((row) => {
      const parts = [...row.querySelectorAll(':scope > :is(.row__label, .row__arg, .row__meta)')]
      const baselines = parts.map((part) => {
        const probe = part.appendChild(document.createElement('span'))
        probe.style.display = 'inline-block'
        const y = probe.getBoundingClientRect().bottom
        probe.remove()
        return y
      })
      return baselines.every((y) => Math.abs(y - baselines[0]) < 0.5) && row.getBoundingClientRect().height === 26
    }) && Boolean(${TASK}.querySelector('.run__steps summary.row > .row__arg + .row__chevron + .row__meta'))`, `${label}: each step's words on one baseline, its row 26px`)
    await t.shot(`work-folds-${label}-open`)
  }

  // The keyboard folds the focused row, as ever: Enter, then Space.
  await t.emulateFocus()
  await run(`${TASK}.querySelector(':scope > summary').focus()`)
  await check(`document.activeElement === ${TASK}.querySelector(':scope > summary')`, 'the task row focused')
  // As a keyboard sends them: the key down, its character, the key up (a summary acts on the character).
  const press = (keyCode, char) => { for (const type of ['keyDown', 'char', 'keyUp']) t.contents().sendInputEvent({ type, keyCode: type === 'char' ? char : keyCode }) }
  press('Enter', '\r')
  await until(`!${TASK}.open`, 'Enter folds it')
  press('Space', ' ')
  await until(`${TASK}.open`, 'Space opens it')
  await check(`document.activeElement === ${TASK}.querySelector(':scope > summary')`, 'the row keeps the focus')
  await check(`getComputedStyle(${TASK}.querySelector(':scope > summary .row__chevron')).opacity === '1'`, 'the chevron shown while open and focused')
})
