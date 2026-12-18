// Screenshots of Antigravity Agent (run by `test/look.sh <dir> antigravity-agent`): a thread waiting on a permission
// from `agy acp` (the fake ACP server, `SUPEREGO_AGY`), shown above the composer with Allow and Deny; the title bar's
// model card; a thread waiting for `agy` to be signed in; Settings → Agents & Profiles → Antigravity; and ⌘N's model menu with its group.
// Light and dark, into $SUPEREGO_SHOWCASE_OUT.
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openApp, threadRow } from './harness.mjs'

const agyDir = process.env.FAKE_AGY_DIR

await openApp({ name: 'antigravity-agent', timeout: 180_000, size: [1100, 760] }, async (t) => {
  const { until } = t
  const { id } = await t.call('thread.start', {
    cwd: process.env.SUPEREGO_SHOWCASE_PROJECT, title: 'Check notes with Antigravity',
    profile: 'antigravity', model: 'antigravity-agent/gemini-4-neon', thinking: 'high',
  })
  await t.call('thread.send', { thread: id, text: 'Run' })
  const status = async () => (await t.call('thread.list', {})).find((thread) => thread.id === id)?.status
  for (let tries = 0; (await status())?.kind !== 'permission'; tries++) {
    if (tries > 120 || (await status())?.state === 'error' || (await status())?.state === 'done') {
      t.fail(`the thread didn't ask: ${JSON.stringify(await status())}`)
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  const row = threadRow('Check notes with Antigravity')
  await until(`Boolean(${row})`, 'the thread listed')
  await t.run(`${row}.click()`)
  await until(`Boolean(document.querySelector('.ask[aria-label="Permission"] .ask__question'))`, 'the approval card')
  await t.both('antigravity-agent-permission')

  // Answer (allow), and wait for the turn to finish.
  await t.click('.ask-option__label', 'Allow')
  const done = (thread) => `window.superego.call('local', 'thread.list', {}).then((list) => list.find((t) => t.id === '${thread}')?.status.state === 'done')`
  await until(done(id), 'the turn done', 60_000)

  // Title bar model card.
  await until(`window.superego.call('local', 'thread.list', {}).then((list) => !!list.find((t) => t.id === '${id}')?.context)`, 'the context counted')
  await t.hover('.threads-model')
  await until(`!!document.querySelector('.threads-model-card')`, 'the model card')
  await t.both('antigravity-agent-model-card')
  await t.hover('.composer')

  // Signed out: a thread whose turn hits -32000 waits with the sign-in notice.
  rmSync(join(agyDir, 'signed-in'), { force: true })
  const out = await t.call('thread.start', { cwd: process.env.SUPEREGO_SHOWCASE_PROJECT, title: 'Tidy the changelog', profile: 'antigravity', prompt: 'Say hi' })
  await until(`window.superego.call('local', 'thread.list', {}).then((list) => list.find((t) => t.id === '${out.id}')?.status.kind === 'auth')`, 'the thread waiting for sign-in', 60_000)
  const outRow = threadRow('Tidy the changelog')
  await until(`Boolean(${outRow})`, 'the second thread listed')
  await t.run(`${outRow}.click()`)
  await until(`!!document.querySelector('.antigravity-agent-signin')`, 'the sign-in notice')
  await t.both('antigravity-agent-signin')
  writeFileSync(join(agyDir, 'signed-in'), 'ok\n')
  await t.click('.antigravity-agent-signin button', 'Check again')
  await until(done(out.id), 'the thread going on once signed in', 60_000)

  // Settings → Agents & Profiles → Antigravity: signed in, showing agy version, plan tier, and models.
  await t.click('.psb-settings')
  await until(`[...document.querySelectorAll('.settings__nav button')].some((b) => b.textContent.trim() === 'Agents & Profiles')`, 'Settings')
  await t.run(`[...document.querySelectorAll('.settings__nav button')].find((b) => b.textContent.trim() === 'Agents & Profiles').click()`)
  await until(`document.querySelector('.antigravity-agent-settings')?.textContent.includes('Signed in')`, 'Settings → Agents & Profiles → Antigravity')
  await t.both('antigravity-agent-settings', `document.querySelector('.antigravity-agent-settings').closest('.settings-section').scrollIntoView({ block: 'center' })`)
  t.key('Escape', [])

  // ⌘N's model menu: Antigravity's models in a group of their own.
  await t.leaveSettings()
  t.key('n')
  await until(`!!document.querySelector('.new-thread .model-picker__button:not(:disabled)')`, 'the new thread dialog')
  await t.run(`document.querySelector('.new-thread__advanced:not([data-open]) .new-thread__disclosure')?.click()`)
  await t.run(`(() => { const select = document.querySelector('.new-thread select[aria-label="Profile"]'); select.value = ''; select.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await until(`document.querySelector('.new-thread select[aria-label="Profile"]').value === ''`, 'no profile')
  await t.click('.new-thread .model-picker__button')
  const group = `[...document.querySelectorAll('.model-picker__heading')].find((h) => h.textContent.startsWith('Antigravity'))`
  await until(`!!${group}`, 'the Antigravity group')
  await t.both('antigravity-agent-model-menu', `${group}.scrollIntoView({ block: 'start' })`)
})
