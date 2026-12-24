// Headless end-to-end: the real app, the real daemon (scripted model), driven through the renderer, for what only the real
// processes show. What a window draws and does on its own is tested without Electron (packages/app/test/window-*.test.ts
// and the extensions' window tests, on superego/testing's `mountUi`).
//
// Phase "first" (smoke/*.mjs, in order) starts on a fresh home; phase "reopen" is a fresh app process that must find it
// all on the same daemon, which outlived the first app; phase "generation" finds a daemon of another protocol generation
// instead, and restarts it; phase "owner" finds another install's daemon, and switches it over to this app. Run by
// test/smoke.sh. Screenshots of the phases that take them go to SUPEREGO_SMOKE_SHOTS, when set.
import { app } from 'electron'
import { openApp } from './harness.mjs'
import { AREAS, resolveAreas } from './smoke/areas.mjs'
import { notice, openNotice } from './smoke/common.mjs'

// A camera and microphone of Chromium's own, so a page asking for them is asked about (permissions.mjs) on a machine
// with none, where it would be refused before anyone is asked. Whether it's allowed is still the app's to ask.
app.commandLine.appendSwitch('use-fake-device-for-media-stream')
// A name this computer isn't loopback under to a page: plain http there is no secure context, as from another computer.
app.commandLine.appendSwitch('host-resolver-rules', 'MAP plain.test 127.0.0.1')

const phase = process.env.SUPEREGO_SMOKE_PHASE ?? 'first'
// The areas smoke.sh was asked for, with what they need (smoke/areas.mjs): all of them, unless named.
const asked = process.env.SUPEREGO_SMOKE_AREAS?.split(' ').filter(Boolean) ?? []
const first = resolveAreas(asked).filter((name) => AREAS.find((area) => area.name === name).phase === 'first')
const areas = Object.fromEntries(await Promise.all((phase === 'first' ? first : phase === 'reopen' ? ['reopen'] : []).map(async (name) =>
  [name, (await import(`./smoke/${name}.mjs`)).default])))

await openApp({ name: `smoke(${phase})`, timeout: 240_000, size: [1100, 760], shots: process.env.SUPEREGO_SMOKE_SHOTS, console: 'all', connected: phase !== 'generation' }, async (t) => {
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
  if (phase === 'owner') {
    // smoke.sh put another app's daemon in place: this build, run from Other.app. It isn't this app's to restart; the
    // app says whose it is, and takes it over when asked, with the threads there still.
    await t.until(`document.querySelector('${notice('owner')}')?.textContent.includes('daemon runs from') && document.querySelector('${notice('owner')}').textContent.includes('Other.app')`, "another app's daemon, said")
    if (await t.run(`Boolean(document.querySelector('.restart-notice'))`)) t.fail("another app's daemon was offered a restart")
    await t.shot('owner-notice', `document.querySelector('.psb-foot')`)
    await t.shot('owner-window')
    // An agent at work there (smoke.sh's replay: a long command): headless, nobody is asked, so it isn't switched.
    await t.call('settings.set', { key: 'agent.model', value: 'replay/replay' })
    const holding = (await t.call('thread.start', {})).id
    await t.call('thread.send', { thread: holding, text: 'hold on' })
    await t.until(`window.superego.call('local', 'thread.list', {}).then((list) => list.find((x) => x.id === ${JSON.stringify(holding)})?.status.state === 'working')`, 'an agent at work in the other daemon')
    await t.click(`${notice('owner')} button`, 'Use this app')
    await t.until(`document.querySelector('${notice('owner')}')?.textContent.includes("Couldn't switch to this app") && document.querySelector('${notice('owner')}').textContent.includes('An agent is working')`, 'refused while an agent works, said')
    await t.until(`window.superego.machines().then((list) => list.find((m) => m.id === 'local')?.state === 'connected')`, 'still linked to the other daemon')
    await t.shot('owner-failed', `document.querySelector('.psb-foot')`)
    await t.call('thread.stop', { thread: holding })
    await t.until(`window.superego.call('local', 'thread.list', {}).then((list) => list.find((x) => x.id === ${JSON.stringify(holding)})?.status.state !== 'working')`, 'the agent stopped')
    await t.click(`${notice('owner')} button`, 'Try again')
    await t.until(`!document.querySelector('${notice('owner')}') && window.superego.machines().then((list) => list.find((m) => m.id === 'local')?.state === 'connected')`, "switched to this app's daemon", 40_000)
    if (!(await t.call('thread.list')).length) t.fail('switching lost the threads')
    await t.shot('owner-switched', `document.querySelector('.psb-foot')`)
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
