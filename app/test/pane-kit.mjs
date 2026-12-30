// What the agent shows in a folder and in Processes (run by `test/look.sh <dir> pane-kit`): a folder pane and the
// Processes pane beside a thread, then the agent's acts in each, as its pane_act does them (from the thread, by the
// `pane.act` action): a file deep in the folder revealed (its folders opened, selected and marked), and another process
// selected, its output followed to the end; each with what the agent showed (Back, ×); no pane opened, the keyboard
// where it was. Light and dark, before and after, into $SUPEREGO_SHOWCASE_OUT. On the way it checks what only the app
// can: the reads answered by the panes that draw them, a path outside the folder refused and said in the pane.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openApp, threadRow } from './harness.mjs'
import { threads } from './showcase/threads.mjs'

await openApp({ name: 'pane-kit', timeout: 240_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1800, 860)
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  // A deeper tree than the wheel's, for the reveal to open its way into.
  for (const file of ['src/breeding/litters/size.mjs', 'src/breeding/litters/weaning.mjs', 'src/breeding/pairs.mjs', 'src/cages/bedding.mjs', 'docs/care.md']) {
    mkdirSync(join(project, file, '..'), { recursive: true })
    writeFileSync(join(project, file), `// ${file}\nexport {}\n`)
  }
  const { id } = await run(`window.superego.call('local', 'thread.start', { cwd: ${JSON.stringify(project)} })`)
  await run(`window.superego.call('local', 'thread.send', { thread: '${id}', text: ${JSON.stringify(threads[0].prompt)} })`)
  const settled = `window.superego.call('local', 'thread.list', {}).then((l) => ['done', 'error'].includes(l.find((t) => t.id === '${id}')?.status.state))`
  await until(settled, 'an answer')
  await run(`window.superego.call('local', 'thread.seen', { thread: '${id}' })`)
  const title = await run(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === '${id}').title)`)
  await until(`Boolean(${threadRow(title)})`, 'the thread listed')
  await run(`${threadRow(title)}.click()`)
  await until(`document.querySelectorAll('.transcript .msg').length >= 2`, 'thread shown')
  await t.emulateFocus()
  await t.call('app.settings.set', { key: 'app.panes.layout', value: 'scroll' }, 'app')
  const both = (name) => t.both(`pane-kit-${name}`, `document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight })`)

  // The folder's dev server and the thread's tests, each with output to follow.
  const start = (params) => t.call('action.run', { id: 'processes.start', params })
  await start({ folder: project, name: 'dev', command: 'for i in $(seq 1 60); do echo "compiled src/module-$i.mjs in $((i % 9 + 3))ms"; done; echo "ready in 340ms"; sleep 600', ready: 'ready in' })
  await start({ thread: id, name: 'tests', command: 'for i in $(seq 1 40); do echo "✓ wheel spins at speed $i"; done; echo "40 passing"' })
  const listed = `window.superego.call('local', 'processes.list', { thread: '${id}' })`
  await until(`${listed}.then((l) => l.some((p) => p.name === 'dev' && p.state === 'running') && l.some((p) => p.name === 'tests' && p.state === 'exited'))`, 'the server up, the tests done')
  const processes = await run(listed)
  const tests = processes.find((p) => p.name === 'tests')
  const dev = processes.find((p) => p.name === 'dev')

  const folder = await t.call('pane.open', { thread: id, kind: 'folder', params: { path: '' } })
  const list = await t.call('pane.open', { thread: id, kind: 'processes', params: { id: tests.id } })
  await t.call('pane.resize', { thread: id, width: 0.3 })
  await t.call('pane.resize', { thread: id, pane: folder.id, width: 0.2 })
  await t.call('pane.resize', { thread: id, pane: list.id, width: 0.34 })
  await until(`Boolean(document.querySelector('[data-column="${folder.id}"] .files-tree__row[data-path="src"]'))`, 'the folder')
  await until(`[...document.querySelectorAll('[data-column="${list.id}"] .processes-output > div')].some((l) => l.textContent.includes('40 passing'))`, "the tests' output")
  await run(`document.querySelector('.dock textarea').focus()`)
  const panesNow = () => run(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((t) => t.id === '${id}').panes.map((p) => p.id))`)
  const before = await panesNow()
  await both('before')

  // As the agent's pane_act: from its thread (relay.as, as its shell's calls go), so it's the agent's.
  const act = (pane, act, args) => run(`window.superego.call('local', 'relay.as', { caller: { from: '${id}' }, method: 'action.run', params: { id: 'pane.act', params: { thread: '${id}', pane: '${pane}', act: '${act}', args: ${JSON.stringify(args)} } } })`)
  console.log(`pane-kit: the folder read:\n${(await act(folder.id, 'read', {})).text}`)
  console.log(`pane-kit: ${(await act(folder.id, 'reveal', { path: 'src/breeding/litters/size.mjs' })).text}`)
  console.log(`pane-kit: ${(await act(list.id, 'select', { id: dev.id })).text}`)
  console.log(`pane-kit: ${(await act(list.id, 'follow', {})).text}`)
  console.log(`pane-kit: Processes read:\n${(await act(list.id, 'read', {})).text}`)
  await until(`document.querySelector('[data-column="${folder.id}"] .files-tree__row.is-marked')?.dataset.path === 'src/breeding/litters/size.mjs'`, 'the file marked')
  await until(`document.querySelector('[data-column="${folder.id}"] .pane-moved')?.textContent.includes('src/breeding/litters/size.mjs')`, "the folder's note")
  await until(`Boolean(document.querySelector('[data-column="${list.id}"] .processes-row.is-marked.is-selected[data-process="${dev.id}"]'))`, 'the server selected and marked')
  await until(`[...document.querySelectorAll('[data-column="${list.id}"] .processes-output > div')].some((l) => l.textContent.includes('ready in 340ms'))`, "the server's output at its end")
  await until(`document.querySelector('[data-column="${list.id}"] .pane-moved')?.textContent.includes('dev')`, "Processes' note")
  const after = await panesNow()
  if (JSON.stringify(after) !== JSON.stringify(before)) throw new Error(`An act opened or closed a pane: ${JSON.stringify(before)} → ${JSON.stringify(after)}`)
  if (!(await run(`Boolean(document.activeElement?.closest('.dock'))`))) throw new Error('An act took the keyboard from the composer')
  await t.settled()
  await both('after')

  // A path outside the folder pane's: refused, and said in the pane.
  const refused = await act(folder.id, 'reveal', { path: '../elsewhere' }).then(() => undefined, (error) => error.message)
  console.log(`pane-kit: refused: ${refused}`)
  if (!refused) throw new Error('A reveal outside the folder was done')
})
