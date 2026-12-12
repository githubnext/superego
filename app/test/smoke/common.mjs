// What smoke's areas share: the sidebar's rows, its notices, a folder made a project, a pane's web page, and a restart
// onto new code.
import { clipboard, webContents } from 'electron'
import { writeBuild } from '../../../packages/daemon/src/build.ts'
import { openConversation } from '../harness.mjs'

export const home = process.env.SUPEREGO_HOME

/** The page in a pane's web view (a Browser pane's: a web page's, an artifact's) whose address starts with `prefix`. */
export const pageAt = (prefix) => webContents.getAllWebContents().find((c) => !c.isDestroyed() && c.getURL().startsWith(prefix))

/** A click into a pane's web page, at `x`, `y` in it. A hidden window's view never has the system's focus: the click's, as it comes. */
export function clickInto(t, page, { x = 200, y = 200 } = {}) {
  for (const type of ['mouseDown', 'mouseUp']) page.sendInputEvent({ type, button: 'left', clickCount: 1, x, y })
  if (!t.win().isVisible()) page.emit('focus')
}
/** An extra file in the build: the daemon's code on disk changed, as an update would change it. */
export const STRAY = new URL('../../out/main/zz-smoke-restart.js', import.meta.url).pathname
const MAIN = new URL('../../out/main', import.meta.url).pathname
/** The build changed by `change` (STRAY added or taken away), its build written in again, as building writes it. */
export const rebuilt = (change) => () => { change(); writeBuild(MAIN) }

/**
 * A folder made a project on `machine` (this computer unless given): the sidebar lists the threads in it (one outside
 * any project is Superego's, not listed there yet).
 */
export const asProject = (t, path, machine) => t.call('action.run', { id: 'project.create', params: { path } }, machine)

/**
 * The sidebar's line of the thread titled `text` (an expression): one titled so, else one whose title has it; else the
 * project row whose conversation is titled so (the row is its conversation's). Never a project's row by its name, nor
 * another list's.
 */
export const row = (text) => `(() => {
  const lines = [...document.querySelectorAll('.app__sidebar .psb-other')]
  const title = (li) => li.querySelector('.psb-other__title')?.textContent ?? ''
  return lines.find((li) => title(li) === ${JSON.stringify(text)}) ?? lines.find((li) => title(li).includes(${JSON.stringify(text)}))
    ?? [...document.querySelectorAll('.app__sidebar .psb-row')].find((li) => li.querySelector('.psb-row__work')?.textContent === ${JSON.stringify(text)})
})()`

/** The sidebar open (its rows), or collapsed (its column of projects): expressions. */
/**
 * The title bar's Copy ref clicked, and what it put on the clipboard once it says it did: as a window in front (a hidden
 * one's page has no focus, and the clipboard refuses it), the debugger let go after for the profile area's own.
 */
export async function copyRef(t) {
  clipboard.writeText('')
  await t.emulateFocus()
  try {
    await t.mouse('.titlebar__title .thread__copy-ref')
    await t.until(`Boolean(document.querySelector('.titlebar__title .thread__copy-ref.is-copied'))`, 'Copy ref: a check once copied')
  } finally {
    t.contents().debugger.detach()
  }
  return clipboard.readText()
}

export const sidebarOpen = `Boolean(document.querySelector('.app__sidebar .psb'))`
export const sidebarCollapsed = `Boolean(document.querySelector('.app__sidebar .psb-col'))`

/** Show the thread whose row has `text`, once it's listed: a project's conversation from its page's first line. */
export async function openRow(t, text) {
  await t.until(`Boolean(${row(text)})`, `"${text}" in the sidebar`)
  const project = await t.run(`${row(text)}.classList.contains('psb-row') ? ${row(text)}.dataset.project : null`)
  if (project) return openConversation(t, project)
  await t.run(`${row(text)}.click()`)
}

/** The notice of `kind` (`restart`, `build`, `update`, `auth`, `layout`, `revoked-ui`) at the sidebar's foot: its card's selector. */
export const notice = (kind) => `.psb-foot__notices .${kind}-notice`

/** At the sidebar's foot, the notice of `kind` (see `notice`), all it says; put off (a restart's), reviewed again. */
export async function openNotice(t, kind, label) {
  await t.until(`Boolean(document.querySelector('${notice(kind)}'))`, `${label} at the sidebar's foot`)
  if (await t.run(`Boolean(document.querySelector('${notice(kind)}.is-deferred'))`)) await t.click(`${notice(kind)} button`)
  await t.until(`Boolean(document.querySelector('${notice(kind)}:not(.is-deferred)'))`, `${label}, in full`)
}

/**
 * New daemon code on disk (`change` makes it) shows "Restart required"; restarting brings up a daemon of that build, with
 * the threads still there. `atRest`: before restarting, collapse the sidebar, and open it again: the notice is still there.
 */
export async function restartOntoNewCode(t, change, { atRest = false } = {}) {
  const before = await t.run(`window.superego.machines().then((list) => list.find((m) => m.id === 'local'))`)
  change()
  await t.until(`Boolean(document.querySelector('${notice('restart')}'))`, "restart required shown at the sidebar's foot")
  if (atRest) {
    // The sidebar collapses with the notice up (it doesn't hold it open: a dot on ⚙ says it's there), and comes back
    // with it there still.
    t.key('/')
    await t.until(`${sidebarCollapsed} && Boolean(document.querySelector('.psb-col__notices .restart-notice'))`, 'collapsed with the restart notice up')
    t.key('/')
    await t.until(`Boolean(document.querySelector('${notice('restart')}'))`, 'shown again, the notice there')
  }
  await openNotice(t, 'restart', 'restart required')
  await t.until(`document.querySelector('${notice('restart')}')?.textContent.includes('Restart required')`, 'restart required, in full')
  await t.click(`${notice('restart')} button`, 'Restart now')
  // Done once this computer is connected again, to a daemon of the new build: the notice goes as the old daemon does,
  // before the new one listens (seconds on a busy machine; a daemon may take two minutes to start).
  await t.until(`window.superego.machines().then((list) => {
    const local = list.find((m) => m.id === 'local')
    return local?.state === 'connected' && local.version?.build !== ${JSON.stringify(before.version?.build)} && !document.querySelector('.restart-notice')
  })`, 'restart done', 120_000)
  if (atRest) await t.until(`Boolean(document.querySelector('.app__sidebar .psb-project'))`, 'the projects after the restart')
  const after = await t.run(`window.superego.call('local', 'hello', { client: 'smoke', version: 2 })`)
  if (after.machine.id !== before.machine.id || !(await t.call('thread.list')).length) t.fail('restart lost the machine or its threads')
  return after
}

/** The lightbox's image whole, to scale: inside the stage's padding and above the caption, never larger than it is. */
export const fitted = `(() => {
  const img = document.querySelector('.lightbox .lightbox__image.is-ready'), stage = document.querySelector('.lightbox__stage')
  if (!img || !img.complete) return false
  const r = img.getBoundingClientRect(), s = stage.getBoundingClientRect(), cs = getComputedStyle(stage), caption = document.querySelector('.lightbox__caption')?.getBoundingClientRect()
  const inside = r.top >= s.top + parseFloat(cs.paddingTop) - 1 && r.bottom <= s.bottom - parseFloat(cs.paddingBottom) + 1 && r.left >= s.left + parseFloat(cs.paddingLeft) - 1 && r.right <= s.right - parseFloat(cs.paddingRight) + 1
  const shaped = Math.abs(r.width / r.height - img.naturalWidth / img.naturalHeight) < 0.02 && r.width <= img.naturalWidth && r.height <= img.naturalHeight
  return inside && shaped && r.bottom <= innerHeight && r.right <= innerWidth && (!caption || r.bottom <= caption.top) && r.width > 20 && r.height > 20
})()`

/** A picture, as PNG: a gradient with a grid over it, so zooming and panning show. */
export function picture(nativeImage, width, height, hue) {
  const pixels = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const line = x % 80 < 2 || y % 80 < 2
    const [r, g, b] = [hue, (hue + 90) % 256, (hue + 170) % 256].map((c, i) => Math.round(c * (0.55 + 0.45 * (i === 0 ? x / width : y / height))))
    pixels.set(line ? [250, 250, 250, 255] : [b, g, r, 255], (y * width + x) * 4)
  }
  return nativeImage.createFromBitmap(pixels, { width, height }).toPNG()
}
