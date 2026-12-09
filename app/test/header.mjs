// The README's header and the site's link preview (run by `test/look.sh <dir> header`; site/shots.sh makes the images
// from it): threads in three projects in the sidebar (at work, waiting on you, done), the one shown
// building Hamster Farm's home page (a task's steps, a word and a code block, and at work on a follow-up) with the page in a
// Browser pane beside it, and the thread holding the focus. The window at
// 1440×760 (a link preview's shape), light and dark, into $SUPEREGO_SHOWCASE_OUT as header-light.png and header-dark.png. The turns are scripted (test/showcase/header.mjs); everything else is the app's own.
import { openApp } from './harness.mjs'
import { farmScene } from './showcase/header-scene.mjs'

await openApp({ name: 'header', timeout: 420_000 }, async (t) => {
  await t.resize(1440, 760)
  const scene = await farmScene(t)
  for (const theme of ['light', 'dark']) {
    await t.theme(theme)
    await scene.shot(`header-${theme}`)
  }
  scene.close()
})
