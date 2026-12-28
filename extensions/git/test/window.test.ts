// @vitest-environment happy-dom
// Changes in a window over a real daemon and a real repository: the files listed with their counts, a patch fetched
// only for the files shown (a lockfile folded until asked for), a file git doesn't track yet among them, Open from their
// rows, and the list looked at afresh as the thread moves on, keeping each file's place. Its header's @ puts the changes
// it shows in the composer, by their base (`@changes:staged`).
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Pane, ThreadInfo } from '@superegotools/protocol'
import { fakeMachine, mountUi, testDaemon, testThread, type TestDaemon, type TestWindow } from '@superegotools/sdk/testing'
import git from '../src/daemon.ts'
import gitUi from '../src/ui.tsx'
import { CHANGES, DIFF, PATCHES } from '../src/shared.ts'

let daemon: TestDaemon | undefined
let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; await daemon?.close(); daemon = undefined; vi.restoreAllMocks() })

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const row = (path: string) => $$('.diffs-file').find((r) => r.querySelector('.diffs-file__path')?.getAttribute('title') === path)

it("lists a folder's changes, fetches the patches of the files shown, opens a file, and keeps up as the thread moves on", { timeout: 60_000 }, async () => {
  daemon = await testDaemon({ extensions: [git] })
  const repo = join(daemon.dataDir, 'repo')
  await mkdir(join(repo, 'src'), { recursive: true })
  const run = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args])
  run('init', '-q', '-b', 'main')
  await writeFile(join(repo, 'src', 'app.ts'), 'a\nb\n')
  await writeFile(join(repo, 'pnpm-lock.yaml'), 'lock: 1\n')
  run('add', '.'); run('commit', '-qm', 'start')
  await writeFile(join(repo, 'src', 'app.ts'), 'a\nB\nc\n')
  await writeFile(join(repo, 'pnpm-lock.yaml'), 'lock: 2\n')
  await writeFile(join(repo, 'notes.md'), 'new\n')
  const thread = await daemon.thread(undefined, { cwd: repo })

  ui = await mountUi({ extensions: [gitUi], machines: [daemon] })
  const pane = await ui.render({ pane: { kind: 'diff', id: 'changes' }, thread: thread.id })
  await ui.until(() => $$('.diffs-file').length === 3, 'a row for each file', 20_000)
  expect(pane.text()).toContain('Uncommitted')
  expect(pane.text()).toContain('2 files · +2 −1 · 1 untracked')
  expect(row('src/app.ts')!.textContent).toContain('+2 −1')
  // Only the file shown is fetched; the lockfile, listed after it, is folded until asked for.
  await ui.until(() => ui!.calls.some((c) => c.method === PATCHES), 'the shown file fetched')
  expect(ui.calls.filter((c) => c.method === PATCHES).map((c) => c.params.files)).toEqual([[{ path: 'src/app.ts' }, { path: 'notes.md', untracked: true }, { path: 'pnpm-lock.yaml' }]])
  // The one git doesn't track yet: a row like the rest, after the source, counted once it's read.
  await ui.until(() => row('notes.md')?.textContent?.includes('+1 −0') ?? false, 'the untracked file read', 20_000)
  expect(row('notes.md')!.querySelector('.git-badge')!.textContent).toBe('Untracked')
  expect(row('src/app.ts')!.querySelector('.git-badge')).toBeNull()
  await ui.until(() => $$('diffs-container').some((d) => d.shadowRoot?.textContent?.includes('new')), 'its text drawn')
  expect($('.git-untracked')).toBeNull()
  const lock = row('pnpm-lock.yaml')!
  expect(lock.textContent).toContain('Lockfile · Show diff')
  expect(lock.hasAttribute('data-open')).toBe(false)
  expect(row('src/app.ts')!.hasAttribute('data-open')).toBe(true)
  lock.querySelector<HTMLButtonElement>('.diffs-file__show')!.click()
  await ui.until(() => row('pnpm-lock.yaml')?.hasAttribute('data-open') ?? false, 'the lockfile shown')

  // Open, from a file's row, tracked or not: beside the thread.
  const panes = async () => ((await daemon!.call<ThreadInfo[]>('thread.list')).find((t) => t.id === thread.id)!.panes ?? []) as Pane[]
  row('src/app.ts')!.querySelector<HTMLButtonElement>('.git-open')!.click()
  await ui.until(async () => (await panes()).some((p) => p.kind === 'editor' && (p.params as { path?: string })?.path === 'src/app.ts'), 'src/app.ts opened')
  row('notes.md')!.querySelector<HTMLButtonElement>('.git-open')!.click()
  await ui.until(async () => (await panes()).some((p) => (p.params as { path?: string })?.path === 'notes.md'), 'notes.md opened')

  // Committed meanwhile, and refreshed: the list looked at afresh, the file kept in its place, the lockfile still shown.
  run('add', 'src/app.ts'); run('commit', '-qm', 'app')
  await writeFile(join(repo, 'src', 'app.ts'), 'a\nB\nc\nd\n')
  await pane.click('Refresh')
  await ui.until(() => row('src/app.ts')?.textContent?.includes('+1 −0') ?? false, 'the list again')
  expect(row('pnpm-lock.yaml')!.hasAttribute('data-open')).toBe(true)
})

it('on Refresh, counts an untracked file again though it was folded for being large; opens a removed one still on disk', { timeout: 60_000 }, async () => {
  daemon = await testDaemon({ extensions: [git] })
  const repo = join(daemon.dataDir, 'repo')
  await mkdir(repo)
  const run = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args])
  run('init', '-q', '-b', 'main')
  await writeFile(join(repo, 'again.ts'), 'was\n')
  await writeFile(join(repo, 'gone.ts'), 'gone\n')
  run('add', '.'); run('commit', '-qm', 'start')
  run('rm', '-q', 'again.ts', 'gone.ts')
  await writeFile(join(repo, 'again.ts'), 'private\n')
  await writeFile(join(repo, 'big.ts'), 'line\n'.repeat(900))
  const thread = await daemon.thread(undefined, { cwd: repo })
  ui = await mountUi({ extensions: [gitUi], machines: [daemon] })
  const pane = await ui.render({ pane: { kind: 'diff', id: 'changes' }, thread: thread.id })
  await ui.until(() => row('big.ts')?.textContent?.includes('+900 −0') ?? false, 'the large one counted', 20_000)
  expect(row('big.ts')!.textContent).toContain('Large diff · Show diff')

  // The listing says the same as before: only its patch tells.
  await writeFile(join(repo, 'big.ts'), 'line\n'.repeat(10))
  await pane.click('Refresh')
  await ui.until(() => row('big.ts')?.textContent?.includes('+10 −0') ?? false, 'counted again')
  expect(row('big.ts')!.hasAttribute('data-open')).toBe(true)
  expect(row('big.ts')!.textContent).not.toContain('Large diff')

  expect(row('gone.ts')!.querySelector('.git-open, .git-badge')).toBeNull()
  expect($$('.diffs-file').length).toBe(3)
  expect(row('again.ts')!.querySelector('.git-badge')!.textContent).toBe('Still on disk')
  expect(row('again.ts')!.textContent).toContain('+0 −1')
  row('again.ts')!.querySelector<HTMLButtonElement>('.git-open')!.click()
  const panes = async () => ((await daemon!.call<ThreadInfo[]>('thread.list')).find((t) => t.id === thread.id)!.panes ?? []) as Pane[]
  await ui.until(async () => (await panes()).some((p) => p.kind === 'editor' && (p.params as { path?: string })?.path === 'again.ts'), 'again.ts opened')
})

it("puts the changes the pane shows in the composer from its header's @, by their base", async () => {
  daemon = await testDaemon({ model: 'echo', extensions: [git] })
  const repo = join(daemon.dataDir, 'repo')
  await mkdir(repo)
  const run = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args])
  run('init', '-q', '-b', 'main')
  await writeFile(join(repo, 'a.md'), 'a\n'); run('add', 'a.md'); run('commit', '-q', '-m', 'a')
  await writeFile(join(repo, 'a.md'), 'staged\n'); run('add', 'a.md')
  const thread = await daemon.thread(undefined, { title: 'Changes', cwd: repo })
  await daemon.dispatch('pane.open', { thread: thread.id, kind: CHANGES, params: { base: 'staged' } })

  ui = await mountUi({ window: true, extensions: [gitUi], machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => Boolean($('.panes__mention')), "the pane's @")
  expect($('.panes__mention')!.getAttribute('aria-label')).toBe('Add Staged changes to message')
  const box = () => $('.composer textarea') as HTMLTextAreaElement
  await ui.type('.composer textarea', 'Review')
  await ui.window!.click('.panes__mention')
  await ui.until(() => box().value === 'Review @changes:staged ', 'the mention put in')
})

it("from a machine whose git can't read untracked files, names them under the diffs; says why one couldn't be opened", async () => {
  const changes = { repo: true, base: 'uncommitted', ref: 'abc', files: [], additions: 0, deletions: 0, untracked: ['notes.md'], bases: [{ base: 'uncommitted' }] }
  const machine = fakeMachine({ methods: { [DIFF]: () => changes, 'pane.open': () => { throw new Error('The thread is archived.') } } as never })
  ui = await mountUi({ extensions: [gitUi], machines: [machine] })
  await ui.render({ pane: { kind: 'diff', id: 'changes' } })
  await ui.until(() => $$('.git-untracked__file').length === 1, 'the file not tracked')
  $$('.git-untracked__file')[0]!.click()
  await ui.until(() => Boolean($('.git-failed')), 'why it failed')
  expect($('.git-failed')!.textContent).toBe("Couldn't open notes.md: The thread is archived.")
})

it('lists the files by folder from Folders: over the diffs in a narrow pane, beside them in a wide one, kept only there', { timeout: 60_000 }, async () => {
  // happy-dom lays nothing out: how big the pane is is said here.
  let width = 524
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, width, 600))
  const paths = ['src/b/two.ts', 'src/a/one.ts', 'README.md', 'src/a/one.test.ts']
  const changes = { repo: true, base: 'uncommitted', ref: 'abc', files: paths.map((path) => ({ path, change: 'modified', additions: 1, deletions: 1 })), additions: 4, deletions: 4, untracked: ['src/a/new.ts'], bases: [{ base: 'uncommitted' }] }
  const machine = fakeMachine({ extensions: [{ name: 'git', version: '2.6.0' }], methods: {
    [DIFF]: () => changes,
    [PATCHES]: (params: { files: { path: string }[] }) => ({ patches: params.files.map(({ path }) => ({ patch: `@@ -1 +1 @@\n-${path}\n+${path}!`, ...(path.includes('new') ? { additions: 6 } : {}) })) }),
  } as never })
  ui = await mountUi({ extensions: [gitUi], machines: [machine] })
  let pane = await ui.render({ pane: { kind: 'diff', id: 'changes' } })
  await ui.until(() => $$('.diffs-file').length === 5, 'the files listed', 20_000)
  const toggle = () => $('.diffs-folders-toggle')!
  const listed = () => $$('.diffs-file__path').map((r) => r.getAttribute('title'))
  const names = () => $$('.diffs-folders__name').map((r) => r.textContent)
  const order = listed()
  const view = $('.diffs')
  // Closed until asked for, however many files.
  expect($('.diffs-folders')).toBeNull()
  expect(toggle().getAttribute('aria-pressed')).toBe('false')

  toggle().focus()
  toggle().click()
  await ui.until(() => Boolean($('.diffs-folders.is-picker')), 'the picker')
  expect(names()).toEqual(['src', 'a', 'new.ts', 'one.test.ts', 'one.ts', 'b', 'two.ts', 'README.md'])
  await ui.key('escape')
  await ui.until(() => !$('.diffs-folders'), 'closed by Escape')
  expect(document.activeElement).toBe(toggle())
  // A test picked: shown, its folded diff too, the picker closed; the diffs in their order, the same view of them.
  toggle().click()
  await ui.until(() => Boolean($('.diffs-folders')), 'the picker again')
  expect(row('src/a/one.test.ts')!.hasAttribute('data-open')).toBe(false)
  $$('.diffs-folders__row').find((r) => r.textContent!.includes('one.test.ts'))!.click()
  await ui.until(() => !$('.diffs-folders') && row('src/a/one.test.ts')!.hasAttribute('data-open'), 'the test shown')
  expect(document.activeElement).toBe($('.diffs'))
  expect(listed()).toEqual(order)
  expect($('.diffs')).toBe(view)

  // A folder closed stays so: the picker closed and opened, the pane drawn again, made wider.
  toggle().click()
  await ui.until(() => Boolean($('.diffs-folders')), 'the picker once more')
  $$('.diffs-folders__row').find((r) => r.getAttribute('aria-level') === '2' && r.textContent!.startsWith('a'))!.click()
  await ui.until(() => !names().includes('one.ts'), 'src/a closed')
  toggle().click()
  await ui.until(() => !$('.diffs-folders'), 'closed by Folders')
  toggle().click()
  await ui.until(() => Boolean($('.diffs-folders')), 'opened by it')
  expect(names()).toEqual(['src', 'a', 'b', 'two.ts', 'README.md'])
  await pane.unmount()
  width = 900
  pane = await ui.render({ pane: { kind: 'diff', id: 'changes' } })
  await ui.until(() => $$('.diffs-file').length === 5, 'the files listed again', 20_000)
  toggle().click()
  await ui.until(() => Boolean($('.diffs-folders:not(.is-picker)')), 'beside the diffs')
  expect(names()).toEqual(['src', 'a', 'b', 'two.ts', 'README.md'])
  toggle().click()
  await ui.until(() => !$('.diffs-folders'), 'closed')

  // Wide: closed still (the picker is nothing kept), then kept from pane to pane.
  await pane.unmount()
  width = 900
  pane = await ui.render({ pane: { kind: 'diff', id: 'wide' } })
  await ui.until(() => $$('.diffs-file').length === 5, 'the files listed in a wide pane', 20_000)
  expect($('.diffs-folders')).toBeNull()
  toggle().click()
  await ui.until(() => Boolean($('.diffs-folders:not(.is-picker)')), 'beside the diffs')
  $$('.diffs-folders__row').find((r) => r.textContent!.includes('README.md'))!.click()
  await ui.until(() => $('.diffs-folders__row[aria-selected="true"]')?.textContent?.includes('README.md') ?? false, 'the file gone to marked')
  await pane.unmount()
  pane = await ui.render({ pane: { kind: 'diff', id: 'other' } })
  await ui.until(() => Boolean($('.diffs-folders:not(.is-picker)')), 'kept', 20_000)
  await pane.unmount()
  width = 524
  await ui.render({ pane: { kind: 'diff', id: 'narrow' } })
  await ui.until(() => $$('.diffs-file').length === 5, 'the files listed in a narrow pane', 20_000)
  expect($('.diffs-folders')).toBeNull()
})

it('goes to a file picked while the patch of the one it was left at is still coming, and stays there', { timeout: 60_000 }, async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 900, 600))
  const lines = 200
  const patch = `@@ -1,${lines} +1,${lines} @@\n${Array.from({ length: lines }, (_, i) => `-was ${i}\n+is ${i}`).join('\n')}`
  const paths = ['a.ts', 'b.ts', 'c.ts', 'd.ts']
  const changes = { repo: true, base: 'uncommitted', ref: 'abc', files: paths.map((path) => ({ path, change: 'modified', additions: lines, deletions: lines })), additions: 800, deletions: 800, untracked: [], bases: [{ base: 'uncommitted' }] }
  let come = () => {}
  const coming = new Promise<void>((done) => { come = done })
  const thread = testThread({ id: 't1', title: 'one', cwd: '/w', panes: [{ id: 'changes', kind: 'diff' }] })
  const machine = fakeMachine({ features: ['pane-resume'], threads: [thread], extensions: [{ name: 'git', version: '2.6.0' }], methods: {
    [DIFF]: () => changes,
    [PATCHES]: async (params: { files: unknown[] }) => { await coming; return { patches: params.files.map(() => ({ patch })) } },
    'pane.resume': () => ({ changes: { anchor: { v: 1, path: 'c.ts', line: 150, side: 'new', text: 'is 149' }, version: 1, at: 1 } }),
    'pane.checkpoint': () => ({ taken: true, version: 2 }),
  } as never })
  ui = await mountUi({ extensions: [gitUi], machines: [machine] })
  await ui.render({ pane: { kind: 'diff', id: 'changes' }, thread: 't1' })
  await ui.until(() => $$('.diffs-file').length === 4 && ui!.calls.some((c) => c.method === 'pane.resume') && ui!.calls.some((c) => c.method === PATCHES), 'its patches asked for', 20_000)
  $('.diffs-folders-toggle')!.click()
  await ui.until(() => Boolean($('.diffs-folders')), 'its folders')
  $$('.diffs-folders__row').find((r) => r.textContent!.includes('b.ts'))!.click()
  come()
  await ui.until(() => $('.diffs')!.scrollTop > 0, 'gone to it, its diffs here')
  await new Promise((done) => setTimeout(done, 500))
  // b.ts is 400 lines down, the line it was left at some 1,100.
  expect($('.diffs')!.scrollTop).toBeLessThan(500 * 18)
  expect($('.diffs-folders__row[aria-selected="true"]')!.textContent).toContain('b.ts')
})

it('wraps long lines from Wrap lines in its header, remembered as the app\'s setting', { timeout: 60_000 }, async () => {
  const long = `${'word '.repeat(80)}end`
  const changes = { repo: true, base: 'uncommitted', ref: 'abc', files: [{ path: 'long.txt', change: 'modified', additions: 1, deletions: 1 }], additions: 1, deletions: 1, untracked: [], bases: [{ base: 'uncommitted' }] }
  const machine = fakeMachine({ methods: {
    [DIFF]: () => changes,
    [PATCHES]: () => ({ patches: [{ patch: `@@ -1 +1 @@\n-short\n+${long}` }] }),
  } as never })
  ui = await mountUi({ extensions: [gitUi], machines: [machine] })
  // The app's settings, failing to change once `failing`.
  let failing = false
  const dispatch = ui.registry.router.dispatch
  vi.spyOn(ui.registry.router, 'dispatch').mockImplementation((action, ...rest) => failing && action === 'app.settings.set' ? Promise.reject(new Error('The disk is full.')) : dispatch(action, ...rest))
  let pane = await ui.render({ pane: { kind: 'diff', id: 'changes' } })
  const box = () => pane.container.querySelector<HTMLInputElement>('.diffs-wrap input')
  const overflow = () => $('diffs-container')?.shadowRoot?.querySelector('pre')?.getAttribute('data-overflow')
  await ui.until(() => overflow() !== undefined && overflow() !== null, 'the diff drawn', 20_000)
  expect(pane.container.querySelector('.diffs-wrap')!.textContent).toBe('Wrap lines')
  expect(box()!.checked).toBe(false)
  expect(overflow()).toBe('scroll')
  box()!.click()
  await ui.until(() => overflow() === 'wrap', 'its lines wrapped')
  expect(box()!.checked).toBe(true)
  // Shown again: still wrapped, the app's setting.
  await pane.unmount()
  pane = await ui.render({ pane: { kind: 'diff', id: 'changes' } })
  await ui.until(() => overflow() === 'wrap', 'wrapped again')
  expect(box()!.checked).toBe(true)
  box()!.click()
  await ui.until(() => overflow() === 'scroll', 'unwrapped')

  // Failing, it's said under the header with the pane's other failures: not in the checkbox's label (where selecting
  // it would toggle it), nor in the item, which may be in the ··· by then.
  failing = true
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  box()!.click()
  await ui.until(() => Boolean(pane.container.querySelector('.git-failed')), 'the failure said')
  const failed = pane.container.querySelector('.git-failed')!
  expect(failed.textContent).toBe("Couldn't wrap lines: The disk is full.")
  expect(failed.getAttribute('role')).toBe('alert')
  expect(failed.closest('label, .pane-item, .pane-header')).toBeNull()
  expect(error).toHaveBeenCalledWith('diffs: wrapping lines failed:', expect.any(Error))
})
