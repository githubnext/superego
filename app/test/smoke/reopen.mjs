// A fresh app process on the daemon that outlived the first: threads, window state and the second machine.
import { BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import { home, notice, openNotice, openRow, row } from './common.mjs'

export default async function reopen(t) {
  await t.until(`Boolean(${row('hello from smoke')})`, 'thread after reopen')
  // Done in the first run (a model worked): setup, for good, no more.
  if (!await t.run(`window.superego.call('local', 'settings.watch', {}).then((r) => r.value.values['onboarding.seen'] === true)`) || await t.run(`Boolean(document.querySelector('.setup'))`)) t.fail('setup not done for good')
  // The one window left open reopened, and the state of the one closed is gone.
  if (BrowserWindow.getAllWindows().length !== 1) t.fail('not the one window left open, reopened')
  await t.until(`(() => { const id = new URLSearchParams(location.search).get('window'); return Object.keys(localStorage).filter((k) => k.startsWith('superego.window.')).every((k) => k.startsWith('superego.window.' + id + '.')) })()`, "the closed window's state dropped")
  // Right after start, the listed thread of the marked profile is marked, though none of its threads was shown.
  await t.until(`${row('marked thread')}?.querySelector('.smoke-mark')?.textContent === 'marked: marked thread'`, "a listed thread's profile UI after reopen, without opening it")
  await t.check(`document.querySelector('.thread__profile')?.textContent !== 'marked'`, 'a thread of the marked profile was shown')
  await t.until(`window.superego.machines().then((list) => list.filter((m) => m.state === 'connected').length === 2)`, 'second machine reconnected after reopen', 30_000)
  await openRow(t, 'hello from smoke')
  await t.until(`document.querySelector('.transcript')?.textContent.includes('echo: typed message')`, 'transcript after reopen')

  // The second machine's provider rejects its key (the scripted model does, for a key starting "reject"): the threads it
  // stops wait quietly, one notice names the machine and counts them, one notification says it (not one per thread),
  // Sign in again opens that machine's Providers, and a new key takes them on by themselves.
  const second = await t.run(`window.superego.machines().then((list) => list.find((m) => m.label === 'Second').id)`)
  const secondAuth = `${home}/second/auth.json`
  writeFileSync(secondAuth, JSON.stringify({ faux: { type: 'api_key', key: 'reject-me' } }))
  globalThis.superegoNotifications = []
  await t.run(`window.dispatchEvent(new Event('blur'))`)
  for (const prompt of ['keyed one', 'keyed two']) await t.call('thread.start', { title: prompt, prompt }, second)
  await t.until(`document.querySelectorAll('${notice('auth')}').length === 1 && document.querySelector('${notice('auth')} .service-notice__label')?.textContent === 'faux rejected the API key on Second.'`, 'one notice for the rejected key, naming the machine')
  await t.until(`[...document.querySelectorAll('.superego-list-item')].filter((li) => /keyed (one|two)/.test(li.textContent) && li.querySelector('.superego-status--signin')).length === 2`, 'the threads waiting quietly')
  // Both rejections are in (the window shows both waiting): a notification for the second would be in by now.
  await t.until(() => globalThis.superegoNotifications.some((n) => n.machine === second), 'a notification for the rejected key')
  await t.settled()
  const keyNotices = globalThis.superegoNotifications.filter((n) => n.machine === second)
  if (keyNotices.length !== 1 || keyNotices[0].title !== 'faux rejected the API key') t.fail(`not one notification for the rejected key: ${JSON.stringify(globalThis.superegoNotifications)}`)
  await t.run(`window.dispatchEvent(new Event('focus'))`)
  // Shown, a waiting thread says why in place of its failure, and offers to sign in again.
  await openRow(t, 'keyed one')
  await t.until(`document.querySelector('.transcript__waiting')?.textContent.startsWith('faux rejected the API key. It goes on once you sign in again.') && !document.querySelector('.transcript__error')`, 'the thread waiting, not failed')
  await openNotice(t, 'auth', 'the rejected key')
  await t.until(`document.querySelector('${notice('auth')}')?.textContent.startsWith('faux rejected the API key on Second.2 threads are waiting.')`, 'the rejected key, in full')
  await t.click(`${notice('auth')} button`, 'Sign in again')
  await t.until(`document.querySelector('.settings__machine select')?.selectedOptions[0]?.textContent === 'Second' && document.querySelector('.settings__nav [data-active]')?.textContent === 'Models & Providers' && document.querySelector('.settings')?.textContent.includes('Providers')`, "sign in again: that machine's Providers")
  t.key('Escape', [])
  await t.until(`!document.querySelector('.settings')`, 'Settings left')
  writeFileSync(secondAuth, JSON.stringify({}))
  // The one shown is seen as it answers; the other is done.
  await t.until(`!document.querySelector('.auth-notice') && !document.querySelector('.transcript__waiting') && document.querySelector('.transcript')?.textContent.includes('echo: keyed one')
    && Boolean(${row('keyed two')}?.querySelector('.superego-status--done'))`, 'a new key: the threads went on and answered', 20_000)

  // App settings persisted in the app's own file.
  await t.until(`document.documentElement.style.getPropertyValue('--superego-mono').includes('Menlo')`, 'font after reopen')
}
