// The folder field's folders (run by `test/look.sh <dir> folders`): ⌘N's Folder with a path typed, the folders in its
// folder on this machine listed under it, a name narrowing them; then on a second machine (reached `via` a command),
// Browse… listing the folders of the one typed there, in the list. Light and dark. Into $SUPEREGO_SHOWCASE_OUT.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { openApp } from './harness.mjs'

await openApp({ name: 'folders', timeout: 300_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1100, 720)
  const dev = join(process.env.SUPEREGO_HOME, 'dev')
  for (const name of ['hamster-farm', 'ledger', 'site', 'sprites', 'superego/app', 'superego/docs', 'superego/extensions', 'superego/packages', 'superego/scripts', 'superego/.git']) {
    mkdirSync(join(dev, name), { recursive: true })
  }
  const via = `SUPEREGO_HOME='${process.env.SUPEREGO_HOME}/second' SUPEREGO_MODEL=faux node '${new URL('../bin/superego.ts', import.meta.url).pathname}' connect --start`
  await t.call('machine.add', { label: 'Second', via }, 'app')
  await until(`window.superego.machines().then((list) => list.filter((m) => m.state === 'connected').length === 2)`, 'both machines connected', 120_000)
  await t.call('thread.start', { cwd: join(dev, 'hamster-farm'), title: 'Feed the hamsters' })
  const field = '.new-thread [aria-label="Folder"]'
  const names = `[...document.querySelectorAll('.folder-field__name')].map((n) => n.textContent).join()`

  // This machine: the folders in ~/dev that `s` matches, the first lit; the recent one under them.
  t.key('n')
  await until(`Boolean(document.querySelector(${JSON.stringify(field)}))`, 'the new thread dialog')
  await t.type(field, `${dev}/s`)
  await until(`${names}.startsWith('site/,sprites/,superego/')`, 'the folders in dev')
  await t.both('folder-suggestions', `document.querySelector(${JSON.stringify(field)}).focus()`)

  // Second: Browse… from the folder typed, in the list.
  await run(`(() => {
    const select = document.querySelector('.new-thread [aria-label="Machine"]')
    select.value = [...select.options].find((o) => o.textContent === 'Second').value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await t.type(field, join(dev, 'superego'))
  await t.click('.new-thread button', 'Browse…')
  await until(`${names} === 'app/,docs/,extensions/,packages/,scripts/'`, "superego's folders, on Second")
  await t.both('folder-browse-remote', `document.querySelector(${JSON.stringify(field)}).focus()`)
  console.log(`folders: done in ${process.env.SUPEREGO_SHOWCASE_OUT}`)
})
