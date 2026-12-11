// A profile that extends another has the other's UI too, over a real daemon: the window fetches each half from its own
// profile's folder, so a thin profile on a shipped one keeps its panes (no symlink to the base's files).
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { entryOf } from '@superegotools/client/profile-ui'
import { defineUiExtension } from '../src/renderer/sdk-ui.ts'
import { setLoader } from '../src/renderer/profile-ui.ts'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'

let dataDir: string
let daemon: TestDaemon | undefined
let ui: TestWindow | undefined
afterEach(async () => {
  await ui?.unmount()
  await daemon?.close()
  ui = daemon = undefined
  await rm(dataDir, { recursive: true, force: true })
})

it("shows the pane of the profile it extends, its module fetched from that profile's folder", async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'superego-extends-ui-'))
  const base = join(dataDir, 'profiles', 'base')
  await mkdir(base, { recursive: true })
  await writeFile(join(base, 'profile.ts'), `import { defineProfile } from 'superego'\nexport default defineProfile({ ui: ['./board.ts'], panes: { 'base.board': 'The board' } })\n`)
  await writeFile(join(base, 'board.ts'), `export default { name: 'base-board', setup() {} }\n`)
  daemon = await testDaemon({
    dataDir, profileName: 'lead', model: 'echo',
    profile: {
      'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ extends: 'user:base', ui: ['./ui.ts'] })\n`,
      'ui.ts': `export default { name: 'lead-ui', setup() {} }\n`,
    },
  })
  const thread = await daemon.thread()
  // No DOM to load modules from blob URLs: each entry's UI half, as its module (by its name in it) would give it.
  const loaded: string[] = []
  setLoader(async (_profile, sources) => sources.entries.map((entry) => {
    const module = sources.modules.get(entryOf(sources, entry))!
    loaded.push(`${module.dir}:${module.path}`)
    return module.code.includes('base-board')
      ? defineUiExtension({ name: 'base-board', setup(superego) { superego.pane('base.board', { title: 'Board', component: () => 'The base board' }) } })
      : defineUiExtension({ name: 'lead-ui', setup() {} })
  }))
  ui = await mountUi({ machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => loaded.length === 2, "the profile's UI")
  expect(loaded).toEqual([`${base}:board.ts`, `${daemon.profileDir}:ui.ts`])
  const pane = await ui.render({ pane: { kind: 'base.board' }, thread: thread.id })
  expect(pane.text()).toContain('The base board')
})
