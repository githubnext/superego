// Threads' pull requests (run by `test/look.sh <dir> github`), from a stand-in gh (showcase/github-setup.mjs): a thread
// that opens one (its `gh pr create` attaching it, its link drawn with its state; its checks failing and changes asked
// for later, notices in the thread), and threads with one attached by hand in every state. Shot in light and dark, into
// $SUPEREGO_SHOWCASE_OUT: the thread's notices; the window with the pull-request pane beside the thread; its header's
// @ and the mention it puts in the composer; the title
// bar's chip in each state; its menu; a row pointed at, with its card; the pane alone (its description, then scrolled to
// its conversation); its Files (a diff with a review comment at its line, a folded lockfile and a huge file, then the
// huge one shown; what's text to select, a drag over a diff's lines, the selection dropped as they're scrolled away; its
// lines wrapped by Wrap lines, the comment still at its line and a drag still selecting whole lines);
// thread details; Settings → Extensions & MCP → GitHub. Then a pull request of 10,000 files and 100,000 lines: its Files
// scrolled through and its 20,000-line file shown, the window's long tasks measured (github-files-numbers.json). Then
// what's next for a thread: merged, its notice, chip, menu and pane offering to archive it; a worktree's branch pushed
// with no pull request, Open pull request beside its title.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openApp, threadRow as row } from './harness.mjs'

const URL = (n) => `https://github.com/acme/hamster-farm/pull/${n}`
/** The threads, oldest first, each with the pull request attached to it by hand (the last opens its own). */
const THREADS = [
  ['Pet a hamster on the phone', 409, 'closed'],
  ['Breeding litters', 414, 'draft'],
  ['Hamster sprite sheet', 417, 'merged'],
  ['Shop on a phone', 415, 'approved'],
  ['Sell a hamster', 416, 'changes'],
  ['Offline earnings', 420, 'passing'],
  ['Golden wheel', 421, 'running'],
]
const MAIN = 'Seed shop'
/** Its prompt, by which showcase/github-setup.mjs's turns name it. */
const OPENS = 'Open a PR for this.'

await openApp({ name: 'github', timeout: 300_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1500, 820)
  const project = process.env.SUPEREGO_SHOWCASE_PROJECT
  const ids = {}
  for (const [title, number] of THREADS) {
    ids[title] = await run(`window.superego.call('local', 'thread.start', ${JSON.stringify({ cwd: project, title })}).then((t) => t.id)`)
    await t.call('action.run', { id: 'github.attach', params: { thread: ids[title], url: URL(number) } })
  }
  ids[MAIN] = await run(`window.superego.call('local', 'thread.start', ${JSON.stringify({ cwd: project, title: MAIN, prompt: OPENS })}).then((t) => t.id)`)
  await until(`Boolean(${row(MAIN)})`, 'the threads listed')
  await run(`${row(MAIN)}.click()`)
  await until(`document.querySelector('.thread__title')?.textContent === ${JSON.stringify(MAIN)}`, 'the thread shown')
  // Its `gh pr create` attached #418, and the poller has every pull request's state.
  await until(`document.querySelector('.github-chip')?.textContent.startsWith('#418')`, "the thread's pull request in the title bar", 60_000)
  await until(`[...document.querySelectorAll('.github-link')].some((a) => a.querySelector('.github-glyph.is-merged'))`, 'the merged link drawn with its state', 30_000)

  // Then its checks fail and alice asks for changes: notices in the thread, each with Fix it.
  await until(`Boolean(document.querySelector('.github-chip .github-road .is-pending'))`, 'its checks running', 30_000)
  copyFileSync(join(process.env.SUPEREGO_HOME, 'gh', 'github-later.json'), join(process.env.SUPEREGO_HOME, 'gh', 'github.json'))
  await t.call('action.run', { id: 'github.refresh', params: { pr: URL(418) } })
  await until(`document.querySelectorAll('.notice .github-notice').length === 2`, 'the notices', 30_000)
  const thread = `({ getBoundingClientRect: () => { const c = document.querySelector('.thread .composer, .composer')?.getBoundingClientRect(); const m = [...document.querySelectorAll('.msg')].at(-3).getBoundingClientRect(); return { x: m.left - 24, y: m.top - 16, width: Math.max(m.width, c?.width ?? 0) + 48, height: (c?.bottom ?? m.bottom) - m.top + 32 } } })`
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`github-notices-${theme}`, thread)
  }
  await until(`document.querySelectorAll('.app__sidebar .github-mark').length === ${THREADS.length}`, 'a mark on every row but the closed one', 30_000)

  // The window: the pane beside the thread.
  await t.call('pane.open', { thread: ids[MAIN], kind: 'pull-request', params: { url: URL(418) } })
  await until(`document.querySelector('.github-pane')?.textContent.includes('Checks')`, 'the pane', 30_000)
  await t.both('github-window')

  // The pane alone.
  const pane = `document.querySelector('.github-pane').closest('[data-column]')`
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`github-pane-${theme}`, pane)
  }
  // Its header's @ (Add to message): pointed at, then pressed, the pull request's mention in the thread's composer where
  // its caret was, the composer given the keyboard.
  const head = `document.querySelector('.github-pane').closest('[data-column]').querySelector('.panes__tab')`
  await t.check(`${head}.querySelector('.panes__mention')?.getAttribute('aria-label') === 'Add acme/hamster-farm#418 to message'`, "github: the pane's @ in its header")
  await t.hover('.panes__mention')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`github-pane-header-${theme}`, head)
  }
  await t.type('.thread .composer textarea, .composer textarea', 'Look at  please')
  await run(`document.querySelector('.composer textarea').setSelectionRange(8, 8)`)
  await run(`document.querySelector('.panes__mention').click()`)
  await until(`document.querySelector('.composer textarea').value === 'Look at @pr:acme/hamster-farm#418 please'`, 'the mention in the composer')
  await t.check(`document.activeElement === document.querySelector('.composer textarea')`, 'github: the composer has the keyboard')
  const composer = `({ getBoundingClientRect: () => { const c = document.querySelector('.composer').getBoundingClientRect(); const p = document.querySelector('.github-pane').closest('[data-column]').querySelector('.panes__tab').getBoundingClientRect(); return { x: c.left - 16, y: Math.min(c.top, p.top) - 8, width: p.right - c.left + 24, height: c.bottom - Math.min(c.top, p.top) + 24 } } })`
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`github-pane-mention-${theme}`, composer)
  }
  await t.type('.composer textarea', '')

  // Its description and conversation, further down: the description unfolded, the pane scrolled to the conversation.
  await until(`Boolean(document.querySelector('.github-talk'))`, 'the conversation', 30_000)
  await run(`document.querySelector('.github-folded__more')?.click()`)
  await run(`document.querySelector('.github-talk').scrollIntoView({ block: 'start' })`)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`github-pane-conversation-${theme}`, pane)
  }
  // What it says is text to select, its controls aren't.
  await t.selectable([
    ['its title', `document.querySelector('.github-pane__title')`, 'text'],
    ['its description', `document.querySelector('.github-pane__description .md')`, 'text'],
    ['a failing check', `document.querySelector('.github-todo__what')`, 'text'],
    ['a review comment', `document.querySelector('.github-todo__comment .md')`, 'text'],
    ['a remark', `document.querySelector('.github-talk__body .md')`, 'text'],
    ['Show more', `document.querySelector('.github-folded__more')`, 'none'],
    ['the passed checks\' fold', `document.querySelector('.github-fold summary')`, 'none'],
    ['its tabs', `document.querySelector('.github-pane__tabs button')`, 'none'],
  ])
  await run(`document.querySelector('.github-pane').scrollTop = 0`)
  await run(`document.querySelector('.github-fold summary').click()`)
  await t.shot('github-pane-passed-dark', pane)

  // Its files changed: the Files tab, each file's diff as it's scrolled to, a review comment at its line; the huge file
  // and the lockfile folded until asked for.
  const files = `document.querySelector('.github-files').closest('[data-column]')`
  const tab = (name) => `[...document.querySelectorAll('.github-pane__tabs button')].find((b) => b.textContent === ${JSON.stringify(name)}).click()`
  const fileRow = (path) => `[...document.querySelectorAll('.diffs-file')].find((r) => r.querySelector('.diffs-file__path')?.title.endsWith(${JSON.stringify(path)}))`
  const highlighted = `[...document.querySelectorAll('.github-files .diffs diffs-container')].some((d) => d.shadowRoot?.querySelector('[data-line] span[style]'))`
  await run(tab('Files'))
  await until(`document.querySelectorAll('.diffs-file').length >= 4`, 'the files listed', 30_000)
  await until(`Boolean(document.querySelector('.github-annotation')) && ${highlighted}`, 'a diff highlighted, a comment at its line', 30_000)
  // A diff's lines are text to select (in its shadow root), their numbers and the file's row aren't, its path is.
  const diff = `[...document.querySelectorAll('.github-files .diffs diffs-container')].find((d) => d.shadowRoot?.querySelector('[data-line] span[style]'))`
  await t.selectable([
    ['a diff\'s line', `${diff}.shadowRoot.querySelector('[data-line]')`, 'text'],
    ['a line\'s number', `${diff}.shadowRoot.querySelector('[data-column-number]')`, 'none'],
    ['a file\'s row', `document.querySelector('.diffs-file')`, 'none'],
    ['a file\'s path', `document.querySelector('.diffs-file__path')`, 'text'],
    ['a comment at its line', `document.querySelector('.github-annotation .md')`, 'text'],
  ])
  // Dragged over from the start of its second line's text to the end of its fifth's: those lines, without their numbers.
  // The points are the text's own (a line's box runs as wide as the diff's longest line, past the pane's edge), and each
  // must hit its line, so a drag that can't reach them fails as that rather than as a selection off by a line.
  const dragOver = async (of, what) => {
    const drag = await run(`(() => {
      const root = ${of}.shadowRoot
      const lines = [...root.querySelectorAll('[data-line]')]
      const text = (line) => {
        const walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT)
        const nodes = []
        for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.data.replace(/\\n/g, '')) nodes.push(n)
        return nodes
      }
      const at = (line, end) => {
        const nodes = text(line)
        if (!nodes.length) { const r = line.getBoundingClientRect(); return { x: r.left + 2, y: r.top + r.height / 2 } }
        const node = end ? nodes.at(-1) : nodes[0]
        const i = end ? node.data.replace(/\\n+$/, '').length - 1 : 0
        const range = document.createRange()
        range.setStart(node, i); range.setEnd(node, i + 1)
        const r = range.getBoundingClientRect()
        return { x: end ? r.right - 1 : r.left + 1, y: r.top + r.height / 2 }
      }
      const point = (line, end) => {
        const p = at(line, end), x = Math.round(p.x), y = Math.round(p.y)
        const hit = root.elementFromPoint(x, y)
        return { x, y, hits: Boolean(hit && line.contains(hit)), on: hit ? hit.outerHTML.slice(0, 80) : null }
      }
      return { from: point(lines[1], false), to: point(lines[4], true), want: lines.slice(1, 5).map((l) => l.textContent.replace(/\\n$/, '')).join('\\n') }
    })()`)
    if (!drag.from.hits || !drag.to.hits) t.fail(`github: a drag over ${what}'s lines can't reach them: from ${JSON.stringify(drag.from)}, to ${JSON.stringify(drag.to)}`)
    await run(`document.getSelection().removeAllRanges()`)
    t.contents().sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, x: drag.from.x, y: drag.from.y })
    for (let i = 1; i <= 8; i++) t.contents().sendInputEvent({ type: 'mouseMove', button: 'left', modifiers: ['leftButtonDown'], x: Math.round(drag.from.x + (drag.to.x - drag.from.x) * i / 8), y: Math.round(drag.from.y + (drag.to.y - drag.from.y) * i / 8) })
    t.contents().sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x: drag.to.x, y: drag.to.y })
    const selected = await until(`document.getSelection().toString() || false`, 'lines selected by a drag')
    if (selected.trim() !== drag.want.trim()) t.fail(`github: a drag over ${what}'s lines selected ${JSON.stringify(selected)}, not ${JSON.stringify(drag.want)}`)
  }
  await dragOver(diff, 'a diff')
  // Scrolled away, the list takes those lines out: the selection goes with them rather than landing on other lines.
  await run(`document.querySelector('.github-files .diffs').scrollTop = 1e9`)
  await until(`document.getSelection().toString() === ''`, 'the selection dropped once its lines are scrolled away')
  await run(`document.querySelector('.github-files .diffs').scrollTop = 0`)
  await until(highlighted, 'highlighted at the top again')
  await t.check(`document.getSelection().toString() === ''`, 'github: nothing selected back at the top')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await until(highlighted, 'highlighted again')
    await t.shot(`github-files-${theme}`, files)
  }
  // Wrap lines, from the bar: each long line wrapped within the pane as one row as tall as it wraps (the list measuring
  // it again), its number and gutter at its first line, the comment still under its line; a drag still selects whole
  // lines without their numbers. Shot, then turned off again.
  const wrapBox = `document.querySelector('.github-files__bar .diffs-wrap input')`
  const shopDiff = `[...document.querySelectorAll('.github-files .diffs diffs-container')].find((d) => d.shadowRoot?.textContent.includes('never asked twice'))`
  await run(`${wrapBox}.click()`)
  await until(`${shopDiff}?.shadowRoot.querySelector('pre')?.dataset.overflow === 'wrap' && ${highlighted}`, 'its lines wrapped', 30_000)
  await t.check(`${wrapBox}.checked`, 'github: Wrap lines checked')
  const wrapped = await run(`(() => {
    const root = ${shopDiff}.shadowRoot
    const line = [...root.querySelectorAll('[data-line]')].find((l) => l.textContent.includes('never asked twice'))
    const index = line.dataset.lineIndex
    const number = root.querySelector('[data-column-number][data-line-index="' + index + '"]')
    const digits = number?.querySelector('[data-line-number-content]')
    const pane = document.querySelector('.github-files .diffs').getBoundingClientRect()
    const r = line.getBoundingClientRect(), n = number?.getBoundingClientRect(), d = digits?.getBoundingClientRect()
    const annotation = root.querySelector('[data-line-annotation]')
    const before = annotation?.previousElementSibling
    return {
      height: r.height, right: r.right, paneRight: pane.right, numberHeight: n?.height, digitsTop: d && d.top - r.top,
      noted: before?.dataset.line ?? null, noteTop: annotation && annotation.getBoundingClientRect().top - before.getBoundingClientRect().bottom,
    }
  })()`)
  if (!(wrapped.height >= 36)) t.fail(`github: a long line not wrapped (${wrapped.height}px tall)`)
  if (wrapped.right > wrapped.paneRight + 1) t.fail(`github: a wrapped line runs past the pane (${wrapped.right} > ${wrapped.paneRight})`)
  if (Math.abs(wrapped.numberHeight - wrapped.height) > 1 || !(Math.abs(wrapped.digitsTop) <= 2)) t.fail(`github: a wrapped line's number not at its first line: ${JSON.stringify(wrapped)}`)
  if (wrapped.noted !== '84' || Math.abs(wrapped.noteTop) > 1) t.fail(`github: the comment not under line 84 once wrapped: ${JSON.stringify(wrapped)}`)
  await dragOver(shopDiff, 'a wrapped diff')
  await run(`document.getSelection().removeAllRanges()`)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await until(highlighted, 'highlighted again')
    await t.shot(`github-files-wrapped-${theme}`, files)
  }
  await run(`${wrapBox}.click()`)
  await until(`${shopDiff}?.shadowRoot.querySelector('pre')?.dataset.overflow === 'scroll'`, 'its lines unwrapped')
  // Scrolled to its end: the lockfile, folded.
  await run(`document.querySelector('.github-files .diffs').scrollTop = 1e9`)
  await until(`${fileRow('pnpm-lock.yaml')}?.textContent.includes('Lockfile · Show diff')`, 'the lockfile folded')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`github-files-end-${theme}`, files)
  }
  // The huge file asked for: 12,000 lines, as plain text.
  await run(`document.querySelector('.github-files .diffs').scrollTop = 0`)
  await until(`${fileRow('sprites-data.mjs')}?.textContent.includes('Large diff · Show diff')`, 'the huge file folded')
  await run(`${fileRow('sprites-data.mjs')}.querySelector('.diffs-file__show').click()`)
  await until(`${fileRow('sprites-data.mjs')}?.hasAttribute('data-open') && [...document.querySelectorAll('.github-files .diffs diffs-container')].some((d) => d.shadowRoot?.textContent.includes('frame_3'))`, 'the huge file shown', 30_000)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`github-files-huge-${theme}`, files)
  }
  await run(tab('Overview'))
  await until(`Boolean(document.querySelector('.github-pane__body'))`, 'the Overview again')

  // The chip in each state: the title bar from the thread's title to its end.
  const bar = `({ getBoundingClientRect: () => { const c = [...document.querySelectorAll('.github-chip, .github-offer')].map((e) => e.getBoundingClientRect()).reduce((a, r) => ({ top: Math.min(a.top, r.top), right: Math.max(a.right, r.right), height: Math.max(a.height, r.height) })); const b = document.querySelector('.thread__title').getBoundingClientRect(); return { x: b.left - 12, y: c.top - 10, width: c.right - b.left + 40, height: c.height + 20 } } })`
  for (const [title, , state] of [...THREADS, [MAIN, 418, 'failing']]) {
    await run(`${row(title)}.click()`)
    await until(`document.querySelector('.thread__title')?.textContent === ${JSON.stringify(title)} && Boolean(document.querySelector('.github-chip'))`, `${title}'s chip`)
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await t.shot(`github-chip-${state}-${theme}`, bar)
    }
  }

  // Its menu.
  const menu = `({ getBoundingClientRect: () => { const m = document.querySelector('.github-menu__head').closest('.superego-menu').getBoundingClientRect(); const c = document.querySelector('.github-chip').getBoundingClientRect(); return { x: Math.min(m.left, c.left) - 16, y: c.top - 10, width: Math.max(m.right, c.right) - Math.min(m.left, c.left) + 32, height: m.bottom - c.top + 26 } } })`
  // Open once, shot in both themes: a menu reopened at once may still be on its way out.
  await t.click('.github-chip')
  await until(`Boolean(document.querySelector('.github-menu__stage'))`, 'the menu')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`github-menu-${theme}`, menu)
  }
  t.key('Escape', [])
  await until(`!document.querySelector('.github-menu__head')`, 'the menu closed')

  // A row pointed at, with its card: the sidebar and the card beside it.
  const card = `({ getBoundingClientRect: () => { const c = document.querySelector('.superego-hover-card').getBoundingClientRect(); return { x: 0, y: 0, width: c.right + 24, height: Math.max(c.bottom, document.querySelector('.threads')?.getBoundingClientRect().bottom ?? 0) + 24 } } })`
  for (const title of ['Sell a hamster', MAIN]) {
    await run(`document.querySelector('[data-shot]')?.removeAttribute('data-shot'); ${row(title)}.setAttribute('data-shot', '')`)
    await t.hover('[data-shot]')
    await until(`document.querySelector('.superego-hover-card .thread-card__title')?.textContent === ${JSON.stringify(title)} && Boolean(document.querySelector('.superego-hover-card .github-spelled'))`, `${title}'s card`)
    const file = title === MAIN ? 'github-card-failing' : 'github-card-changes'
    for (const theme of ['light', 'dark']) {
      await t.theme(theme)
      await t.shot(`${file}-${theme}`, card)
    }
    await t.hover('.thread__title')
    await until(`!document.querySelector('.superego-hover-card')`, 'the card gone')
  }

  // A pull request of 10,000 files and 100,000 lines: its Files listed as GitHub does (the first 3,000) and scrolled
  // through to the end, then its 20,000-line file shown and scrolled through; the window's long tasks counted all along.
  const big = await run(`window.superego.call('local', 'thread.start', ${JSON.stringify({ cwd: project, title: 'Every sprite frame, generated' })}).then((t) => t.id)`)
  await t.call('action.run', { id: 'github.attach', params: { thread: big, url: URL(430) } })
  await until(`Boolean(${row('Every sprite frame, generated')})`, 'its thread listed')
  await run(`${row('Every sprite frame, generated')}.click()`)
  await until(`document.querySelector('.thread__title')?.textContent === 'Every sprite frame, generated'`, 'its thread shown')
  await run(`window.__long = []; new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__long.push(e.duration) }).observe({ type: 'longtask', buffered: false })`)
  const opened = Date.now()
  await t.call('pane.open', { thread: big, kind: 'pull-request', params: { url: URL(430) } })
  await until(`Boolean(document.querySelector('.github-pane__tabs'))`, 'its pane', 30_000)
  await run(`[...document.querySelectorAll('.github-pane__tabs button')].find((b) => b.textContent === 'Files').click()`)
  await until(`document.querySelectorAll('.diffs-file').length > 5`, 'its files listed', 30_000)
  const firstRows = Date.now() - opened
  // Scrolled to its end a screen a frame, the list fetched a page at a time as the end nears.
  const scrolled = Date.now()
  await run(`new Promise((done) => {
    const box = document.querySelector('.github-files .diffs')
    let frames = 0, last = performance.now(), worst = 0
    const step = () => {
      const now = performance.now(); worst = Math.max(worst, now - last); last = now; frames++
      box.scrollTop += box.clientHeight
      const end = box.scrollTop + box.clientHeight >= box.scrollHeight - 2 && !document.querySelector('.github-files[data-more]')
      if (end || frames > 20000) { window.__scroll = { frames, worst }; done() } else requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })`)
  const scrollMs = Date.now() - scrolled
  const scroll = JSON.parse(await run(`JSON.stringify(window.__scroll)`))
  await until(`document.querySelector('.github-files__cap') !== null`, 'GitHub\'s cap said')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`github-files-10k-end-${theme}`, files)
  }
  // Its huge file (20,000 lines) shown, and scrolled through.
  await run(`document.querySelector('.github-files .diffs').scrollTop = 0`)
  await until(`${fileRow('src/huge.ts')}?.textContent.includes('Large diff · Show diff')`, 'the huge file folded', 30_000)
  const asked = Date.now()
  await run(`${fileRow('src/huge.ts')}.querySelector('.diffs-file__show').click()`)
  await until(`[...document.querySelectorAll('.github-files .diffs diffs-container')].some((d) => d.shadowRoot?.textContent.includes('value19'))`, 'the huge file drawn', 30_000)
  const hugeMs = Date.now() - asked
  await run(`new Promise((done) => {
    const box = document.querySelector('.github-files .diffs')
    let frames = 0, last = performance.now(), worst = 0
    const step = () => {
      const now = performance.now(); worst = Math.max(worst, now - last); last = now; frames++
      box.scrollTop += box.clientHeight
      if (frames >= 300) { window.__huge = { frames, worst }; done() } else requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })`)
  const huge = JSON.parse(await run(`JSON.stringify(window.__huge)`))
  const long = JSON.parse(await run(`JSON.stringify(window.__long)`))
  const calls = readFileSync(join(process.env.SUPEREGO_HOME, 'gh', 'calls.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).args)
  const of430 = (a) => a.some((x) => x.includes('pulls/430/') || x.includes('number: 430'))
  const numbers = {
    files: 10_000, lines: 100_000,
    firstRowsMs: firstRows, scrollToEndMs: scrollMs, scrollFrames: scroll.frames, worstScrollFrameMs: Math.round(scroll.worst),
    hugeFileShownMs: hugeMs, hugeScrollFrames: huge.frames, worstHugeScrollFrameMs: Math.round(huge.worst),
    longTasks: long.length, longestTaskMs: Math.round(Math.max(0, ...long)), longTaskMs: Math.round(long.reduce((a, b) => a + b, 0)),
    listCalls: calls.filter((a) => of430(a) && a.some((x) => x.includes('files(first:'))).length,
    patchCalls: calls.filter((a) => of430(a) && a.some((x) => x.includes('/files?'))).length,
  }
  console.log('github: a 10,000-file pull request:', JSON.stringify(numbers))
  writeFileSync(join(process.env.SUPEREGO_SHOWCASE_OUT, 'github-files-numbers.json'), JSON.stringify(numbers, null, 2) + '\n')

  // Merged, the thread's own (its worktree's branch the pull request's): its notice offers to archive the thread, and so
  // do the chip (beside it, and leading its menu) and the pane.
  const ghFile = join(process.env.SUPEREGO_HOME, 'gh', 'github.json')
  const notesThread = await run(`window.superego.call('local', 'thread.start', ${JSON.stringify({ cwd: project, title: 'Release notes', options: { worktrees: true } })}).then((t) => ({ id: t.id, branch: t.facts.worktrees.branch }))`)
  const notes = notesThread.id
  const ofBranch = JSON.parse(readFileSync(ghFile, 'utf8'))
  ofBranch.prs['acme/hamster-farm#422'] = { ...ofBranch.prs['acme/hamster-farm#422'], headRefName: notesThread.branch }
  writeFileSync(ghFile, JSON.stringify(ofBranch))
  await t.call('action.run', { id: 'github.attach', params: { thread: notes, url: URL(422) } })
  await until(`Boolean(${row('Release notes')})`, 'its thread listed')
  await run(`${row('Release notes')}.click()`)
  await until(`document.querySelector('.thread__title')?.textContent === 'Release notes' && Boolean(document.querySelector('.github-chip .github-glyph.is-open'))`, 'its chip, open', 30_000)
  const gh = JSON.parse(readFileSync(ghFile, 'utf8'))
  gh.prs['acme/hamster-farm#422'] = { ...gh.prs['acme/hamster-farm#422'], state: 'MERGED' }
  writeFileSync(ghFile, JSON.stringify(gh))
  await t.call('action.run', { id: 'github.refresh', params: { pr: URL(422) } })
  await until(`Boolean(document.querySelector('.notice .github-notice.is-merged'))`, 'the merged notice', 30_000)
  await t.check(`[...document.querySelector('.notice .github-notice.is-merged').closest('.notice').querySelectorAll('.notice__actions button')].map((b) => b.textContent).join() === 'Archive this thread,Show'`, 'github: the merged notice offers Archive this thread')
  await until(`document.querySelector('.github-offer')?.textContent === 'Archive'`, 'Archive beside the chip')
  const notice = `({ getBoundingClientRect: () => { const n = document.querySelector('.github-notice.is-merged').closest('.notice').getBoundingClientRect(); return { x: n.left - 16, y: n.top - 12, width: n.width + 32, height: n.height + 24 } } })`
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`github-notice-merged-${theme}`, notice)
    await t.shot(`github-chip-archive-${theme}`, bar)
  }
  await t.click('.github-chip')
  await until(`[...document.querySelectorAll('.superego-menu__item')][0]?.textContent.startsWith('Archive this thread')`, 'its menu, Archive this thread first')
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`github-menu-merged-${theme}`, menu)
  }
  t.key('Escape', [])
  await until(`!document.querySelector('.github-menu__head')`, 'the menu closed')
  await t.call('pane.open', { thread: notes, kind: 'pull-request', params: { url: URL(422) } })
  await until(`[...document.querySelectorAll('.pane-header__button')].some((b) => b.textContent === 'Archive this thread')`, "the pane's Archive this thread", 30_000)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`github-pane-merged-${theme}`, pane)
  }
  // Pressed: archived.
  await run(`[...document.querySelectorAll('.pane-header__button')].find((b) => b.textContent === 'Archive this thread').click()`)
  await until(`!${row('Release notes')}`, 'archived, out of the list', 30_000)

  // A worktree's branch pushed with no pull request: Open pull request beside its title (and in its menu).
  const origin = join(process.env.SUPEREGO_HOME, 'origin.git')
  mkdirSync(origin)
  execFileSync('git', ['init', '-q', '--bare', origin])
  execFileSync('git', ['-C', project, 'remote', 'add', 'origin', origin])
  const shipping = await run(`window.superego.call('local', 'thread.start', ${JSON.stringify({ cwd: project, title: 'Share a farm as a link', options: { worktrees: true } })}).then((t) => ({ id: t.id, cwd: t.cwd, branch: t.facts.worktrees.branch }))`)
  writeFileSync(join(shipping.cwd, 'share.md'), 'Share a farm as a link\n')
  const git = (...args) => execFileSync('git', ['-C', shipping.cwd, '-c', 'user.name=x', '-c', 'user.email=x@x', ...args])
  git('add', '.'); git('commit', '-qm', 'Share a farm as a link'); git('push', '-q', '-u', 'origin', shipping.branch)
  await t.call('action.run', { id: 'github.refresh', params: { thread: shipping.id } })
  await until(`Boolean(${row('Share a farm as a link')})`, 'its thread listed')
  await run(`${row('Share a farm as a link')}.click()`)
  await until(`document.querySelector('.thread__title')?.textContent === 'Share a farm as a link' && document.querySelector('.github-offer')?.textContent === 'Open pull request'`, 'Open pull request offered', 30_000)
  const offer = `({ getBoundingClientRect: () => { const c = document.querySelector('.github-offer').getBoundingClientRect(); const b = document.querySelector('.thread__title').getBoundingClientRect(); return { x: b.left - 12, y: c.top - 10, width: c.right - b.left + 40, height: c.height + 20 } } })`
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`github-chip-unopened-${theme}`, offer)
  }
  await t.hover('.github-offer')
  await until(`Boolean(document.querySelector('.superego-tooltip'))`, 'its tooltip')
  const tip = `({ getBoundingClientRect: () => { const c = document.querySelector('.github-offer').getBoundingClientRect(); const p = document.querySelector('.superego-tooltip').getBoundingClientRect(); const b = document.querySelector('.thread__title').getBoundingClientRect(); return { x: b.left - 12, y: c.top - 10, width: Math.max(p.right, c.right) - b.left + 40, height: p.bottom - c.top + 24 } } })`
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await t.shot(`github-chip-unopened-tooltip-${theme}`, tip)
  }
  await t.hover('.thread__title')

  // Settings → Extensions & MCP → GitHub: gh signed in.
  await t.click('.app__settings')
  await until(`[...document.querySelectorAll('.settings__nav button')].some((b) => b.textContent.trim() === 'Extensions & MCP')`, 'Settings')
  await run(`[...document.querySelectorAll('.settings__nav button')].find((b) => b.textContent.trim() === 'Extensions & MCP').click()`)
  await until(`document.querySelector('.github-settings')?.textContent.includes('Signed in as mikker')`, 'Settings → Extensions & MCP → GitHub')
  const section = `document.querySelector('.github-settings').closest('.settings-section')`
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await run(`${section}.scrollIntoView({ block: 'center' })`)
    await t.shot(`github-settings-${theme}`, section)
  }
})
