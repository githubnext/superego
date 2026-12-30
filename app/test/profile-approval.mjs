// An agent asking the user to allow a project's profile (run by `test/look.sh <dir> profile-approval`): its real
// `superego profile allow` in the thread's shell, the card it waits on, a file opened, on a phone's width, and allowed.
// Light and dark, into $SUPEREGO_SHOWCASE_OUT.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { openApp, threadRow } from './harness.mjs'

const home = process.env.SUPEREGO_HOME
const project = process.env.SUPEREGO_SHOWCASE_PROJECT
const message = (content, stopReason) => JSON.stringify({ at: 0, provider: 'x', model: 'x', message: { role: 'assistant', content, stopReason } })
writeFileSync(join(home, 'approval-turns.jsonl'), [
  message([{ type: 'text', text: 'The profile is ready. It needs your say before it runs.' }, { type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'superego profile allow keeper' } }], 'toolUse'),
  message([{ type: 'text', text: 'Done.' }], 'stop'),
].join('\n') + '\n')
process.env.SUPEREGO_MODEL = `replay:${join(home, 'approval-turns.jsonl')}`
// The command line, from this checkout.
mkdirSync(join(home, 'bin'), { recursive: true })
writeFileSync(join(home, 'bin/superego'), `#!/bin/sh\nexec node '${resolve('bin/superego.ts')}' "$@"\n`)
chmodSync(join(home, 'bin/superego'), 0o755)
process.env.PATH = `${join(home, 'bin')}:${process.env.PATH}`
const profile = join(project, '.superego/profiles/keeper')
mkdirSync(join(profile, 'extensions'), { recursive: true })
writeFileSync(join(profile, 'profile.ts'), `import { defineProfile } from 'superego'\n\nexport default defineProfile({\n  description: 'Looks after the hamsters',\n  prompt: 'You keep the farm. Check the cages before you change them.',\n  extensions: ['./extensions/cages.ts'],\n})\n`)
writeFileSync(join(profile, 'extensions/cages.ts'), `import { defineExtension } from 'superego'\n\nexport default defineExtension({ name: 'cages' })\n`)

await openApp({ name: 'profile-approval', timeout: 180_000, size: [1280, 820] }, async (t) => {
  const { run, until } = t
  const { id } = await t.call('thread.start', { cwd: project, title: 'Keeper profile', noProfile: true })
  await t.call('thread.send', { thread: id, text: 'Make a profile for looking after the hamsters.' })
  await until(`Boolean(${threadRow('Keeper profile')})`, 'the thread listed')
  await run(`${threadRow('Keeper profile')}.click()`)
  const both = async (name) => {
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await run(`document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight })`)
      await t.settled()
      await t.shot(`${name}-${theme}`)
    }
  }
  const card = `document.querySelector('.ask[data-tone="permission"]')`
  await until(`Boolean(${card})`, 'the card')
  await both('asked')
  await run(`${card}.querySelector('summary').click()`)
  await until(`Boolean(${card}.querySelector('details pre'))`, "the file's code")
  await both('file')
  const emulation = t.contents().debugger
  if (!emulation.isAttached()) emulation.attach()
  await emulation.sendCommand('Emulation.setDeviceMetricsOverride', { width: 390, height: 760, deviceScaleFactor: 2, mobile: true })
  await until(`innerWidth === 390 && document.querySelector('.panes__column--thread').getBoundingClientRect().width <= innerWidth`, 'a phone’s width')
  await t.check(`${card}.scrollWidth <= ${card}.clientWidth`, 'the card spills on a phone')
  await both('phone')
  await emulation.sendCommand('Emulation.clearDeviceMetricsOverride')
  await until(`innerWidth === 1280`, 'the window’s width again')
  await run(`[...${card}.querySelectorAll('button')].find((b) => b.textContent === 'Allow').click()`)
  await until(`!${card} && document.querySelector('.transcript')?.textContent.includes('Done.')`, 'allowed, the agent gone on')
  await both('allowed')
})
