// @vitest-environment happy-dom
// processes in the window: the chip saying the most pressing state (and less on a phone), the row's mark from the
// thread's facts, the pane's list (scope headings only once a folder's process is in it) and the selected one's output
// with its runs set apart, a failure seen once shown, a report's card, and what each offers by its kind: a server its
// Restart, a task its Stop while it runs and a quiet Run again once it's done.
import { afterEach, expect, it } from 'vitest'
import { defineUiExtension, keyLabel } from '@superegotools/app/ui'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import processes from '../src/ui.tsx'
import { LIST, OUTPUT, PANE, READ, REPORT, TROUBLE, type ProcessInfo } from '../src/shared.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

const now = Date.now()
const thread = testThread({ id: 't1', title: 'Fix the pane', cwd: '/dev/app', project: { root: '/dev/app', name: 'app' }, facts: { processes: { running: 1, starting: 0, failed: 1 } } })
const base = { owner: { thread: 't1' }, cwd: '/dev/app', grace: 5000, notify: 'exit', restart: 'never', keep: false, by: { thread: 't1' }, run: 1 } as const
const build: ProcessInfo = { ...base, kind: 'task', id: 'p_build', command: 'pnpm build', state: 'failed', exitCode: 2, startedAt: now - 9000, endedAt: now - 1000 }
const test: ProcessInfo = { ...base, kind: 'server', id: 'p_test', command: 'pnpm test --watch', state: 'running', pid: 42, startedAt: now - 31_000 }
const dev: ProcessInfo = { ...base, kind: 'server', id: 'p_dev', owner: { folder: '/dev/app' }, name: 'run', command: 'pnpm dev', ready: 'ready in', notify: 'failure', keep: true, by: { extension: 'run' }, state: 'running', startedAt: now - 60_000 }
const output = 'packages/app build$ tsc\n\u001b[31merror TS2322\u001b[0m: Type string\n\u001b[2m── exited with 2 after 8s ──\u001b[0m\n'

const machine = (list: ProcessInfo[]) => fakeMachine({
  threads: [thread], extensions: ['processes'],
  values: { [LIST]: { t1: list }, [OUTPUT]: { p_build: { end: output.length, start: 0 } } },
  methods: {
    [READ]: ({ id }: { id: string }) => ({ text: id === 'p_build' ? output : '', from: 0, end: id === 'p_build' ? output.length : 0, start: 0, first: 0 }),
    'processes.seen': () => null, 'processes.pickUrl': () => null, 'pane.open': () => null,
  },
})

it('keeps task failures on the row without overriding a running server in the header', async () => {
  ui = await mountUi({ extensions: [processes], machines: [machine([build, test])] })
  const chip = await ui.render({ slot: 'header.chips', thread: 't1' })
  await ui.until(() => chip.text() === 'Running', 'the chip')
  const mark = await ui.render({ slot: 'thread.badge', thread: 't1' })
  expect(mark.container.querySelector('.processes-badge.is-failed')).not.toBeNull()
})

it('lists them in the pane, the folder’s under its heading, and shows the selected one’s output', async () => {
  const fake = machine([build, test, dev])
  ui = await mountUi({ extensions: [processes], machines: [fake] })
  const pane = await ui.render({ pane: { kind: PANE, params: { id: 'p_build' } }, thread: 't1' })
  await ui.until(() => pane.text().includes('error TS2322'), 'its output')
  const headings = [...pane.container.querySelectorAll('.processes-group__title')].map((h) => h.textContent)
  expect(headings).toEqual(['This thread', 'app'])
  const rows = [...pane.container.querySelectorAll('.processes-row')]
  expect(rows.map((r) => r.querySelector('.processes-row__title')?.textContent)).toEqual(['pnpm build', 'pnpm test --watch', 'pnpm dev'])
  expect(rows[0]!.querySelector('.processes-row__state')?.textContent).toBe('Exited with 2 after 8s')
  expect(rows[2]!.querySelector('.processes-tag')?.textContent).toBe('run')
  // The runner's own lines set apart; colours kept.
  expect(pane.container.querySelector('.processes-own')?.textContent).toBe('── exited with 2 after 8s ──')
  expect(pane.container.querySelector('.processes-output span[style*="--superego-terminal-red"]')?.textContent).toBe('error TS2322')
  // Shown: its failure is seen.
  await ui.until(() => fake.calls.some((c) => c.method === 'action.run' && c.params.id === 'processes.seen'), 'seen')
})

it('keeps to one process’s list without headings, and draws a report as a card', async () => {
  ui = await mountUi({ extensions: [processes], machines: [machine([build])] })
  const chip = await ui.render({ slot: 'header.chips', thread: 't1' })
  const pane = await ui.render({ pane: { kind: PANE }, thread: 't1' })
  await ui.until(() => pane.text().includes('pnpm build'), 'the list')
  expect(chip.find('.processes-chip')).toBeNull()
  expect(pane.container.querySelector('.processes-group__title')).toBeNull()
  expect(ui.registry.entries.some((e) => e.kind === REPORT)).toBe(true)
})

it('says what went wrong in the pane: Processes’ own trouble, and an action that failed', async () => {
  const fake = fakeMachine({
    threads: [thread], extensions: ['processes'],
    values: { [LIST]: { t1: [test] }, [TROUBLE]: "couldn't save its processes: EACCES" },
    methods: {
      [READ]: () => ({ text: '', from: 0, end: 0, start: 0, first: 0 }),
      'processes.stop': () => { throw new Error('No process p_test.') },
      'processes.dismiss': () => null,
    },
  })
  ui = await mountUi({ extensions: [processes], machines: [fake] })
  const pane = await ui.render({ pane: { kind: PANE }, thread: 't1' })
  await ui.until(() => pane.text().includes("couldn't save its processes: EACCES"), 'the trouble')
  const stop = [...pane.container.querySelectorAll('button')].find((b) => b.textContent === 'Stop')!
  stop.click()
  await ui.until(() => pane.text().includes('Couldn’t stop it: No process p_test.'), 'the failure')
  const dismiss = pane.container.querySelector<HTMLButtonElement>('.processes-problem button[aria-label="Dismiss"]')!
  dismiss.click()
  await ui.until(() => fake.calls.some((c) => c.method === 'action.run' && c.params.id === 'processes.dismiss'), 'dismissed')
})

it('shows where a server serves, opening it in the Browser, and suggests its page for the mat', async () => {
  const fake = machine([{ ...test, id: 'p_web', command: 'pnpm dev', url: 'http://localhost:5173/' }])
  const browser = defineUiExtension({ name: 'web', setup(superego) { superego.pane('web.page', { title: 'Page', component: () => null, urls: true }) } })
  ui = await mountUi({ extensions: [processes, browser], machines: [fake] })
  const pane = await ui.render({ pane: { kind: PANE }, thread: 't1' })
  await ui.until(() => pane.find('.processes-url__address')?.textContent === 'localhost:5173', 'the address')
  await pane.click('Open in Browser')
  await ui.until(() => fake.calls.some((c) => c.params?.id === 'pane.open'), 'opened')
  expect(fake.calls.find((c) => c.params?.id === 'pane.open')!.params.params).toEqual({ thread: 't1', kind: 'web.page', params: { url: 'http://localhost:5173/' } })
  const [suggest] = ui.registry.paneSuggestions.filter((s) => s.owner.extension === 'processes')
  expect(suggest!.order).toBe(20)
})

it('offers which of several servers to open, and opens the one that is', async () => {
  const urls = ['http://localhost:5173/', 'http://127.0.0.1:8000/']
  const fake = machine([{ ...test, id: 'p_web', command: 'composer dev', urls, url: urls[1]! }])
  const browser = defineUiExtension({ name: 'web', setup(superego) { superego.pane('web.page', { title: 'Page', component: () => null, urls: true }) } })
  ui = await mountUi({ extensions: [processes, browser], machines: [fake] })
  const pane = await ui.render({ pane: { kind: PANE }, thread: 't1' })
  await ui.until(() => Boolean(pane.find('.processes-url select')), 'the addresses')
  const select = pane.find('.processes-url select') as HTMLSelectElement
  expect([...select.options].map((o) => o.value)).toEqual(urls)
  expect(select.value).toBe(urls[1])
  const ran = (id: string) => fake.calls.find((c) => c.method === 'action.run' && c.params.id === id)?.params.params
  await pane.click('Open in Browser')
  await ui.until(() => Boolean(ran('pane.open')), 'opened')
  expect(ran('pane.open')).toMatchObject({ params: { url: urls[1] } })
  select.value = urls[0]!
  select.dispatchEvent(new Event('change', { bubbles: true }))
  await ui.until(() => Boolean(ran('processes.pickUrl')), 'picked')
  expect(ran('processes.pickUrl')).toEqual({ id: 'p_web', url: urls[0] })
})

it('offers by its kind: a server Stop and Restart, a running task only Stop, a finished task a quiet Run again', async () => {
  const running: ProcessInfo = { ...build, id: 'p_run', command: 'pnpm release', state: 'running', exitCode: undefined, endedAt: undefined }
  const done: ProcessInfo = { ...build, id: 'p_done', command: 'pnpm release', state: 'exited', exitCode: 0 }
  const died: ProcessInfo = { ...test, id: 'p_died', state: 'failed', exitCode: 1, endedAt: now - 1000 }
  const fake = machine([test, running, done, died, build])
  ui = await mountUi({ extensions: [processes], machines: [fake] })
  const buttons = async (id: string) => {
    const pane = await ui!.render({ pane: { kind: PANE, params: { id } }, thread: 't1' })
    await ui!.until(() => Boolean(pane.find('.processes-bar__buttons')), 'its bar')
    const bar = [...pane.container.querySelectorAll('.processes-bar__buttons button')].map((b) => `${b.textContent}${b.className.includes('--ghost') ? ' (quiet)' : ''}`)
    const row = pane.container.querySelector(`.processes-row.is-selected .processes-row__actions`)
    const icons = [...row!.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))
    await pane.unmount()
    return { bar, icons }
  }
  expect(await buttons('p_test')).toEqual({ bar: ['Restart', 'Stop'], icons: ['Restart', 'Stop'] })
  expect(await buttons('p_died')).toEqual({ bar: ['Restart', 'Remove'], icons: ['Restart', 'Remove'] })
  expect(await buttons('p_run')).toEqual({ bar: ['Stop'], icons: ['Stop'] })
  expect(await buttons('p_done')).toEqual({ bar: ['Run again (quiet)', 'Remove'], icons: ['Run again', 'Remove'] })
  expect(await buttons('p_build')).toEqual({ bar: ['Run again (quiet)', 'Remove'], icons: ['Run again', 'Remove'] })
  // Only the two servers count or offer actions in the header.
  const chip = await ui.render({ slot: 'header.chips', thread: 't1' })
  await ui.until(() => chip.text().includes('Failed'), 'the chip')
  await chip.click('Failed · 2')
  await ui.until(() => document.body.textContent!.includes('Restart pnpm test --watch'), 'its menu')
  const items = [...document.querySelectorAll('.superego-menu__item')].map((i) => i.textContent)
  expect(items).toEqual(['Show processes', 'Restart pnpm test --watch', 'Restart pnpm test --watch'])
})

it('offers one with its own restart action by that action: its keys in the chip’s menu and the pane, run with the thread', async () => {
  const run: ProcessInfo = { ...dev, state: 'failed', exitCode: 1, endedAt: now - 1000, restartAction: 'run.restart' }
  const fake = fakeMachine({
    threads: [thread], extensions: ['processes'],
    values: { [LIST]: { t1: [run] } },
    actions: [{ id: 'run.restart', title: 'Restart the dev command', runs: 'machine', expose: ['ui', 'cli'], keys: 'ctrl+r', thread: true }],
    methods: { [READ]: () => ({ text: '', from: 0, end: 0, start: 0, first: 0 }), 'run.restart': () => null, 'processes.seen': () => null },
  })
  // Selected: its keys run on its machine.
  ui = await mountUi({ extensions: [processes], machines: [fake], select: { thread: 't1' } })
  const ran = () => fake.calls.filter((c) => c.method === 'action.run' && c.params.id === 'run.restart').map((c) => c.params.params)
  const chip = await ui.render({ slot: 'header.chips', thread: 't1' })
  await ui.until(() => chip.text().includes('Failed'), 'the chip')
  await chip.click('Failed')
  await ui.until(() => document.body.textContent!.includes('Restart pnpm dev'), 'its menu')
  const item = [...document.querySelectorAll('.superego-menu__item')].find((i) => i.textContent!.startsWith('Restart pnpm dev'))!
  expect(item.querySelector('.superego-menu__hint')?.textContent).toBe(keyLabel('ctrl+r'))
  ;(item as HTMLElement).click()
  await ui.until(() => ran().length === 1, 'run.restart from the menu')
  expect(ran()[0]).toEqual({ thread: 't1' })
  // The pane's Restart, in its bar and its row: the same.
  const pane = await ui.render({ pane: { kind: PANE }, thread: 't1' })
  await ui.until(() => Boolean(pane.find('.processes-bar__buttons')), 'its bar')
  expect(pane.container.querySelector('.processes-row__actions button[aria-label="Restart"]')).not.toBeNull()
  await pane.click('Restart')
  await ui.until(() => ran().length === 2, 'run.restart from the pane')
  expect(fake.calls.some((c) => c.params?.id === 'processes.restart')).toBe(false)
  await pane.unmount()
})

it('restarts one by Processes when its own restart action isn’t on the machine', async () => {
  const fake = fakeMachine({
    threads: [thread], extensions: ['processes'],
    values: { [LIST]: { t1: [{ ...dev, restartAction: 'run.restart' }] } },
    methods: { [READ]: () => ({ text: '', from: 0, end: 0, start: 0, first: 0 }), 'processes.restart': () => null },
  })
  ui = await mountUi({ extensions: [processes], machines: [fake], select: { thread: 't1' } })
  const pane = await ui.render({ pane: { kind: PANE }, thread: 't1' })
  await ui.until(() => Boolean(pane.find('.processes-bar__buttons')), 'its bar')
  await pane.click('Restart')
  await ui.until(() => fake.calls.some((c) => c.params?.id === 'processes.restart'), 'processes.restart')
  expect(fake.calls.find((c) => c.params?.id === 'processes.restart')!.params.params).toEqual({ id: 'p_dev' })
})

it('restarts one by Processes when its restart action isn’t its own extension’s: no keys shown, nothing else run', async () => {
  // Kept before restart actions were checked: a thread's process naming another's action.
  const theirs: ProcessInfo = { ...dev, by: { thread: 't1' }, restartAction: 'thread.archive' }
  const fake = fakeMachine({
    threads: [thread], extensions: ['processes'],
    values: { [LIST]: { t1: [theirs] } },
    actions: [{ id: 'thread.archive', title: 'Archive', runs: 'machine', expose: ['ui', 'cli'], keys: 'ctrl+r', thread: true }],
    methods: { [READ]: () => ({ text: '', from: 0, end: 0, start: 0, first: 0 }), 'processes.restart': () => null, 'thread.archive': () => null },
  })
  ui = await mountUi({ extensions: [processes], machines: [fake], select: { thread: 't1' } })
  const pane = await ui.render({ pane: { kind: PANE }, thread: 't1' })
  await ui.until(() => Boolean(pane.find('.processes-bar__buttons')), 'its bar')
  await pane.click('Restart')
  await ui.until(() => fake.calls.some((c) => c.params?.id === 'processes.restart'), 'processes.restart')
  expect(fake.calls.some((c) => c.params?.id === 'thread.archive')).toBe(false)
  expect(document.body.textContent).not.toContain(keyLabel('ctrl+r'))
})

it('draws a process_* call as one folded line: the process, how it stands, a failure’s last line', async () => {
  ui = await mountUi({ extensions: [processes], machines: [machine([])] })
  const output = 'p_build build (task): failed: exited with 2 after 8s\nerror TS2322: Type string'
  const failed = await ui.render({ tool: { name: 'process_wait', arguments: { id: 'p_build', for: 'exit', timeout: 60 },
    result: { text: output, isError: false, details: { id: 'p_build', title: 'build', state: 'exited with 2 after 8s', failed: true, last: 'error TS2322: Type string' } } } })
  const row = failed.find('details.step') as HTMLDetailsElement
  expect(row.open).toBe(false)
  expect(row.querySelector('.row__arg')!.textContent).toBe('build')
  expect(row.querySelector('.row__meta')!.textContent).toBe('exited with 2 after 8s · error TS2322: Type string')
  expect(row.querySelector('.processes-said__last')!.textContent).toBe(' · error TS2322: Type string')
  const dev = await ui.render({ tool: { name: 'process_start', arguments: { command: 'pnpm dev', ready: 'ready in' },
    result: { text: 'p_dev (server): running', isError: false, details: { id: 'p_dev', title: 'pnpm dev', state: 'ready on :5173', failed: false } } } })
  expect(dev.find('.row__meta')!.textContent).toBe('ready on :5173')
  // One from before calls said: its arguments, as before.
  const old = await ui.render({ tool: { name: 'process_logs', arguments: { id: 'dev' }, result: { text: 'p_dev', isError: false } } })
  expect(old.find('.row__arg')!.textContent).toBe('dev')
  expect(old.find('.row__meta')).toBeNull()
})
