// @vitest-environment happy-dom
// Changes in a window over a real daemon: its header's @ puts the changes it shows in the composer, by their base
// (`@changes:staged`).
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '@superego/sdk/testing'
import gitDaemon from '../src/daemon.ts'
import git from '../src/ui.tsx'
import { CHANGES } from '../src/shared.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)

let daemon: TestDaemon | undefined
let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; await daemon?.close(); daemon = undefined })

it("puts the changes the pane shows in the composer from its header's @, by their base", async () => {
  daemon = await testDaemon({ model: 'echo', extensions: [gitDaemon] })
  const repo = join(daemon.dataDir, 'repo')
  await mkdir(repo)
  const run = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args])
  run('init', '-q', '-b', 'main')
  await writeFile(join(repo, 'a.md'), 'a\n'); run('add', 'a.md'); run('commit', '-q', '-m', 'a')
  await writeFile(join(repo, 'a.md'), 'staged\n'); run('add', 'a.md')
  const thread = await daemon.thread(undefined, { title: 'Changes', cwd: repo })
  await daemon.dispatch('pane.open', { thread: thread.id, kind: CHANGES, params: { base: 'staged' } })

  ui = await mountUi({ window: true, extensions: [git], machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => Boolean($('.panes__mention')), "the pane's @")
  expect($('.panes__mention')!.getAttribute('aria-label')).toBe('Add Staged changes to message')
  const box = () => $('.composer textarea') as HTMLTextAreaElement
  await ui.type('.composer textarea', 'Review')
  await ui.window!.click('.panes__mention')
  await ui.until(() => box().value === 'Review @changes:staged ', 'the mention put in')
})
