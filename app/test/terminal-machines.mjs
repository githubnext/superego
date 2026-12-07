// Terminals on two machines (run by `test/look.sh <dir> terminal-machines`): this one and a second daemon reached `via` a
// command, a thread on each with a terminal pane. Switching between them, typing and pasting, then two terminals beside
// one thread, then the two threads in two windows: each terminal shows its own shell's output only, and its keys go to
// its shell only. (Switching threads made the next terminal start with the last one's screen under its own.)
import { BrowserWindow, clipboard } from 'electron'
import { openApp, threadRow } from './harness.mjs'

await openApp({ name: 'terminal-machines', timeout: 300_000 }, async (t) => {
  const { win, run, until } = t
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  // Keys pressed on a terminal's screen (an expression: the first one unless given), in a window (the first unless given).
  const typeIn = (text, screen = `document.querySelector('.terminal-pane__screen')`, contents = win().webContents) => contents.executeJavaScript(`(() => {
    const screen = ${screen}
    for (const ch of ${JSON.stringify(text)}) {
      const key = ch === '\\n' ? 'Enter' : ch
      const code = ch === '\\n' ? 'Enter' : /[a-z]/i.test(ch) ? 'Key' + ch.toUpperCase() : ''
      screen.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true }))
    }
  })()`)
  // What the window's terminals show, their rows run together (a line wrapped at the pane's edge is found whole).
  const text = `[...document.querySelectorAll('.terminal-pane__screen')].map((s) => s.text?.() ?? '').join(' | ').replaceAll('\\n', '')`
  const crossed = []
  const none = (what, seen, pattern) => { if (pattern.test(seen)) crossed.push(`${what}: ${seen.slice(-300)}`) }

  await t.resize(1300, 800)
  await t.emulateFocus()
  const via = `SUPEREGO_HOME='${process.env.SUPEREGO_HOME}/second' SUPEREGO_MODEL=faux node '${new URL('../bin/superego.ts', import.meta.url).pathname}' connect --start`
  await t.call('machine.add', { label: 'Second', via }, 'app')
  await until(`window.superego.machines().then((list) => list.filter((m) => m.state === 'connected').length === 2)`, 'both machines connected', 120_000)
  const second = await run(`window.superego.machines().then((list) => list.find((m) => m.label === 'Second').id)`)
  await t.call('action.run', { id: 'project.create', params: { path: project } }, second)
  const local = (await t.call('thread.start', { cwd: project, title: 'Local shell' })).id
  const remote = (await t.call('thread.start', { cwd: project, title: 'Remote shell' }, second)).id
  await t.call('pane.open', { thread: local, kind: 'terminal' })
  await t.call('pane.open', { thread: remote, kind: 'terminal' }, second)
  const show = async (title, shows = '') => {
    await until(`Boolean(${threadRow(title)})`, `${title} listed`, 30_000)
    await run(`${threadRow(title)}.click()`)
    await until(`document.querySelector('.thread__title')?.textContent === ${JSON.stringify(title)}`, `${title} shown`)
    await until(`Boolean(document.querySelector('.terminal-pane__screen canvas')) && ${text}.length > 0 && ${text}.includes(${JSON.stringify(shows)})`, `${title}'s terminal`)
    await t.settled()
  }

  // Back and forth: typed in the local one, pasted in the remote one.
  await show('Local shell')
  await typeIn('echo "LOC-$((1+1))"\n')
  await until(`${text}.includes('LOC-2')`, 'the local shell')
  await show('Remote shell')
  await typeIn('echo "REM-$((2+2))"\n')
  await until(`${text}.includes('REM-4')`, 'the remote shell')
  // Clicked, it's the thread's focused pane: going back to the thread gives it the keyboard.
  await t.mouse('.terminal-pane__screen canvas')
  for (let i = 0; i < 3; i++) {
    await show('Local shell', 'LOC-2')
    await typeIn(`echo "L${i}-$((10+${i}))"\n`)
    await until(`${text}.includes('L${i}-${10 + i}')`, `the local shell, ${i}`)
    none('the remote terminal in the local one', await run(text), /REM|R\d-/)
    await show('Remote shell', 'REM-4')
    // Gone back to, the thread's terminal has the keyboard as it's drawn: its textarea, where a paste lands (the screen
    // itself kept it, gone to before the terminal was drawn in it, and a paste went nowhere).
    await until(`document.activeElement === document.querySelector('.terminal-pane__screen textarea')`, `the remote terminal's keyboard, ${i}`)
    clipboard.writeText(`echo "R${i}-$((20+${i}))"`)
    win().webContents.paste()
    await until(`${text}.includes('echo "R${i}-')`, `the paste at the remote prompt, ${i}`)
    await typeIn('\n')
    await until(`${text}.includes('R${i}-${20 + i}')`, `the remote shell, pasted in, ${i}`)
    none('the local terminal in the remote one', await run(text), /LO|L\d-/)
  }

  // Pasted after a click on it, from the keyboard (as the Edit menu's) and its context menu's place, and on Linux with a
  // middle-click (the primary selection).
  const paste = async (how, line, shows, act) => {
    await run(`document.querySelector('.composer textarea').focus()`)
    await t.mouse('.terminal-pane__screen canvas')
    await until(`document.activeElement === document.querySelector('.terminal-pane__screen textarea')`, `the keyboard after a click, ${how}`)
    await act(line)
    // At the prompt before it's run: a paste comes in its own time, and a Return pressed first would run what was there.
    await until(`${text}.includes(${JSON.stringify(line)})`, `the paste at the prompt, ${how}`)
    await typeIn('\n')
    await until(`${text}.includes(${JSON.stringify(shows)})`, `pasted ${how}`)
  }
  await paste('from the keyboard', 'echo "KEY-$((30+1))"', 'KEY-31', (line) => { clipboard.writeText(line); win().webContents.paste() })
  await paste('from the context menu', 'echo "MENU-$((30+2))"', 'MENU-32', async (line) => {
    clipboard.writeText(line)
    await t.mouse('.terminal-pane__screen canvas', { button: 'right' })
    // The context menu's: the terminal's textarea put under the pointer, with the keyboard, for the menu's Paste.
    await until(`(() => { const box = document.querySelector('.terminal-pane__screen textarea'); return document.activeElement === box && box.style.position === 'fixed' })()`, 'the keyboard on a right-click')
    win().webContents.paste()
  })
  if (process.platform === 'linux') await paste('with a middle-click', 'echo "MID-$((30+3))"', 'MID-33', async (line) => {
    clipboard.writeText(line, 'selection')
    await t.mouse('.terminal-pane__screen canvas', { button: 'middle' })
  })

  // Double-Escape lets go of the keyboard to the pane's column (and keeps it let go of as its header says so), Return
  // takes it back in.
  const keyboard = `document.querySelector('.terminal-pane__screen textarea')`
  await until(`document.activeElement === ${keyboard}`, 'the terminal holding the keyboard')
  t.key('Escape', [])
  t.key('Escape', [])
  await until(`document.activeElement === document.querySelector('.terminal-pane__screen').closest('[data-column]') && document.querySelector('.terminal-pane')?.closest('[data-column]')?.textContent.includes('↩ to type')`, 'the keyboard let go of')
  await t.settled()
  await t.check(`document.activeElement === document.querySelector('.terminal-pane__screen').closest('[data-column]')`, 'the keyboard still let go of, its note drawn')
  t.key('Return', [])
  await until(`document.activeElement === ${keyboard}`, 'the keyboard back in the terminal')
  // The first Escape was the shell's (readline holds it, a Meta prefix): ⌃C, a fresh line.
  t.key('C', ['control'])

  // Two terminals beside the local thread.
  await show('Local shell', 'LOC-2')
  await t.call('pane.open', { thread: local, kind: 'terminal', params: { n: 2 } })
  const other = `[...document.querySelectorAll('.terminal-pane__screen')].find((s) => s.text?.().length > 0 && !s.text().includes('LOC'))`
  await until(`Boolean(${other})`, 'terminal 2 drawn')
  await typeIn('echo "TWO-$((5*5))"\n', other)
  await until(`${text}.includes('TWO-25')`, 'terminal 2')
  for (const seen of await run(`[...document.querySelectorAll('.terminal-pane__screen')].map((s) => s.text().replaceAll('\\n', ''))`)) {
    if (seen.includes('TWO-25')) none('terminal 1 in terminal 2', seen, /LO|L\d-/)
    else none('terminal 2 in terminal 1', seen, /TW/)
  }

  // Two windows: the remote thread in a second one, the local one's terminals in the first, each typed in.
  const first = win()
  await run(`window.superego.call('app', 'app.newWindow', { state: {} })`)
  const next = await until(() => BrowserWindow.getAllWindows().find((w) => w !== first), 'a second window')
  const w1 = t.on(() => first.webContents, 'first window')
  const w2 = t.on(() => next.webContents, 'second window')
  await w2.until(`Boolean(${threadRow('Remote shell')})`, 'the remote thread listed there', 30_000)
  await w2.run(`${threadRow('Remote shell')}.click()`)
  await w2.until(`${text}.includes('R2-22')`, 'the remote terminal replayed there')
  await typeIn('echo "WIN-$((6*6))"\n', undefined, next.webContents)
  await w2.until(`${text}.includes('WIN-36')`, 'typed in the second window')
  await typeIn('echo "FIRST-$((7*7))"\n', undefined, first.webContents)
  await w1.until(`${text}.includes('FIRST-49')`, 'typed in the first window')
  none("the first window's in the second", await w2.run(text), /LO|TW|FIRST|L\d-/)
  none("the second window's in the first", await w1.run(text), /REM|WIN|R\d-/)

  if (crossed.length) t.fail(`one terminal's output in another:\n${crossed.join('\n')}`)
})
