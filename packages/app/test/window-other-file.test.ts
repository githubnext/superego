// @vitest-environment happy-dom
// A file the editor pane can't show: a video (known by its name, never read), a binary file and one too large (as
// reading them says) each say so; on this computer, Open and Reveal in Finder hand it to the app, which shows it in its
// own app or its folder. On another machine, or in a browser, there's nothing to hand it to.
import { afterEach, expect, it } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '../../sdk/src/testing.ts'

let ui: TestWindow | undefined
afterEach(async () => {
  await ui?.unmount()
  ui = undefined
  delete (window.superego as { web?: boolean } | undefined)?.web
})

const machine = (id = 'local') => fakeMachine({
  id,
  threads: [testThread({ id: 't1', cwd: '/work' })],
  methods: {
    'file.read': ({ path }: { path: string }) => {
      if (path === 'blob.bin') throw Object.assign(new Error('blob.bin is a binary file, not text'), { kind: 'binary' })
      if (path === 'huge.log') throw Object.assign(new Error('huge.log is larger than 16 MB'), { kind: 'too_large' })
      return { content: 'text' }
    },
    'file.watch': () => new Promise(() => {}),
  },
})
const opened = (path: string) => ({ kind: 'editor', params: { path } })
const shown = () => ui!.calls.filter((c) => c.machine === 'app' && /app\.(reveal|open)Path/.test(JSON.stringify(c)))

it('offers to open a video, a binary file and one too large in its own app, or reveal it, on this computer', async () => {
  ui = await mountUi({ machines: [machine()] })
  const video = await ui.render({ thread: 't1', pane: opened('demo/clip.mp4') })
  await ui.until(() => video.text().includes('clip.mp4'))
  expect(video.text()).toContain('Can’t be shown here')
  expect(ui.calls.some((c) => c.method === 'file.read')).toBe(false)
  await video.click('Open')
  await video.click(navigator.platform.startsWith('Mac') ? 'Reveal in Finder' : navigator.platform.startsWith('Win') ? 'Show in File Explorer' : 'Show in Folder')
  await ui.until(() => shown().length === 2)
  expect(JSON.stringify(shown())).toContain('"app.openPath"')
  expect(JSON.stringify(shown())).toContain('"app.revealPath"')
  expect(JSON.stringify(shown())).toContain('"path":"demo/clip.mp4","cwd":"/work"')

  const binary = await ui.render({ thread: 't1', pane: opened('blob.bin') })
  await ui.until(() => binary.text().includes('Can’t be shown here'))
  const huge = await ui.render({ thread: 't1', pane: opened('huge.log') })
  await ui.until(() => huge.text().includes('Too large to show here'))
  expect(huge.text()).toContain('Open')
})

it("says so without offering anything for another machine's file", async () => {
  ui = await mountUi({ machines: [machine('local'), machine('workbox')] })
  const video = await ui.render({ machine: 'workbox', thread: 't1', pane: opened('clip.mp4') })
  await ui.until(() => video.text().includes('Can’t be shown here'))
  expect(video.text()).not.toContain('Open')
  expect(video.text()).not.toContain('Reveal')
})
