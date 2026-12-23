// @vitest-environment happy-dom
// The window on this computer's own daemon, as it offers itself (no feature made up): an extension with a place to
// start, what's written to a start held and shown, and the start cancelled, taken back with its files, and forgotten.
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { defineDaemonExtension } from '@superegotools/daemon'
import type { ThreadInfo } from '@superegotools/protocol'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'
import { $, $$, box, VM } from './away-fakes.ts'

let ui: TestWindow | undefined, home: TestDaemon | undefined, dir: string | undefined
afterEach(async () => {
  await ui?.unmount()
  await home?.close()
  if (dir) await rm(dir, { recursive: true, force: true })
  ui = home = dir = undefined
})

const file = { name: 'wheel.png', mimeType: 'image/png', data: 'AAAA' }

it('shows what’s held for a start, and takes it back with its files once it’s cancelled', async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'farm-')))
  execFileSync('git', ['init', '-q', '-b', 'main', dir])
  execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'first'])
  home = await testDaemon({ extensions: [defineDaemonExtension({ name: 'vms', version: '1.0.0', api: '^5.96', setup(superego) {
    superego.place({
      id: 'vms', label: 'New VM', kind: VM, starting: 'Starting a VM', failed: 'Couldn’t start a VM',
      offer: () => true, describe: () => ({}), discard: async () => {},
      prepare: (_at, job) => new Promise((_done, fail) => job.signal.addEventListener('abort', () => fail(new Error('stopped')))),
    })
  } })] })
  const warned = vi.spyOn(console, 'warn')
  const start = await home.call<ThreadInfo>('thread.start', { cwd: dir, place: 'vms', prompt: 'Fix the wheel', requestId: 'w1' })
  ui = await mountUi({ window: true, machines: [home], select: { thread: start.id } })
  await ui.until(() => $('.held-message')?.textContent?.includes('Fix the wheel') === true, 'its first message')
  await home.call('thread.send', { thread: start.id, text: 'like this', attachments: [file], requestId: 'm1' })
  await ui.until(() => $$('.held-message').length === 2, 'what was written after it')
  expect(box()).not.toBeNull()
  // Past the moment what the window shows is gathered in: nothing it told was refused.
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(warned.mock.calls.filter(([said]) => String(said).startsWith('Telling'))).toEqual([])
  warned.mockRestore()

  await home.call('thread.archive', { thread: start.id })
  await ui.until(() => ($('.thread-draft textarea') as HTMLTextAreaElement | null)?.value === 'Fix the wheel\n\nlike this', 'back in its draft')
  expect($$('.thread-draft .attachment__name').map((el) => el.textContent)).toEqual(['wheel.png'])
  await ui.until(async () => !(await home!.call<ThreadInfo[]>('thread.list', { archived: true })).concat(await home!.call<ThreadInfo[]>('thread.list', {})).some((t) => t.id === start.id), 'forgotten')
})
