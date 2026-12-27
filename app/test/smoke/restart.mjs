// Back on the surviving daemon, open a thread from the CLI, restart the daemon and exercise the app's Restart.
import { app, net } from 'electron'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { home, notice, openNotice, rebuilt, restartOntoNewCode, STRAY } from './common.mjs'

export default async function restart(t) {
  // `superego <dir> -p ...` from a terminal: a new thread there, shown in this (already running) app.
  const cli = new URL('../../bin/superego.ts', import.meta.url).pathname
  execFileSync('node', [cli, home, '-p', 'from the cli'], { env: { ...process.env, SUPEREGO_APP: new URL('../..', import.meta.url).pathname } })
  await t.until(`document.querySelector('.thread__title')?.textContent === 'from the cli' && document.querySelector('.transcript')?.textContent.includes('echo: from the cli')`, 'thread opened from the command line', 30_000)
  // Settings already added the file if it ran. Otherwise add it here (smoke.sh cleans it up).
  const change = existsSync(STRAY) ? () => rmSync(STRAY) : () => writeFileSync(STRAY, '// smoke\n')
  await restartOntoNewCode(t, rebuilt(change), { atRest: true })
  await windowOfAnotherBuild(t)
}

/**
 * The window reloaded onto another build than the main process's (its code served with another build in it, as if out/
 * had been rebuilt under the app): "App updated", whose Restart relaunches the app and quits (both held here). Served as
 * built again, a reload finds them alike.
 */
async function windowOfAnotherBuild(t) {
  await t.check(`!document.querySelector('.build-notice')`, 'app updated, though built together')
  const { build } = JSON.parse(readFileSync(new URL('../../out/main/build.json', import.meta.url), 'utf8'))
  const contents = t.contents()
  const renderer = new URL('../../out/renderer/', import.meta.url).href
  contents.session.protocol.handle('file', async (request) => {
    const response = await net.fetch(request, { bypassCustomProtocolHandlers: true })
    if (!request.url.startsWith(renderer) || !request.url.endsWith('.js')) return response
    return new Response((await response.text()).replaceAll(build, 'smoke0builds'), { headers: response.headers })
  })
  contents.reload()
  await openNotice(t, 'build', 'app updated')
  await t.until(`document.querySelector('${notice('build')} .service-notice__label')?.textContent === 'App updated' && document.querySelector('${notice('build')}')?.textContent.includes('The app was updated: restart to use it.')`, 'app updated, in full')
  const held = { relaunch: app.relaunch, quit: app.quit }
  const asked = []
  app.relaunch = () => asked.push('relaunch')
  app.quit = () => asked.push('quit')
  await t.click(`${notice('build')} button`, 'Restart')
  await t.until(() => asked.length >= 2, 'the restart to relaunch and quit', 5000).finally(() => Object.assign(app, held))
  if (asked.join() !== 'relaunch,quit') t.fail(`restart asked for ${asked.join() || 'nothing'}`)
  contents.session.protocol.unhandle('file')
  contents.reload()
  await t.until(`Boolean(document.querySelector('.psb.is-ready')) && !document.querySelector('.build-notice')`, 'built together again, after a reload')
}
