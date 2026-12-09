// Headless end-to-end: the real app, the real daemon (scripted model), driven through the renderer, for what only the real
// processes show. What a window draws and does on its own is tested without Electron (packages/app/test/window-*.test.ts
// and the extensions' window tests, on superego/testing's `mountUi`).
//
// Phase "first" (smoke/*.mjs, in order) starts on a fresh home; phase "reopen" is a fresh app process that must find it
// all on the same daemon, which outlived the first app; phase "generation" finds a daemon of another protocol generation
// instead, and restarts it. Run by test/smoke.sh.
import { app } from 'electron'
import { openApp } from './harness.mjs'
import { AREAS, resolveAreas } from './smoke/areas.mjs'
import { notice, openNotice } from './smoke/common.mjs'

// A camera and microphone of Chromium's own, so a page asking for them is asked about (permissions.mjs) on a machine
// with none, where it would be refused before anyone is asked. Whether it's allowed is still the app's to ask.
app.commandLine.appendSwitch('use-fake-device-for-media-stream')

const phase = process.env.SUPEREGO_SMOKE_PHASE ?? 'first'
// The areas smoke.sh was asked for, with what they need (smoke/areas.mjs): all of them, unless named.
const asked = process.env.SUPEREGO_SMOKE_AREAS?.split(' ').filter(Boolean) ?? []
const first = resolveAreas(asked).filter((name) => AREAS.find((area) => area.name === name).phase === 'first')
const areas = Object.fromEntries(await Promise.all((phase === 'first' ? first : phase === 'reopen' ? ['reopen'] : []).map(async (name) =>
  [name, (await import(`./smoke/${name}.mjs`)).default])))

await openApp({ name: `smoke(${phase})`, timeout: 240_000, size: [1100, 760], shots: undefined, console: 'all', connected: phase !== 'generation' }, async (t) => {
  if (phase === 'generation') {
    // smoke.sh put a daemon of another protocol generation in place: it refuses the link, which gives up on it, so the
    // app can't ask it anything. It's restarted onto this build all the same, and the threads are there again.
    await openNotice(t, 'restart', 'restart required, refused by another generation')
    await t.until(`document.querySelector('${notice('restart')}')?.textContent.includes('Restart required')`, 'restart required, in full')
    await t.click(`${notice('restart')} button`, 'Restart when idle')
    await t.until(`!document.querySelector('.restart-notice') && Boolean(document.querySelector('.psb.is-ready'))`, 'restarted onto this generation', 40_000)
    if (!(await t.call('thread.list')).length) t.fail('the restart lost the threads')
    return
  }
  await t.until(`Boolean(document.querySelector('.psb.is-ready'))`, 'local machine connected')
  // What one area leaves (threads, folders, the second machine) the next takes up.
  const shared = {}
  for (const [name, area] of Object.entries(areas)) {
    const started = Date.now()
    t.step(name)
    await area(t, shared)
    console.log(`smoke(${phase}): ${name} ok (${((Date.now() - started) / 1000).toFixed(1)}s)`)
  }
})
