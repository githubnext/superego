// `/reload` in a thread's composer, in the window drawn whole over a real daemon: the thread's profile loaded again on its
// machine (`profile.reload`, as `superego extension reload` asks), its UI half loaded again in the window, and the box
// saying so; a profile that doesn't load says why under the box. In Node, not happy-dom: there the daemon can't import the
// profile from its temporary folder. A DOM is there before React loads all the same (dom-now.ts, so first), or it
// wouldn't hear what's typed.
import '../../sdk/src/runner/dom-now.ts'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { entryOf } from '@superegotools/client/profile-ui'
import { defineUiExtension } from '../src/renderer/sdk-ui.ts'
import { setLoader } from '../src/renderer/profile-ui.ts'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const box = () => $('.composer textarea') as HTMLTextAreaElement

let dataDir: string
let daemon: TestDaemon
let ui: TestWindow | undefined
/** The UI halves the window loaded, by what their module says. */
let loaded: string[]
beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'superego-reload-'))
  daemon = await testDaemon({
    dataDir, profileName: 'helper', model: 'echo',
    profile: {
      'profile.ts': `export default { ui: ['./ui.ts'] }\n`,
      'ui.ts': `export default { name: 'first', setup() {} }\n`,
    },
  })
  loaded = []
  // No DOM to load modules from blob URLs: the entry's UI half, by its name in its module.
  setLoader(async (_profile, sources) => sources.entries.map((entry) => {
    const name = /name: '(\w+)'/.exec(sources.modules.get(entryOf(sources, entry))!.code)![1]!
    loaded.push(name)
    return defineUiExtension({ name: 'helper-ui', setup() {} })
  }))
})
afterEach(async () => { await ui?.unmount(); ui = undefined; await daemon.close(); await rm(dataDir, { recursive: true, force: true }) })

it("loads the thread's profile again, its UI too, and says so in the box", async () => {
  const thread = await daemon.thread(undefined, { title: 'Here' })
  ui = await mountUi({ window: true, machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => loaded.includes('first'), "the profile's UI")

  await writeFile(join(daemon.profileDir!, 'ui.ts'), `export default { name: 'second', setup() {} }\n`)
  await ui.type('.composer textarea', '/reload')
  await ui.key('enter')
  await ui.until(() => box().placeholder === 'Reloaded helper', 'said in the box')
  await ui.until(() => loaded.includes('second'), 'the UI loaded again')
  expect($('.composer__error')).toBeNull()
  const reloading = ui.calls.find((c) => c.method === 'action.run' && c.params.id === 'profile.reload')
  expect(reloading?.params.params).toEqual({ cwd: daemon.profileDir, name: 'helper' })
})

it("says why a profile doesn't load", async () => {
  const thread = await daemon.thread(undefined, { title: 'Broken' })
  ui = await mountUi({ window: true, machines: [daemon], select: { thread: thread.id } })
  await ui.until(() => $('.thread__title')?.textContent === 'Broken', 'the thread shown')

  await writeFile(join(daemon.profileDir!, 'profile.ts'), `export default { extends: 'user:nope' }\n`)
  await ui.type('.composer textarea', '/reload')
  await ui.key('enter')
  await ui.until(() => Boolean($('.composer__error')?.textContent), 'said under the box')
  expect($('.composer__error')!.textContent).toContain('nope')
  expect(box().placeholder).not.toContain('Reloaded')
})
