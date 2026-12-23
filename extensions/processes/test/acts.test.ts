// @vitest-environment happy-dom
// The Processes pane read and acted in (pane-acts): a read lists what it shows (each process's id, kind, whose and
// state, the one selected, its output following or not) but not the output (process_logs'); `select` shows another,
// as the agent's (pane.update by the agent), marked, with Back to the one before; `follow` scrolls its output to the end;
// an id it doesn't list is refused, saying which it does. The user's click takes it over. And the kind against the
// conformance fixtures.
import { afterEach, expect, it } from 'vitest'
import { askPane, checkPaneKind, fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import type { Pane } from '@superegotools/protocol'
import processes from '../src/ui.tsx'
import { about, LIST, OUTPUT, PANE, READ, type ProcessInfo } from '../src/shared.ts'

let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined })

const now = Date.now()
const base = { owner: { thread: 't1' }, cwd: '/dev/app', grace: 5000, notify: 'exit', restart: 'never', keep: false, by: { thread: 't1' }, run: 1 } as const
const build: ProcessInfo = { ...base, kind: 'task', id: 'p_build', command: 'pnpm build', state: 'failed', exitCode: 2, startedAt: now - 9000, endedAt: now - 1000 }
const dev: ProcessInfo = { ...base, kind: 'server', id: 'p_dev', owner: { folder: '/dev/app' }, name: 'dev', command: 'pnpm dev', state: 'running', url: 'http://localhost:5173/', startedAt: now - 60_000 }
const out: Record<string, string> = { p_build: 'tsc\nerror TS2322\n', p_dev: Array.from({ length: 60 }, (_, i) => `ready ${i}`).join('\n') + '\n' }

function machine() {
  let panes: Pane[] = [{ id: 'pr1', kind: PANE, params: { id: 'p_build' } }]
  const thread = () => testThread({ id: 't1', title: 'Fix the build', cwd: '/dev/app', project: { root: '/dev/app', name: 'app' }, panes })
  const fake = fakeMachine({
    threads: [thread()], extensions: ['processes'],
    values: { [LIST]: { t1: [build, dev] }, [OUTPUT]: { p_build: { end: out.p_build!.length, start: 0 }, p_dev: { end: out.p_dev!.length, start: 0 } } },
    methods: {
      [READ]: ({ id }: { id: string }) => ({ text: out[id] ?? '', from: 0, end: out[id]?.length ?? 0, start: 0, first: 0 }),
      'processes.seen': () => null, 'pane.focus': () => null, 'thread.watch': () => new Promise(() => {}),
      'pane.update': (params: { pane: string; params: { id: string }; by?: 'agent' }) => {
        panes = panes.map((p) => p.id === params.pane ? { ...p, params: params.params, ...(params.by ? { by: params.by } : {}) } : p)
        fake.setThreads([thread()])
        return null
      },
    },
  })
  return fake
}
const $ = (selector: string) => document.querySelector<HTMLElement>(`[data-column="pr1"] ${selector}`)

it('reads what it lists, selects and follows one as the agent asks (marked, Back), and refuses an id it lacks', async () => {
  const fake = machine()
  ui = await mountUi({ window: true, extensions: [processes], machines: [fake], select: { thread: 't1' } })
  await ui.until(() => Boolean($('.processes-output')?.textContent?.includes('error TS2322')), 'the build output')
  const ask = (act: string, args?: Record<string, string>) => askPane(ui!, { thread: 't1', pane: 'pr1', act, ...(args ? { args } : {}) })

  const read = await ask('read')
  expect(read).toMatchObject({ ok: true })
  expect(read?.ok && read.text).toBe([
    "Pane pr1 (processes): 2 processes, this thread's and its folder's.",
    "- p_build (pnpm build), a task, this thread's: exited with 2 after 8s (selected)",
    "- p_dev (dev), a server, the folder's: ready on :5173",
    'Selected: p_build (pnpm build), its output below: 2 lines shown, following its end.',
    "What they print isn't given here: process_logs { id } reads it.",
  ].join('\n'))

  expect(await ask('select', { id: 'p_dev' })).toMatchObject({ ok: true, text: 'Showing process p_dev (dev): ready on :5173, in pane pr1, selected and marked, its output below; the keyboard stays where it was.' })
  expect(fake.calls.find((c) => c.method === 'action.run' && c.params.id === 'pane.update')?.params.params).toEqual({ thread: 't1', pane: 'pr1', params: { id: 'p_dev' }, by: 'agent' })
  await ui.until(() => Boolean($('.processes-row.is-marked.is-selected[data-process="p_dev"]')), 'dev selected and marked')
  expect($('.pane-moved')?.textContent).toContain('Shown by the agent: dev')

  expect(await ask('follow')).toMatchObject({ ok: true, text: "Following process p_dev (dev)'s output in pane pr1: at its end (60 lines shown), following it as it grows; the keyboard stays where it was." })
  expect(await ask('select', { id: 'p_gone' })).toMatchObject({ ok: false, refused: 'invalid', message: 'Pane pr1 lists no process p_gone: it lists p_build (pnpm build), p_dev (dev).' })
  await ui.until(() => Boolean($('.pane-moved.is-error')), 'the refusal said in the pane')
  $('.pane-moved__close')!.click()

  // Back: the one it showed before.
  expect(await ask('select', { id: 'p_build' })).toMatchObject({ ok: true })
  await ui.until(() => Boolean($('.processes-row.is-marked[data-process="p_build"]')), 'build marked')
  $('.pane-moved__back')!.click()
  await ui.until(() => Boolean($('.processes-row.is-selected[data-process="p_dev"]')) && !$('.pane-moved') && !$('.is-marked'), 'dev again, by the user')
  expect(fake.calls.filter((c) => c.method === 'action.run' && c.params.id === 'pane.update').at(-1)?.params.params).toEqual({ thread: 't1', pane: 'pr1', params: { id: 'p_dev' } })

  // The user's click in it takes it over.
  expect(await ask('follow', { id: 'p_build' })).toMatchObject({ ok: true })
  await ui.until(() => Boolean($('.pane-moved')), 'the note')
  $('.processes-list')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  await ui.until(() => !$('.pane-moved') && !$('.is-marked'), 'left to the user')
})

it('conforms: declares what it does, and does it', async () => {
  ui = await mountUi({ window: true, extensions: [processes], machines: [machine()], select: { thread: 't1' } })
  await ui.until(() => Boolean($('.processes-output')), 'the pane')
  expect(await checkPaneKind(ui, { about, kind: PANE, thread: 't1', pane: 'pr1', args: { select: { id: 'p_dev' }, follow: {} } })).toEqual([])
})
