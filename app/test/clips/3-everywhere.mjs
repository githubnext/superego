// Clip 3, "Same threads, everywhere, live" (~20s): the desktop window, and a phone in its case over its corner: a second
// window of the app at a phone's width, the same thread open in it. A message sent on the desktop shows on the phone
// as it's sent, and the agent's answer streams into both at once; then one typed on the phone, the desktop showing it
// and the answer the same. Holds on the two.
import { BrowserWindow } from 'electron'
import { clip } from './clip.mjs'
import { pointer } from './pointer.mjs'
import { FROM_DESKTOP, FROM_PHONE } from './3-everywhere.turns.mjs'

await clip({ name: '3-everywhere', replaySpeed: 70 }, async (c) => {
  const { t, keys, scene } = c
  const { until, run } = t
  t.pin()
  const main = t.win()
  // The phone: another window, the same thread shown, at a phone's width (its app's part of the screen, under the status bar).
  t.contents().sendInputEvent({ type: 'keyDown', keyCode: 'N', modifiers: ['meta', 'shift'] })
  t.contents().sendInputEvent({ type: 'keyUp', keyCode: 'N', modifiers: ['meta', 'shift'] })
  await until(() => BrowserWindow.getAllWindows().length === 2, 'the second window')
  const phoneWin = BrowserWindow.getAllWindows().find((w) => w !== main)
  if (t.win() !== main) t.fail('the harness lost the main window to the phone')
  phoneWin.setMinimumSize(300, 300)
  phoneWin.setContentSize(390, 767)
  const phone = t.on(() => phoneWin.webContents, 'phone')
  await phone.until(`innerWidth === 390 && (document.querySelector('.transcript')?.textContent ?? '').includes('Join the waitlist')`, 'the phone on the waitlist thread', 30_000)
  await phone.emulateFocus()
  await phone.run(`document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight }); document.activeElement?.blur()`)
  await phone.settled()
  const composer = `(document.querySelector('.composer [contenteditable]') ?? document.querySelector('.composer textarea'))`
  const box = await run(`(() => { const r = ${composer}.getBoundingClientRect(); return { x: r.x + 120, y: r.y + r.height / 2 } })()`)
  const p = await pointer(t, { x: box.x + 200, y: box.y - 300 })

  const r = await c.record({ phone: { contents: phoneWin.webContents, at: { x: 1920 - 464 - 24, y: 1080 - 884 + 20 } } })
  const beat = (s) => r.at(r.now() + s)
  // 0–2s: the two, at rest.
  await beat(1.5)
  // On the desktop: a message typed and sent; on the phone as it's sent, the answer streaming into both.
  await p.to(box.x, box.y, 0.9)
  await p.down(); await p.up()
  await p.hide()
  await beat(0.3)
  await keys.type(FROM_DESKTOP, 0.045)
  await beat(0.5)
  await keys.press('Enter', [], { show: false })
  await phone.until(`(document.querySelector('.transcript')?.textContent ?? '').includes(${JSON.stringify(FROM_DESKTOP)})`, 'the message on the phone', 3_000)
  await until(`(document.querySelector('.transcript')?.textContent ?? '').includes('good for an hour')`, 'the answer in', 20_000)
  await phone.until(`(document.querySelector('.transcript')?.textContent ?? '').includes('the tests pass')`, 'the answer on the phone', 5_000)
  await beat(2.5)
  // On the phone: typed and sent; on the desktop as it's sent, and the answer in both.
  await phone.run(`${composer}.focus()`)
  for (const letter of FROM_PHONE) { phone.contents().insertText(letter); await new Promise((resolve) => setTimeout(resolve, 70)) }
  await beat(0.6)
  phone.key('Enter', [])
  await until(`(document.querySelector('.transcript')?.textContent ?? '').includes(${JSON.stringify(FROM_PHONE)})`, 'the phone’s message on the desktop', 3_000)
  await phone.until(`(document.querySelector('.transcript')?.textContent ?? '').includes('Committed')`, 'the commit, on the phone', 20_000)
  await beat(2.5)
  await r.stop(r.now() + 2)
})
