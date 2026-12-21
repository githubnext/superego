// A phone for a look scene: the web build in a hidden browser window made an iPhone's (402×874 CSS px at 3×, a finger,
// the status bar's and home indicator's safe areas), paired by Web access to the scene's home. `openPhone(t)` gives
// back its page (`p`, as the harness's `t.on` makes one), the window, its debugger, `metrics(height)` (the keyboard up:
// a shorter page), `shot(name)` (the screen into $SUPEREGO_SHOWCASE_OUT, with the status bar and home indicator drawn
// in) and `both(name, before)` (in light and dark). `script` runs in the page before its own (phone-look dresses the
// daemon's messages with it). It's Safari's page; `host(kind)` reloads it as another host's, each with its quirks (the
// report https://reforge.build/githubnext/superego/documents/94): `standalone`, a home-screen web app
// (`navigator.standalone`; WebKit's containing block and visual viewport short of the top inset, 812 of the screen's
// 874; the system's status-bar blur drawn in, fading out past the inset), or `wrapper`, the iPhone app's web view (the
// whole screen, no `navigator.standalone`, its bridge's handler), or Safari's again. Used by phone-look.mjs and
// projects-sidebar.mjs.
import { BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'

// iPhone 16 Pro / 17: its screen in points, its scale, and what the status bar (with the Dynamic Island) and the home
// indicator keep clear.
export const PHONE = { width: 402, height: 874, scale: 3, top: 62, bottom: 34 }
// The keyboard's height on it (English, with the predictive bar), in points.
export const KEYBOARD = 336

export async function openPhone(t, { script, step = () => {} } = {}) {
  const { run, until } = t
  // A browser window on this home's web access, paired.
  const port = 20000 + Math.floor(Math.random() * 20000)
  await run(`window.superego.call('local', 'settings.set', { key: 'web.port', value: ${port} })`)
  await run(`window.superego.call('local', 'settings.set', { key: 'web.access', value: 'local' })`)
  const { link } = await until(`window.superego.call('local', 'web.pair', {}).catch(() => undefined)`, 'a pairing link')
  const phone = new BrowserWindow({ show: false, width: PHONE.width, height: PHONE.height, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } })
  const p = t.on(() => phone.webContents, 'phone')
  await phone.loadURL('about:blank')
  const cdp = phone.webContents.debugger
  cdp.attach()
  let kind
  // A home-screen web app's window is the screen less its top inset; the screen is the whole.
  const metrics = (height) => cdp.sendCommand('Emulation.setDeviceMetricsOverride', {
    width: PHONE.width, height: kind === 'standalone' ? height - PHONE.top : height, screenWidth: PHONE.width, screenHeight: PHONE.height, deviceScaleFactor: PHONE.scale, mobile: true,
  })
  await metrics(PHONE.height)
  await cdp.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  await cdp.sendCommand('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1' })
  await cdp.sendCommand('Emulation.setSafeAreaInsetsOverride', { insets: { top: PHONE.top, bottom: PHONE.bottom, left: 0, right: 0 } })
  await cdp.sendCommand('Page.enable')
  if (script) await cdp.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: script })
  await phone.loadURL(link)
  await p.until(`window.superego?.web === true && matchMedia('(pointer: coarse)').matches && Boolean(document.querySelector('.app.is-narrow'))`, 'the phone’s page, narrow, under a finger')
  // The status bar and the home indicator aren't in a screenshot of the page: stand-ins where the system draws them,
  // in the text's colour, over everything.
  // A home-screen web app's (iOS 26) also blurs what's under the status bar, fading out past it (~81–95pt).
  const chrome = () => `(() => {
    if (document.getElementById('phone-chrome')) return
    const host = document.createElement('div')
    host.id = 'phone-chrome'
    host.style.cssText = 'position: fixed; inset: 0 0 auto; height: ${kind === 'standalone' ? `${PHONE.height}px` : '100%'}; z-index: 2147483647; pointer-events: none; color: CanvasText; font: 600 17px -apple-system, system-ui, sans-serif'
    host.innerHTML = ${kind === 'standalone' ? `'<span style="position: absolute; inset: 0 0 auto; height: 95px; backdrop-filter: blur(6px); -webkit-mask-image: linear-gradient(#000 81px, transparent 95px)"></span>' + ` : ''}'<span style="position: absolute; top: 21px; left: 52px">9:41</span>'
      + '<span style="position: absolute; top: 11px; left: 50%; width: 126px; height: 37px; margin-left: -63px; border-radius: 19px; background: #000"></span>'
      + '<span style="position: absolute; top: 23px; right: 32px; width: 27px; height: 13px; border-radius: 4px; border: 1px solid currentColor; opacity: .9"><i style="position: absolute; inset: 1.5px 5px 1.5px 1.5px; border-radius: 2px; background: currentColor"></i></span>'
      + '<span id="phone-home" style="position: absolute; bottom: 8px; left: 50%; width: 140px; height: 5px; margin-left: -70px; border-radius: 3px; background: currentColor"></span>'
    document.body.append(host)
  })()`
  const shot = async (name) => {
    step(name)
    await p.run(chrome())
    await p.settled()
    // A hidden window draws a frame only now and then: asked for one and given none in a while, asked again for one
    // beyond the viewport, which makes it draw.
    let data
    // A home-screen web app draws past its short window, to the screen's foot.
    const clip = kind === 'standalone' ? { clip: { x: 0, y: 0, width: PHONE.width, height: PHONE.height, scale: 1 }, captureBeyondViewport: true } : {}
    for (const params of [{}, { captureBeyondViewport: true }, {}, { captureBeyondViewport: true }]) {
      data = await Promise.race([cdp.sendCommand('Page.captureScreenshot', { format: 'png', ...params, ...clip }).then((r) => r.data), new Promise((resolve) => setTimeout(resolve, 3000))])
      if (data) break
    }
    if (!data) t.fail(`${name}: no frame to take`)
    writeFileSync(`${process.env.SUPEREGO_SHOWCASE_OUT}/${name}.png`, Buffer.from(data, 'base64'))
  }
  const both = async (name, before) => {
    for (const appearance of ['light', 'dark']) {
      await t.theme(appearance, [p])
      if (before) await p.run(before)
      await shot(`${name}-${appearance}`)
    }
  }
  let quirks
  const host = async (next) => {
    if (quirks) await cdp.sendCommand('Page.removeScriptToEvaluateOnNewDocument', { identifier: quirks })
    quirks = undefined
    kind = next
    const source = {
      standalone: `Object.defineProperty(Navigator.prototype, 'standalone', { configurable: true, get: () => true })`,
      wrapper: `window.webkit = { messageHandlers: { superegoIOS: { postMessage: async ({ v, op }) => {
        if (v === 1 && op === 'capabilities') return ['externalLinks']
        throw new Error('Unsupported iOS operation')
      } } } }`,
    }[kind]
    if (source) quirks = (await cdp.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source })).identifier
    await metrics(PHONE.height)
    await phone.loadURL(`${new URL(phone.webContents.getURL()).origin}/`)
    await p.until(`window.superego?.web === true && Boolean(document.querySelector('.app.is-narrow .app__mobilebar'))`, `the phone’s page, as ${kind ?? 'Safari'}’s`)
  }
  return { p, phone, cdp, metrics, shot, both, host }
}
