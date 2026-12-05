// New project's join offer (run by `test/look.sh <dir> join`): a folder whose repository is a project already, offered
// to it (Add to …) or made a separate project; then one whose repository is two projects, picked between. Light and
// dark. Shots into $SUPEREGO_SHOWCASE_OUT: `join`, `join-several`.
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { openApp } from './harness.mjs'

const home = process.env.SUPEREGO_HOME
/** A checkout of Hamster Farm's repository, by its remote. */
const checkout = (name) => {
  const path = join(home, 'dev', name)
  mkdirSync(path, { recursive: true })
  execFileSync('git', ['init', '-q', path])
  execFileSync('git', ['-C', path, 'remote', 'add', 'origin', 'git@github.com:brnbw/hamster-farm.git'])
  return path
}

await openApp({ name: 'join', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1100, 720)
  const create = (params) => t.call('action.run', { id: 'project.create', params })
  const farm = await create({ path: checkout('hamster-farm'), name: 'Hamster Farm', icon: '🐹' })
  const offer = async (path, shot) => {
    // New project, from ⌘K, on the folder.
    t.key('k')
    await until(`document.activeElement === document.querySelector('.superego-dialog input')`, 'the palette')
    await t.type('.superego-dialog input', 'New project', { enter: true })
    await until(`Boolean(document.querySelector('.new-project .new-project__row input'))`, 'New project')
    await t.type('.new-project .new-project__row input', path)
    await until(`Boolean(document.querySelector('.new-project__known'))`, 'the offer')
    await run(`document.activeElement?.blur()`)
    await t.both(shot)
    t.key('Escape', [])
    await until(`!document.querySelector('.new-project')`, 'New project shut')
  }

  // One project of the repository: Add to Hamster Farm, or a separate project.
  await offer(checkout('hamster-farm-review'), 'join')
  // Two: picked between.
  await create({ path: checkout('hamster-farm-labs'), name: 'Hamster Farm labs', icon: '🧪', apart: [farm.id] })
  await offer(checkout('hamster-farm-third'), 'join-several')
  console.log(`join: done in ${process.env.SUPEREGO_SHOWCASE_OUT}`)
})
