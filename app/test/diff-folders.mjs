// Changes and a pull request's Files by folder (run by `test/look.sh <dir> diff-folders`): Folders over the diffs in a
// pane as wide as one opens at 1440 (524px), to pick a file from, and beside them in a wide one, light and dark, into
// $SUPEREGO_SHOWCASE_OUT. On the way it checks what only a page laid out can: the diffs as wide as before under the
// picker, the file gone to at the top (or marked, the last ones, which can't come there), the mark following the diffs
// and in view, the keyboard given back (or left where a real click outside put it: the prompt, the title, the diffs), the
// folders closed kept, the pane resized under it. Then 10,000 files: the frames of scrolling the diffs
// with Folders closed and open, of scrolling the tree, and what opening it and going to a file take (folders-numbers.json).
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { openApp, threadRow } from './harness.mjs'

const PATHS = [
  'packages/app/src/renderer/diffs/list.tsx', 'packages/app/src/renderer/diffs/view.tsx', 'packages/app/src/renderer/diffs/files.ts', 'packages/app/src/renderer/panes.tsx',
  'packages/app/src/shared/app-settings.ts', 'packages/protocol/src/diff.ts', 'packages/protocol/src/pages.ts', 'extensions/git/src/daemon.ts', 'extensions/git/src/shared.ts', 'extensions/git/src/ui.tsx',
  'extensions/github/src/files.tsx', 'docs/panes.md', 'README.md', 'package.json', 'packages/app/test/diff.test.ts', 'extensions/git/test/window.test.ts', 'pnpm-lock.yaml',
]
const NEW = ['packages/app/src/renderer/diffs/folders.ts', 'packages/app/src/renderer/diffs/folder-view.tsx']

await openApp({ name: 'diff-folders', timeout: 420_000 }, async (t) => {
  const { run, until } = t
  const repo = join(process.env.SUPEREGO_HOME, 'folders')
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=x', '-c', 'user.email=x@x', ...args])
  const write = (path, round) => {
    mkdirSync(join(repo, dirname(path)), { recursive: true })
    writeFileSync(join(repo, path), Array.from({ length: 60 }, (_, i) => `export const line${i} = ${round && i % 9 === PATHS.indexOf(path) % 9 ? `'${path}'` : i}`).join('\n') + '\n')
  }
  mkdirSync(repo)
  git('init', '-q', '-b', 'main')
  for (const path of PATHS) write(path, 0)
  git('add', '-A'); git('commit', '-qm', 'start')
  for (const path of PATHS) write(path, 1)
  for (const path of NEW) write(path, 0)

  await t.emulateFocus()
  await t.call('app.settings.set', { key: 'app.panes.layout', value: 'scroll' }, 'app')
  const show = async (cwd, title, kind, params) => {
    const { id } = await t.call('thread.start', { cwd, title })
    await until(`(${threadRow(title)}?.click(), document.querySelector('.thread__title')?.title === ${JSON.stringify(title)})`, `${title} shown`)
    await t.call('pane.open', { thread: id, kind, ...(params ? { params } : {}) })
  }
  const column = `document.querySelector('.diffs-shell').closest('[data-column]')`
  const toggle = `${column}.querySelector('.diffs-folders-toggle')`
  const marked = `document.querySelector('.diffs-folders__row[aria-selected="true"]')`
  const inFolders = (name) => `[...document.querySelectorAll('.diffs-folders__row')].find((r) => r.querySelector('.diffs-folders__name').textContent === ${JSON.stringify(name)})`
  /** A file in the tree clicked, scrolled to there first: only the rows on screen are in the page. */
  const pick = (name) => run(`(async () => {
    const list = document.querySelector('.diffs-folders__list')
    for (list.scrollTop = 0; ; list.scrollTop += 200) {
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
      const row = ${inFolders('NAME')}
      if (row) return row.click()
      if (list.scrollTop + list.clientHeight >= list.scrollHeight - 1) throw new Error('no NAME in the tree')
    }
  })()`.replaceAll('NAME', name))
  const atTop = `(() => { const box = document.querySelector('.diffs').getBoundingClientRect(); return [...document.querySelectorAll('.diffs-file')].filter((r) => r.getBoundingClientRect().bottom > box.top + 1).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0]?.querySelector('.diffs-file__path').title })()`
  const visible = (el) => `(() => { const r = ${el}?.getBoundingClientRect(), b = document.querySelector('.diffs-folders__list').getBoundingClientRect(); return Boolean(r) && r.top >= b.top - 1 && r.bottom <= b.bottom + 1 })()`
  const drawn = `[...document.querySelectorAll('diffs-container')].some((d) => d.shadowRoot?.querySelector('[data-line] span[style]'))`
  const both = async (name) => { for (const theme of ['light', 'dark']) { await t.theme(theme); await until(drawn, 'highlighted'); await t.shot(`folders-${name}-${theme}`, column) } }
  const width = () => run(`document.querySelector('.diffs').offsetWidth`)
  const wheel = async (selector, deltaY) => {
    const at = await run(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
    t.wheel(at.x, at.y, { deltaY })
  }

  // Changes, as wide as a pane opens at 1440.
  await t.resize(1440, 860)
  await show(repo, 'Files by folder', 'diff')
  await until(`document.querySelectorAll('.diffs-file').length > 0 && ${drawn}`, 'the diffs', 30_000)
  await t.check(`!document.querySelector('.diffs-folders') && ${toggle}.getAttribute('aria-pressed') === 'false'`, 'folders: closed until asked for')
  await both('changes-narrow-closed')
  const before = await width()
  await run(`void (window.__view = document.querySelector('.diffs'))`)
  await t.mouse('.diffs-folders-toggle')
  await until(`Boolean(document.querySelector('.diffs-folders.is-picker')) && document.activeElement.classList.contains('diffs-folders__list')`, 'the picker, with the keyboard')
  if (await width() !== before) t.fail(`folders: the picker took room from the diffs (${before} → ${await width()})`)
  await until(`Boolean(${inFolders('list.tsx')}?.querySelector('.diffs-file__stat'))`, 'its counts')
  await both('changes-narrow-picker')
  t.key('Escape', [])
  await until(`!document.querySelector('.diffs-folders') && document.activeElement === ${toggle}`, 'Escape: closed, the keyboard back on Folders')
  // Picked with the keyboard: six rows from the top.
  t.key('Space', [])
  await until(`Boolean(document.querySelector('.diffs-folders'))`, 'the picker, from the keyboard')
  t.key('Home', [])
  for (let i = 0; i < 6; i++) t.key('Down', [])
  const picked = await until(`document.querySelector('.diffs-folders__row.is-here [title*="extensions/git/src/shared.ts"]')?.title`, 'shared.ts under the arrows')
  t.key('Enter', [])
  await until(`!document.querySelector('.diffs-folders') && ${atTop} === ${JSON.stringify(picked)} && document.activeElement === document.querySelector('.diffs')`, 'the file picked at the top, the picker closed, the diffs with the keyboard')
  // The last file, folded: shown, and marked though it can't come to the top.
  await t.click('.diffs-folders-toggle')
  await until(`Boolean(document.querySelector('.diffs-folders'))`, 'the picker again')
  await pick('pnpm-lock.yaml')
  await until(`[...document.querySelectorAll('.diffs-file')].find((r) => r.textContent.includes('pnpm-lock.yaml'))?.hasAttribute('data-open')`, 'the lockfile shown')
  await t.click('.diffs-folders-toggle')
  await until(`${marked}?.textContent.includes('pnpm-lock.yaml') && ${visible(marked)}`, 'the lockfile marked, in view')
  // Clicked outside, it closes: on Folders; over the diffs, nothing under it folded and the keyboard theirs; in the prompt
  // and on the title, the keyboard where the click puts it. A folder closed stays so.
  const open = `document.querySelectorAll('.diffs-file[data-open]').length`
  await run(`${inFolders('protocol/src')}.click()`)
  await until(`!${inFolders('pages.ts')}`, 'protocol/src closed')
  await t.mouse('.diffs-folders-toggle')
  await until(`!document.querySelector('.diffs-folders') && document.activeElement === ${toggle}`, 'closed by Folders')
  const pickAgain = async () => {
    await t.mouse('.diffs-folders-toggle')
    await until(`document.activeElement?.classList.contains('diffs-folders__list') && Boolean(${inFolders('protocol/src')}) && !${inFolders('pages.ts')}`, 'the picker, protocol/src closed still')
  }
  await pickAgain()
  const wasOpen = await run(open)
  const below = await run(`(() => { const r = document.querySelector('.diffs').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.bottom - 30) } })()`)
  await t.mouseAt(below)
  await until(`!document.querySelector('.diffs-folders') && document.activeElement === document.querySelector('.diffs')`, 'closed by a click over the diffs, the keyboard theirs')
  if (await run(open) !== wasOpen) t.fail('folders: the click that closed the picker folded a file under it')
  await pickAgain()
  await both('changes-narrow-picker-folded')
  await t.mouse('.app__main .composer textarea')
  await until(`!document.querySelector('.diffs-folders') && document.activeElement === document.querySelector('.app__main .composer textarea')`, 'closed by a click in the prompt, the keyboard there')
  await pickAgain()
  await t.mouse('.thread__title')
  await until(`!document.querySelector('.diffs-folders') && document.activeElement !== document.querySelector('.diffs')`, "closed by a click on the thread's title")
  t.key('Escape', [])
  await pickAgain()
  await run(`${inFolders('protocol/src')}.click()`)
  await until(`Boolean(${inFolders('pages.ts')})`, 'protocol/src opened again')
  t.key('Escape', [])
  await until(`!document.querySelector('.diffs-folders')`, 'closed')
  // Put away in the ··· of a header too narrow for it: opened from there, with the keyboard once the menu's gone.
  await run(`${column}.style.cssText += '; width: 200px !important; min-width: 0 !important; flex: none !important'`)
  await until(`${toggle}.hasAttribute('data-out')`, 'Folders in the ···')
  await run(`${column}.querySelector('.panes__more button').click()`)
  await until(`Boolean(document.querySelector('.overflow-menu'))`, 'the ··· open')
  await t.click('.overflow-menu .superego-menu__item', 'Folders')
  await until(`!document.querySelector('.overflow-menu') && document.activeElement.classList.contains('diffs-folders__list')`, 'the picker from the ···, with the keyboard')
  await t.settled()
  await t.check(`document.activeElement.classList.contains('diffs-folders__list')`, 'folders: the ··· took the keyboard back')
  t.key('Escape', [])
  await until(`!document.querySelector('.diffs-folders')`, 'closed')
  await run(`for (const rule of ['width', 'min-width', 'flex']) ${column}.style.removeProperty(rule)`)
  await t.check(`document.querySelector('.diffs') === window.__view`, 'folders: the diffs drawn again')

  // Wide: closed still, then beside the diffs, following them.
  await t.resize(1920, 900)
  await until(`document.querySelector('.diffs-shell').offsetWidth >= 720`, 'a wide pane')
  await t.check(`!document.querySelector('.diffs-folders')`, 'folders: the picker opened them in a wide pane')
  await until(async () => { await wheel('.diffs', -3000); return run(`document.querySelector('.diffs').scrollTop === 0`) }, 'back at the top')
  await both('changes-wide-closed')
  await t.mouse('.diffs-folders-toggle')
  await until(`Boolean(document.querySelector('.diffs-folders:not(.is-picker)'))`, 'beside the diffs')
  await until(`${marked}?.textContent.includes('daemon.ts')`, 'the first file marked')
  await both('changes-wide-folders')
  await until(async () => { await wheel('.diffs', 900); return run(`${atTop} === 'packages/protocol/src/pages.ts'`) }, 'the diffs scrolled on')
  await until(`(() => { const top = ${atTop}; return ${marked}?.querySelector('.diffs-folders__name').title === top && ${visible(marked)} })()`, 'the mark following the diffs')
  await pick('README.md')
  await until(`${marked}?.textContent.includes('README.md')`, 'the file gone to marked')
  await t.settled()
  await t.check(`${marked}.textContent.includes('README.md')`, 'folders: another file marked once it settled')
  await wheel('.diffs', -900)
  await until(`${marked}?.querySelector('.diffs-folders__name').title === ${atTop} && !${marked}.textContent.includes('README.md')`, 'the mark on the file at the top again as the user scrolls')
  await t.check(`document.querySelector('.diffs') === window.__view`, 'folders: the diffs drawn again beside it')
  // Narrow again with the keyboard in it: gone, the diffs given it.
  await run(`document.querySelector('.diffs-folders__list').focus()`)
  await t.resize(1440, 860)
  await until(`!document.querySelector('.diffs-folders') && document.activeElement === document.querySelector('.diffs')`, 'gone as the pane narrows, the diffs with the keyboard')
  await t.resize(1920, 900)
  await until(`Boolean(document.querySelector('.diffs-folders:not(.is-picker)'))`, 'back as it widens')

  // A pull request's Files: kept open in a wide pane, a picker in a narrow one.
  const URL = (n) => `https://github.com/acme/hamster-farm/pull/${n}`
  const pull = async (n, title) => {
    await show(process.env.SUPEREGO_SHOWCASE_PROJECT, title, 'pull-request', { url: URL(n) })
    await until(`[...document.querySelectorAll('.github-pane__tabs button')].some((b) => b.textContent === 'Files' && (b.click(), true))`, 'its Files', 60_000)
  }
  await pull(418, 'Seed shop')
  await until(`document.querySelectorAll('.github-files .diffs-file').length > 2 && Boolean(document.querySelector('.github-files .diffs-folders:not(.is-picker)')) && ${drawn}`, 'its files, by folder as Changes left them', 30_000)
  await both('pr-wide-folders')
  await t.click('.diffs-folders-toggle')
  await until(`!document.querySelector('.diffs-folders')`, 'closed')
  await both('pr-wide-closed')
  await t.resize(1440, 860)
  await until(`document.querySelector('.diffs-shell').offsetWidth < 720`, 'a narrow pane')
  await both('pr-narrow-closed')
  await t.mouse('.diffs-folders-toggle')
  await until(`Boolean(document.querySelector('.diffs-folders.is-picker'))`, 'the picker')
  await both('pr-narrow-picker')
  t.key('Escape', [])

  // 10,000 files (and one of 20,000 lines), all in one folder.
  await t.resize(1920, 900)
  await t.theme('light')
  await show(join(process.env.SUPEREGO_HOME, 'huge'), 'Every icon, regenerated', 'diff')
  await until(`document.querySelectorAll('.git-changes .diffs-file').length > 5 && ${drawn}`, '10,001 files listed', 180_000)
  const frames = (selector, by) => run(`new Promise((done) => {
    const box = document.querySelector('${selector}'), took = []
    let last
    const step = (now) => {
      if (last !== undefined) took.push(now - last)
      last = now
      box.scrollTop += ${by}
      if (took.length < 240) return requestAnimationFrame(step)
      took.sort((a, b) => a - b)
      done({ median: +took[120].toFixed(1), p95: +took[228].toFixed(1), worst: +took[239].toFixed(1) })
    }
    requestAnimationFrame(step)
  })`)
  const took = (act, done) => run(`new Promise((said) => { const at = performance.now(); ${act}; const look = () => ${done} ? said(+(performance.now() - at).toFixed(1)) : requestAnimationFrame(look); requestAnimationFrame(look) })`)
  const numbers = {}
  await frames('.git-changes .diffs', 300)
  await run(`document.querySelector('.git-changes .diffs').scrollTop = 0`)
  numbers.diffsClosed = await frames('.git-changes .diffs', 300)
  await run(`document.querySelector('.git-changes .diffs').scrollTop = 0`)
  numbers.openMs = await took(`${toggle}.click()`, `document.querySelectorAll('.diffs-folders__row').length > 5`)
  numbers.diffsOpen = await frames('.git-changes .diffs', 300)
  await t.check(visible(marked), 'folders: the mark out of view after scrolling the diffs')
  numbers.tree = await frames('.diffs-folders__list', 1000)
  numbers.rows = await run(`document.querySelectorAll('.diffs-folders__row').length`)
  await run(`document.querySelector('.diffs-folders__list').scrollTop = 1e9`)
  await until(`Boolean(${inFolders('icon-09999.ts')})`, 'the last file in the tree')
  numbers.goToMs = await took(`${inFolders('icon-09999.ts')}.click()`, `${marked}?.textContent.includes('icon-09999.ts') && [...document.querySelectorAll('.diffs-file')].some((r) => r.textContent.includes('icon-09999.ts'))`)
  // The files around it come after it, each making room for its diff: it stays in view.
  await until(`[...document.querySelectorAll('.git-changes diffs-container')].filter((d) => d.shadowRoot?.querySelector('[data-line]')).length > 5`, 'the diffs around it')
  await t.settled()
  await t.check(`(() => { const r = [...document.querySelectorAll('.diffs-file')].find((r) => r.textContent.includes('icon-09999.ts'))?.getBoundingClientRect(); return r && r.top < document.querySelector('.git-changes .diffs').getBoundingClientRect().bottom - r.height })()`, 'folders: the file gone to pushed out of view by those around it')
  await t.shot('folders-huge', column)
  writeFileSync(join(process.env.SUPEREGO_SHOWCASE_OUT, 'folders-numbers.json'), JSON.stringify(numbers, null, 2) + '\n')
  console.log('diff-folders: 10,001 files:', JSON.stringify(numbers))
  if (numbers.rows > 60) t.fail(`folders: ${numbers.rows} rows drawn of 10,001`)

  // A pull request of 10,000: its list a page at a time, more of it from the tree's end.
  await pull(430, 'Every sprite frame, generated')
  await until(`document.querySelectorAll('.github-files .diffs-folders__row').length > 5`, 'its first page by folder', 60_000)
  const end = `(document.querySelector('.diffs-folders__list').scrollTop = 1e9, Boolean(${inFolders('List more files')}))`
  await until(end, 'the last row')
  const tall = await run(`document.querySelector('.diffs-folders__list').scrollHeight`)
  await run(`${inFolders('List more files')}.click()`)
  await until(`document.querySelector('.diffs-folders__list').scrollHeight > ${tall}`, 'its next page', 30_000)
  // From the keyboard: Left on it goes nowhere, Enter lists more until there's no more, and the arrows go on from the end.
  await run(`document.querySelector('.diffs-folders__list').focus()`)
  const atEnd = `document.querySelector('.diffs-folders__row.is-here')?.textContent === 'List more files'`
  t.key('End', [])
  await until(atEnd, 'List more files under the arrows')
  t.key('Left', [])
  t.key('Right', [])
  await t.settled()
  await t.check(atEnd, 'folders: Left on List more files went elsewhere')
  await t.shot('folders-more', column)
  const listing = () => run(`document.querySelector('.github-files').hasAttribute('data-more')`)
  for (let pages = 0; await listing(); pages++) {
    if (pages > 60) t.fail('folders: List more files never came to the end')
    const files = await run(`document.querySelector('.diffs-folders__list').scrollHeight`)
    t.key('Enter', [])
    await until(`document.querySelector('.diffs-folders__list').scrollHeight !== ${files} || !document.querySelector('.github-files').hasAttribute('data-more')`, 'the page after', 30_000)
  }
  t.key('Up', [])
  t.key('Down', [])
  await until(`(() => { const list = document.querySelector('.diffs-folders__list'), rows = [...list.querySelectorAll('.diffs-folders__row')]; return rows.at(-1)?.classList.contains('is-here') && rows.at(-1).textContent !== 'List more files' && list.scrollTop + list.clientHeight >= list.scrollHeight - 1 })()`, 'the last file under the arrows once all are listed')
  await t.shot('folders-all-listed', column)
})
