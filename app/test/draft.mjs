// A draft (run by `test/look.sh <dir> draft`): a project's empty lead conversation, its profile, model and thinking as
// chips beside Attach; the profile's menu open, then the model's; light and dark. Shots into $SUPEREGO_SHOWCASE_OUT:
// `draft`, `draft-profiles`, `draft-models`.
import { openApp } from './harness.mjs'

await openApp({ name: 'draft', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1280, 800)
  const ledger = process.env.SUPEREGO_SHOWCASE_PROJECT
  const project = await t.call('action.run', { id: 'project.create', params: { path: ledger, name: 'Ledger', icon: '🧾' } })
  await until(`document.querySelector('.app__sidebar')?.dataset.sidebar === 'projects-sidebar.list'`, 'the Projects sidebar')
  await until(`Boolean(document.querySelector('.psb [data-project="${project.id}"]'))`, 'its row')
  await run(`document.querySelector('.psb [data-project="${project.id}"]').click()`)
  await until(`document.querySelector('.thread-draft__title')?.textContent === 'Lead Ledger'`, 'the lead conversation')
  await until(`Boolean(document.querySelector('.thread-draft [aria-label="Profile"]')) && document.querySelector('.thread-draft [aria-label="Model"]')?.textContent !== 'Loading…'`, 'its chips')
  await run(`document.activeElement?.blur()`)
  await t.both('draft')
  for (const [menu, chip, open] of [['profiles', 'Profile', '.profile-menu'], ['models', 'Model', '.model-picker__popover']]) {
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await t.mouse(`.thread-draft [aria-label="${chip}"]`)
      await until(`Boolean(document.querySelector('${open}'))`, `the ${menu}`)
      await t.shot(`draft-${menu}-${theme}`)
      t.key('Escape', [])
      await until(`!document.querySelector('${open}')`, `the ${menu} shut`)
    }
  }
})
