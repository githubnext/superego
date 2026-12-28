// github, UI half, in a window: the row's mark (none for a closed pull request), the title bar's chip with its road and
// menu, thread details, and the pull request's pane leading with what to fix, from a machine's answer.
// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import type { IntentsAnswer } from '@superegotools/protocol'
import github from '../src/ui.tsx'
import { prSize } from '../src/files.tsx'
import { FILES, INTENTS, PANE, PATCHES, PR, type ChangedFile, type FilesPage, type PatchesAnswer, type PrDetail, type PrFact, type PrView } from '../src/shared.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

const URL = 'https://github.com/acme/app/pull/7'
const pr = (more: Partial<PrFact> = {}): PrFact => ({
  key: 'github.com/acme/app#7', url: URL, number: 7, repo: 'acme/app', title: 'Mentions', state: 'open', checks: 'failing', failing: 2,
  review: 'changes', unresolved: 1, mergeable: 'mergeable', how: 'created', at: 1, ...more,
})
const thread = (...prs: PrFact[]) => testThread({ id: 't1', title: 'Mentions from extensions', facts: prs.length ? { github: { prs } } : {} })
const drawn = async (slot: 'thread.badge' | 'header.chips' | 'details.section', ...prs: PrFact[]) => {
  ui ??= await mountUi({ extensions: [github] })
  const got = await ui.render({ slot, thread: thread(...prs) })
  const html = got.container.innerHTML
  const text = got.text()
  await got.unmount()
  return { html, text }
}

it("marks a thread's row with its pull request's state and checks, spelled out in words; nothing once it's closed", async () => {
  const marked = await drawn('thread.badge', pr())
  expect(marked.html).toContain('github-glyph is-open')
  expect(marked.html).toContain('github-mark__dot is-failing')
  expect(marked.html).toContain('aria-label="PR #7 open, checks failing (2), changes requested, 1 unresolved comment"')
  expect((await drawn('thread.badge', pr({ state: 'merged' }))).html).toContain('github-glyph is-merged')
  expect((await drawn('thread.badge', pr({ state: 'closed' }))).html).toBe('')
  expect((await drawn('thread.badge')).html).toBe('')
})

it('puts the leading pull request in the title bar: its number and road, others counted', async () => {
  const chip = await drawn('header.chips', pr({ state: 'merged', key: 'github.com/acme/app#5', number: 5, at: 2 }), pr())
  // The open one leads, though the merged one is newer.
  expect(chip.text).toBe('#7+1')
  expect(chip.html).toContain('github-road')
  expect(chip.html.match(/<i class="is-[a-z]+">/g)).toEqual(['<i class="is-fail">', '<i class="is-changes">', '<i class="is-todo">'])
  expect((await drawn('header.chips')).html).toBe('')
})

it('lists every pull request in thread details, with how each came', async () => {
  const details = await drawn('details.section', pr(), pr({ key: 'github.com/acme/app#5', number: 5, title: 'Older', state: 'merged', how: 'hand' }))
  expect(details.text).toContain('acme/app#7 Mentions')
  expect(details.text).toContain('2 checks failing · opened by this thread')
  expect(details.text).toContain('Merged · attached by you')
})

it('shows a pull request beside the thread, leading with what to fix', async () => {
  const detail: PrDetail = {
    ...pr(), branch: 'superego/mentions', base: 'main', head: 'a1f3c9e00', polledAt: Date.now() - 30_000,
    checkList: [
      { name: 'test (ubuntu-latest)', result: 'fail', url: 'https://github.com/acme/app/actions/runs/42/job/1', runId: 42, startedAt: 0, completedAt: 281_000 },
      { name: 'smoke', result: 'fail', startedAt: 0, completedAt: 475_000 },
      { name: 'lint', result: 'pass', startedAt: 0, completedAt: 38_000 },
    ],
    reviews: [{ who: 'alice', verdict: 'changes' }, { who: 'bo-lin', verdict: 'commented' }],
    comments: [{ path: 'src/mentions.tsx', line: 84, body: 'This refetches on every keystroke.', who: 'alice', outdated: false }],
  }
  const view: PrView = {
    pr: detail, threads: [{ id: 't1', title: 'Mentions from extensions', archived: false }, { id: 'old', title: 'Earlier try', archived: true }],
    conversation: { body: 'Lets an extension **mention** its things.', earlier: 3, fetchedAt: Date.now(), remarks: [
      { who: 'bo-lin', body: 'Nice, does it work on phones?', at: Date.now() - 2 * 3600_000, url: `${URL}#issuecomment-1` },
      { who: 'alice', body: 'See the comment on `mentions.tsx`.', at: Date.now() - 3600_000, url: `${URL}#pullrequestreview-2`, verdict: 'changes' },
      { who: 'spammer', body: '', at: Date.now() - 60_000, hidden: 'spam' },
    ] },
  }
  const machine = fakeMachine({ threads: [thread(pr())], extensions: ['github'], methods: { [PR]: () => view } })
  ui = await mountUi({ extensions: [github], machines: [machine] })
  const pane = await ui.render({ pane: { kind: PANE, params: { url: URL } }, thread: 't1' })
  const text = pane.text()
  expect(text).toContain('Mentions')
  expect(text).toContain('superego/mentions → main')
  expect(text).toContain('2 checks failing and alice requested changes.')
  // A row each: its checks (what fails first, what passed folded), its reviews (changes asked for, then unresolved
  // comments, then the rest), its threads.
  const facts = [...pane.container.querySelectorAll('.github-fact__label')].map((l) => l.textContent)
  expect(facts).toEqual(['Checks', 'Reviews', 'Threads'])
  expect(text).toContain('Checks2 failing · 1 passed')
  expect(text).toContain('test (ubuntu-latest)4m 41s')
  expect(text).toContain('gh run view 42 --log-failed')
  expect(text).toContain('src/mentions.tsx:84 · alice')
  expect(text).toContain('Show 1 passed')
  expect(text).toContain('ReviewsaliceChanges requested')
  expect(text).toContain('bo-linCommented')
  expect(text).toContain('Earlier tryArchived')
  expect(text).toContain('On a1f3c9e · updated 30s ago')
  // Its description under its title, the conversation oldest first, each linking to it on GitHub.
  expect(text).toContain('Lets an extension mention its things.')
  expect(pane.container.querySelector('.github-pane__description strong')?.textContent).toBe('mention')
  expect(text).toMatch(/Conversation\s*3/)
  expect(pane.container.querySelector<HTMLAnchorElement>('.github-talk__earlier')?.href).toBe(URL)
  expect([...pane.container.querySelectorAll('.github-talk__head b')].map((b) => b.textContent)).toEqual(['bo-lin', 'alice', 'spammer'])
  expect(text).toContain('alicerequested changes1h ago')
  expect(text).toContain('Hidden: spam.')
  expect(pane.container.querySelector<HTMLAnchorElement>('.github-talk__when a')?.href).toBe(`${URL}#issuecomment-1`)
  expect(pane.container.querySelector<HTMLAnchorElement>('.github-talk__when a')?.target).toBe('_blank')
  expect(ui.calls.find((c) => c.method === PR)?.params).toEqual({ url: URL, conversation: true })
})

it("says when a pull request's description and conversation couldn't be fetched, and that it has none", async () => {
  const detail: PrDetail = { ...pr({ unresolved: 0 }), checkList: [], reviews: [], comments: [], error: { kind: 'failed', message: 'error connecting to api.github.com' } }
  const { error: _error, ...fine } = detail
  const views: PrView[] = [{ pr: detail, threads: [] }, { pr: fine, threads: [], conversation: { body: '', remarks: [], earlier: 0, fetchedAt: 0 } }]
  for (const [i, view] of views.entries()) {
    const machine = fakeMachine({ threads: [thread(pr())], extensions: ['github'], methods: { [PR]: () => view } })
    ui = await mountUi({ extensions: [github], machines: [machine] })
    const text = (await ui.render({ pane: { kind: PANE, params: { url: URL } }, thread: 't1' })).text()
    if (i === 0) {
      expect(text).toContain('error connecting to api.github.com')
      expect(text).toContain("Its description and conversation couldn't be fetched.")
    } else {
      expect(text).toContain('No description.')
      expect(text).toContain('ReviewsWaiting for review')
      expect(text).not.toContain('Conversation')
    }
    await ui.unmount()
    ui = undefined
  }
})

it("sizes a pull request by its core files: its whole +N −N less the tests, lockfiles and generated files listed so far", () => {
  const file = (path: string, additions: number, deletions: number, generated = false) => ({ path, additions, deletions, change: 'modified' as const, url: '', ...(generated ? { generated } : {}) })
  const size = prSize({ total: 5, additions: 1_000, deletions: 100, files: [file('src/a.ts', 10, 5), file('pnpm-lock.yaml', 700, 60), file('src/a.test.ts', 200, 20), file('src/schema.ts', 40, 0, true)] })
  expect(size.core).toEqual({ files: 2, additions: 60, deletions: 20 })
  expect(size.lockfile).toEqual({ files: 1, additions: 700, deletions: 60 })
  expect(size.test).toEqual({ files: 1, additions: 200, deletions: 20 })
  expect(size.generated).toEqual({ files: 1, additions: 40, deletions: 0 })
})

it("shows a pull request's files changed: each file's row, its diff fetched as it's shown, a lockfile folded until asked for", async () => {
  const head = 'a1f3c9e0000000000000000000000000000000ff'
  const detail: PrDetail = { ...pr(), head, checkList: [], reviews: [], comments: [{ path: 'src/app.ts', line: 2, body: 'Why **B**?', who: 'alice', outdated: false }] }
  const listed: ChangedFile[] = [
    { path: 'src/app.ts', additions: 2, deletions: 1, change: 'modified', url: `${URL}/files#diff-1` },
    { path: 'pnpm-lock.yaml', additions: 900, deletions: 40, change: 'modified', url: `${URL}/files#diff-2` },
    { path: 'assets/logo.png', additions: 0, deletions: 0, change: 'added', url: `${URL}/files#diff-3` },
  ]
  const machine = fakeMachine({ threads: [thread(pr())], extensions: ['github'], methods: {
    [PR]: () => ({ pr: detail, threads: [] }),
    [FILES]: (): FilesPage => ({ head, total: 3, additions: 902, deletions: 41, page: 0, files: listed, more: false }),
    [PATCHES]: (): PatchesAnswer => ({ files: [{ path: 'src/app.ts', patch: '@@ -1,2 +1,3 @@\n a\n-b\n+B\n+c' }, { path: 'pnpm-lock.yaml', patch: '@@ -1 +1 @@\n-x\n+y' }, { path: 'assets/logo.png' }] }),
  } })
  ui = await mountUi({ extensions: [github], machines: [machine] })
  const pane = await ui.render({ pane: { kind: PANE, params: { url: URL } }, thread: 't1' })
  expect(ui.calls.some((c) => c.method === FILES)).toBe(false)
  await pane.click('Files')
  await ui.until(() => pane.text().includes('3 files'), 'the files counted')
  // Its +N −N is its core files': the lockfile counted apart, said on hover.
  const stat = document.querySelector('.github-files__stat .diff-size')!
  expect(stat.textContent).toBe('+2 −1')
  expect(stat.getAttribute('aria-label')).toBe('Core changes: +2 −1 · Excluded: 1 lockfile (+900 −40)')
  expect(ui.calls.find((c) => c.method === FILES)?.params).toEqual({ url: URL, page: 0, head })
  await ui.until(() => document.querySelectorAll('.diffs-file').length === 3, 'a row for each file', 10_000)
  await ui.until(() => ui!.calls.some((c) => c.method === PATCHES), 'the shown files fetched')
  expect(ui.calls.filter((c) => c.method === PATCHES).map((c) => c.params)).toEqual([{ url: URL, head, chunk: 0 }])
  await ui.until(() => document.querySelector('.diffs-file.is-added')?.textContent?.includes('Binary, or no changes to its text') ?? false, "what GitHub doesn't show, said")
  const lock = [...document.querySelectorAll<HTMLElement>('.diffs-file')].find((r) => r.textContent?.includes('pnpm-lock.yaml'))!
  expect(lock.textContent).toContain('Lockfile · Show diff')
  expect(lock.hasAttribute('data-open')).toBe(false)
  expect([...document.querySelectorAll('.diffs-file')].find((r) => r.textContent?.includes('src/app.ts'))!.querySelector('.github-file__said')?.textContent).toBe('1')
  // Asked for, the lockfile's diff shows: its patch is here already, fetched with the others.
  lock.querySelector<HTMLButtonElement>('.diffs-file__show')!.click()
  await ui.until(() => [...document.querySelectorAll('.diffs-file')].some((r) => r.textContent?.includes('pnpm-lock.yaml') && r.hasAttribute('data-open')), 'the lockfile shown')
  expect(ui.calls.filter((c) => c.method === PATCHES)).toHaveLength(1)
})

it("wraps a pull request's long lines from Wrap lines over its files, a comment still at its line", async () => {
  const head = 'a1f3c9e0000000000000000000000000000000ff'
  const long = `${'word '.repeat(80)}end`
  const detail: PrDetail = { ...pr(), head, checkList: [], reviews: [], comments: [{ path: 'src/app.ts', line: 2, body: 'Why so long?', who: 'alice', outdated: false }] }
  const machine = fakeMachine({ threads: [thread(pr())], extensions: ['github'], methods: {
    [PR]: () => ({ pr: detail, threads: [] }),
    [FILES]: (): FilesPage => ({ head, total: 1, additions: 2, deletions: 1, page: 0, files: [{ path: 'src/app.ts', additions: 2, deletions: 1, change: 'modified', url: `${URL}/files#diff-1` }], more: false }),
    [PATCHES]: (): PatchesAnswer => ({ files: [{ path: 'src/app.ts', patch: `@@ -1,2 +1,3 @@\n a\n-b\n+${long}\n+c` }] }),
  } })
  ui = await mountUi({ extensions: [github], machines: [machine] })
  const pane = await ui.render({ pane: { kind: PANE, params: { url: URL } }, thread: 't1' })
  await pane.click('Files')
  const shadow = () => document.querySelector('diffs-container')?.shadowRoot
  const overflow = () => shadow()?.querySelector('pre')?.getAttribute('data-overflow')
  const box = () => document.querySelector<HTMLInputElement>('.github-files__bar .diffs-wrap input')
  await ui.until(() => Boolean(overflow()), 'the diff drawn', 10_000)
  expect(overflow()).toBe('scroll')
  box()!.click()
  await ui.until(() => overflow() === 'wrap', 'its lines wrapped')
  expect(box()!.checked).toBe(true)
  await ui.until(() => Boolean(document.querySelector('.github-annotation')), 'the comment drawn')
  // The comment's row comes right after line 2's.
  const content = shadow()!.querySelector('[data-content]')!
  const rows = [...content.children]
  const at = rows.findIndex((r) => r.hasAttribute('data-line-annotation'))
  expect(at).toBeGreaterThan(0)
  expect(rows[at - 1]!.textContent).toBe(long)
})

it("lists a pull request's files by folder from Folders, those of its next page once it's asked for", async () => {
  const head = 'a1f3c9e0000000000000000000000000000000ff'
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900)
  // The diffs' end far off: the next page isn't fetched for being near.
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(100_000)
  const changed = (path: string): ChangedFile => ({ path, additions: 1, deletions: 1, change: 'modified', url: `${URL}/files#diff-1` })
  let failing = false
  const pages = [[changed('src/b.ts'), changed('docs/x.md')], [changed('app/a.ts')]]
  const machine = fakeMachine({ threads: [thread(pr())], extensions: ['github'], methods: {
    [PR]: () => ({ pr: { ...pr(), head, checkList: [], reviews: [], comments: [] }, threads: [] }),
    [FILES]: (params): FilesPage => {
      const page = (params as { page: number }).page
      if (failing) throw new Error('rate limited')
      return { head, total: 3, additions: 3, deletions: 3, page, files: pages[page]!, more: page === 0 }
    },
    [PATCHES]: (): PatchesAnswer => ({ files: pages.flat().map(({ path }) => ({ path, patch: '@@ -1 +1 @@\n-a\n+b' })) }),
  } })
  try {
    ui = await mountUi({ extensions: [github], machines: [machine] })
    const pane = await ui.render({ pane: { kind: PANE, params: { url: URL } }, thread: 't1' })
    await pane.click('Files')
    await ui.until(() => document.querySelectorAll('.github-files .diffs-file').length === 2, 'the first page', 10_000)
    expect(pane.find('.diffs-folders')).toBeNull()
    await pane.click('Folders')
    const names = () => [...document.querySelectorAll('.diffs-folders__name')].map((n) => n.textContent)
    await ui.until(() => names().length === 5, 'its files by folder')
    expect(names()).toEqual(['docs', 'x.md', 'src', 'b.ts', 'List more files'])
    const more = () => [...document.querySelectorAll<HTMLElement>('.diffs-folders__row')].at(-1)!.click()
    const asks = () => ui!.calls.filter((c) => c.method === FILES).map(({ params: { page, asked } }) => ({ page, asked }))
    // Asked for by the user, as Retry is; failed, again.
    failing = true
    more()
    await ui.until(() => pane.text().includes('Listing its files failed: rate limited'), 'why it failed')
    failing = false
    more()
    await ui.until(() => names().length === 6, 'the next page among them')
    expect(asks()).toEqual([{ page: 0, asked: undefined }, { page: 1, asked: true }, { page: 1, asked: true }])
    expect(names()).toEqual(['app', 'a.ts', 'docs', 'x.md', 'src', 'b.ts'])
    expect([...document.querySelectorAll('.diffs-file__path')].map((p) => p.getAttribute('title'))).toEqual(['src/b.ts', 'docs/x.md', 'app/a.ts'])
    // A folder closed stays so as Files is left and shown again.
    document.querySelector<HTMLElement>('.diffs-folders__row')!.click()
    await ui.until(() => names()[1] === 'docs', 'app closed')
    await pane.click('Overview')
    await ui.until(() => !document.querySelector('.github-files'), 'Files left')
    await pane.click('Files')
    await ui.until(() => names().length > 0, 'Files again', 10_000)
    ;[...document.querySelectorAll<HTMLElement>('.diffs-folders__row')].at(-1)!.click()
    await ui.until(() => names().includes('app'), 'its next page again')
    expect(names()).not.toContain('a.ts')
  } finally {
    vi.restoreAllMocks()
  }
})

it("offers a pull request's files by intent with the setting on: what it does first, its files listed while it groups, then an outline", async () => {
  const head = 'a1f3c9e0000000000000000000000000000000ff'
  const detail: PrDetail = { ...pr(), head, checkList: [], reviews: [], comments: [] }
  const diff = ['diff --git a/src/app.ts b/src/app.ts', '--- a/src/app.ts', '+++ b/src/app.ts', '@@ -1,2 +1,3 @@', ' a', '-b', '+B', '+c'].join('\n')
  let answer!: (got: IntentsAnswer) => void
  const machine = fakeMachine({ threads: [thread(pr())], extensions: [{ name: 'github', version: '1.3.0' }], methods: {
    [PR]: () => ({ pr: detail, threads: [] }),
    [FILES]: (): FilesPage => ({ head, total: 1, additions: 2, deletions: 1, page: 0, files: [{ path: 'src/app.ts', additions: 2, deletions: 1, change: 'modified', url: `${URL}/files#diff-1` }], more: false }),
    [PATCHES]: (): PatchesAnswer => ({ files: [{ path: 'src/app.ts', patch: '@@ -1,2 +1,3 @@\n a\n-b\n+B\n+c' }] }),
    [INTENTS]: (params) => (params as { group?: boolean }).group ? new Promise<IntentsAnswer>((done) => { answer = done }) : { state: 'ungrouped', diff },
  } })
  ui = await mountUi({ extensions: [github], machines: [machine] })
  await ui.dispatch('app.settings.set', { key: 'diff.intents', value: 'outline' }, { machine: 'app' })
  const pane = await ui.render({ pane: { kind: PANE, params: { url: URL } }, thread: 't1' })
  await pane.click('Files')
  const rows = () => document.querySelectorAll('.github-files .diffs-file')
  await ui.until(() => rows().length === 1, 'its files listed, By file', 10_000)
  expect(pane.find('.intent-toggle')?.textContent).toBe('By fileBy intent')
  expect(ui.calls.some((c) => c.method === INTENTS)).toBe(false)
  await pane.click('By intent')
  await ui.until(() => Boolean(pane.find('.intents-intro')), 'what it does, said')
  expect(ui.calls.filter((c) => c.method === INTENTS).map((c) => c.params)).toEqual([{ url: URL, thread: 't1' }])
  await pane.click('Group by intent')
  await ui.until(() => pane.find('.intents-line')?.textContent === 'Grouping by intent…', 'grouping said')
  expect(ui.calls.filter((c) => c.method === INTENTS).map((c) => c.params)).toEqual([{ url: URL, thread: 't1' }, { url: URL, thread: 't1', group: true }])
  await ui.until(() => rows().length === 1, 'its files listed meanwhile', 10_000)
  answer({ state: 'grouped', diff, model: 'anthropic/claude-opus-4-5', cached: false, intents: [{ title: 'Capitalise B', why: 'It shouts now.', hunks: ['f0h0'] }] })
  await ui.until(() => Boolean(pane.find('.intent-outline')), 'the outline drawn')
  expect(pane.find('.intent-outline__title')?.textContent).toBe('Capitalise B')
  await ui.until(() => document.querySelectorAll('.intent-outline__diff .diffs-file').length === 1, 'its hunks drawn beside', 10_000)
  expect(document.querySelector('.intent-outline__diff .diffs-file__stat')?.textContent).toBe('+2 −1')
  // By file: the files again.
  await pane.click('By file')
  await ui.until(() => rows().length === 1 && !pane.find('.intent-outline'), 'the files again', 10_000)
})

it("shows on Home the pull requests failing checks and those ready to merge, each once; a row shows its thread with it beside", async () => {
  const ready = pr({ key: 'github.com/acme/app#8', url: 'https://github.com/acme/app/pull/8', number: 8, title: 'Ready one', checks: 'passing', failing: 0, review: 'approved', unresolved: 0 })
  const waiting = pr({ key: 'github.com/acme/app#9', number: 9, title: 'Waiting', checks: 'pending', review: 'required' })
  const older = testThread({ id: 't0', title: 'Older thread', activeAt: 1, facts: { github: { prs: [pr()] } } })
  const newer = testThread({ id: 't1', title: 'Mentions from extensions', activeAt: 2, facts: { github: { prs: [pr(), ready, waiting] } } })
  const machine = fakeMachine({ threads: [older, newer], methods: { 'action.run': () => null } })
  ui = await mountUi({ extensions: [github], machines: [machine] })
  const home = await ui.render({ slot: 'home.section' })
  const sections = [...home.container.querySelectorAll('.home-section')].map((s) => [
    s.querySelector('.home-section__title')?.textContent,
    [...s.querySelectorAll('.home-row')].map((r) => `${r.querySelector('.home-row__title')?.textContent} · ${r.querySelector('.home-row__detail')?.textContent}`),
  ])
  expect(sections).toEqual([
    ['Failing checks1', ['Mentions · Mentions from extensions']],
    ['Ready to merge1', ['Ready one · Mentions from extensions']],
  ])
  await home.click('Ready one')
  await ui.until(() => machine.calls.some((c) => c.method === 'action.run'), 'the pull request shown beside')
  expect(machine.calls.find((c) => c.method === 'action.run')?.params).toEqual({ id: 'pane.open', params: { thread: 't1', kind: 'pull-request', params: { url: 'https://github.com/acme/app/pull/8' } } })
  await home.unmount()
  // None failing or ready: nothing.
  await ui.unmount()
  ui = await mountUi({ extensions: [github], machines: [fakeMachine({ threads: [testThread({ facts: { github: { prs: [waiting] } } })] })] })
  expect((await ui.render({ slot: 'home.section' })).container.innerHTML).toBe('')
})

it("offers to archive a thread whose own pull request merged, beside its chip and in the pane; not with another open, nor once archived", async () => {
  const merged = pr({ state: 'merged', checks: 'passing', failing: 0, review: 'approved', unresolved: 0 })
  const done = testThread({ id: 't1', title: 'Mentions from extensions', facts: { github: { prs: [merged] } } })
  const detail: PrDetail = { ...merged, checkList: [], reviews: [], comments: [] }
  const machine = fakeMachine({ threads: [done], methods: { 'action.run': () => ({ notes: {} }), [PR]: () => ({ pr: detail, threads: [] }) } })
  ui = await mountUi({ extensions: [github], machines: [machine] })
  const chips = await ui.render({ slot: 'header.chips', thread: 't1' })
  await chips.click('Archive')
  await ui.until(() => machine.calls.some((c) => c.method === 'action.run'), 'archived')
  expect(machine.calls.find((c) => c.method === 'action.run')?.params).toEqual({ id: 'thread.archive', params: { thread: 't1' } })
  await chips.unmount()
  const pane = await ui.render({ pane: { kind: PANE, params: { url: URL } }, thread: 't1' })
  await ui.until(() => pane.text().includes('Archive this thread'), "the pane's Archive this thread")
  await pane.unmount()

  // Another of its pull requests still open, or archived already: not offered.
  expect((await drawn('header.chips', merged, pr({ key: 'github.com/acme/app#8', number: 8, at: 2 }))).html).not.toContain('github-offer')
  const archived = await ui.render({ slot: 'header.chips', thread: testThread({ id: 't2', archived: true, facts: { github: { prs: [merged] } } }) })
  expect(archived.container.innerHTML).not.toContain('github-offer')
  await archived.unmount()
})

it("doesn't offer to archive a thread for a pull request merged that isn't its own, nor one coordinating others", async () => {
  const merged = pr({ state: 'merged', checks: 'passing', failing: 0, review: 'approved', unresolved: 0 })
  const detail: PrDetail = { ...merged, checkList: [], reviews: [], comments: [] }
  const offered = async (lead: ReturnType<typeof testThread>, ...others: ReturnType<typeof testThread>[]) => {
    await ui?.unmount()
    ui = await mountUi({ extensions: [github], machines: [fakeMachine({ threads: [lead, ...others], methods: { [PR]: () => ({ pr: detail, threads: [] }) } })] })
    const chips = await ui.render({ slot: 'header.chips', thread: lead.id })
    const pane = await ui.render({ pane: { kind: PANE, params: { url: URL } }, thread: lead.id })
    await ui.until(() => pane.text().includes('Merged'), 'the pane')
    const got = { chip: chips.container.innerHTML.includes('github-offer'), pane: pane.text().includes('Archive this thread') }
    await chips.unmount(); await pane.unmount()
    return got
  }
  const none = { chip: false, pane: false }
  // Attached by hand, or by pr_attach (a lead following its lane's): someone else's work.
  expect(await offered(testThread({ id: 't1', facts: { github: { prs: [{ ...merged, how: 'hand' }] } } }))).toEqual(none)
  expect(await offered(testThread({ id: 't1', facts: { github: { prs: [{ ...merged, how: 'agent' }] } } }))).toEqual(none)
  // ...unless it's from the thread's own branch.
  const tree = { branch: 'superego/mentions' }
  expect(await offered(testThread({ id: 't1', facts: { worktrees: tree, github: { prs: [{ ...merged, how: 'agent', branch: 'superego/mentions' }] } } }))).toEqual({ chip: true, pane: true })
  // Its own, but with a child thread at work, or a Lead's: not done.
  const own = testThread({ id: 't1', facts: { github: { prs: [merged] } } })
  expect(await offered(own, testThread({ id: 'lane', parent: 't1' }))).toEqual(none)
  expect(await offered(own, testThread({ id: 'lane', parent: 't1', archived: true }))).toEqual({ chip: true, pane: true })
  expect(await offered(testThread({ id: 't1', profile: { name: 'lead', scope: 'app', dir: '/lead' }, facts: { github: { prs: [merged] } } }))).toEqual(none)
})

it("offers to ask the agent for a pull request for a pushed branch without one, where its chip would be", async () => {
  const pushed = testThread({ id: 't1', title: 'Mentions from extensions', facts: { github: { prs: [], pushed: 'superego/mentions' } } })
  const machine = fakeMachine({ threads: [pushed], methods: { 'action.run': () => ({}) } })
  ui = await mountUi({ extensions: [github], machines: [machine] })
  const chips = await ui.render({ slot: 'header.chips', thread: 't1' })
  expect(chips.text()).toBe('Open pull request')
  await chips.click('Open pull request')
  await ui.until(() => machine.calls.some((c) => c.method === 'action.run'), 'asked')
  expect(machine.calls.find((c) => c.method === 'action.run')?.params).toMatchObject({ id: 'thread.send', params: { thread: 't1', text: 'Open a pull request for this branch', whenBusy: 'followUp' } })
  await chips.unmount()
  // With one attached (its agent's `gh pr create`), not again.
  expect((await drawn('header.chips', pr())).text).not.toContain('Open pull request')
})
