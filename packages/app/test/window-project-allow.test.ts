// @vitest-environment happy-dom
// A project profile allowed while the window is open (from the command line, say): the window hears it from the
// machine (PROFILES_ALLOWED), lists the project's profiles again and loads the one now allowed, so what it adds to its
// project (its mention sources) is there at once, without a thread of it shown or the window reloaded.
import { afterEach, expect, it } from 'vitest'
import { PROFILE_CHANGED, PROFILES_ALLOWED, type Json } from '@superegotools/protocol'
import { defineUiExtension } from '../src/renderer/sdk-ui.ts'
import { setLoader } from '../src/renderer/profile-ui.ts'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'

const root = '/src/shop'
const ref = { scope: 'project' as const, name: 'default', dir: `${root}/.superego/profiles/default` }

let ui: TestWindow
afterEach(async () => { await ui?.unmount() })

it("loads a project's profile as it's allowed, what it adds there at once", async () => {
  let allowed = false
  let offline = false
  const listed: unknown[] = []
  const machine = fakeMachine({
    threads: [testThread({ id: 't1', title: 'in the shop', profile: null, project: { root, name: 'shop' } })],
    values: { [PROFILES_ALLOWED]: [] },
    actions: [{ id: 'profile.list', title: 'List profiles' } as never],
    methods: {
      'profile.list': (params: { cwd: string }) => { listed.push(params.cwd); if (offline) throw new Error("offline"); return [{ ...ref, allowed }] },
      'profile.ui': () => ({ hash: 'h1', entries: [{ dir: ref.dir, path: './ui.ts' }] }),
      'profile.module': () => ({ path: 'ui.ts', code: 'export default {}' }),
    },
  })
  ui = await mountUi({ window: true, machines: [machine], select: { thread: 't1' } })
  // No DOM to load modules from blob URLs: the profile's UI half, as its module would give it.
  const loaded: string[] = []
  setLoader(async (profile) => {
    loaded.push(profile.dir)
    return [defineUiExtension({ name: 'shop', setup(superego) { superego.composer.mention({ kind: 'shop', title: 'Shop', list: () => [] }) } })]
  })
  await ui.until(() => listed.length > 0, "the project's profiles listed")
  // Not allowed yet: nothing of it runs.
  expect(loaded).toEqual([])
  const mentions = () => ui.registry.mentions.filter((m) => m.kind === 'shop').map((m) => m.owner.project?.root)
  expect(mentions()).toEqual([])
  // Allowed on the machine (as `superego profile allow` does), which says so: its mention source is its project's.
  allowed = true
  machine.setValue(PROFILES_ALLOWED, [{ dir: ref.dir, hash: 'h1' }] as Json)
  await ui.until(() => loaded.length > 0, "the project's profile loaded")
  await ui.until(() => mentions().length > 0, 'its mention source')
  expect(mentions()).toEqual([root])
  expect(loaded).toEqual([ref.dir])
  expect(listed.every((cwd) => cwd === root)).toBe(true)
  offline = true
  const count = listed.length
  machine.setValue(PROFILE_CHANGED, { dir: ref.dir, revision: 1 })
  await ui.until(() => listed.length > count, 'listing failed')
  expect(mentions()).toEqual([root])
  offline = allowed = false
  machine.setValue(PROFILE_CHANGED, { dir: ref.dir, revision: 2 })
  await ui.until(() => !mentions().length, 'expired development removed the project scope')
  allowed = true
  machine.setValue(PROFILE_CHANGED, { dir: ref.dir, revision: 3 })
  await ui.until(() => !!mentions().length, 'restored')
  allowed = false
  machine.setValue(PROFILES_ALLOWED, [])
  await ui.until(() => !mentions().length, 'revoked without a visible profile thread')
})
