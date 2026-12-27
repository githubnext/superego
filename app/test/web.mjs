// Screenshots of Settings → Remote & Access → Web access (run by `test/look.sh <dir> web`): pairing a device, the devices paired, and each
// state Tailscale can be in (serving: the owner's phone asking through serve, then let in), light and dark. A stub `tailscale` stands in for the real one (test/showcase/tailscale.sh).
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { openApp } from './harness.mjs'

await openApp({ name: 'web', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  const home = process.env.SUPEREGO_HOME
  // A request to the daemon's port on loopback, or (`{ socketPath }`) to the socket serve proxies to.
  const http = (at, path, headers, body) => new Promise((resolve, reject) => {
    const req = request({ ...(typeof at === 'number' ? { host: '127.0.0.1', port: at } : at), path, method: body ? 'POST' : 'GET', headers }, (res) => { res.resume(); res.on('end', () => resolve(res)) })
    req.on('error', reject)
    req.end(body)
  })
  const call = (method, params = {}) => run(`window.superego.call('local', ${JSON.stringify(method)}, ${JSON.stringify(params)})`)
  const set = (key, value) => call('settings.set', { key, value })
  const both = (name) => t.both(name, `document.querySelector('.web-access')?.scrollIntoView({ block: 'end' })`)

  // Never the machine's own tailscale: only the stub may be on PATH (look.sh sees to it).
  const real = (process.env.PATH ?? '').split(':').filter((dir) => dir && dir !== `${home}/bin` && existsSync(`${dir}/tailscale`))
  if (real.length) t.fail(`a real tailscale is on PATH (${real.join(', ')}): run this through test/look.sh <dir> web`)
  await t.resize(1100, 760)
  const port = 20000 + Math.floor(Math.random() * 20000)
  await set('web.port', port)
  await set('web.access', 'local')
  // Two devices paired, as a phone and a laptop would.
  const agents = [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:131.0) Gecko/20100101 Firefox/131.0',
  ]
  for (const agent of agents) {
    const { link } = await call('web.pair')
    const ticket = new URL(link).hash.slice('#pair='.length)
    await http(port, '/pair', { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json', 'user-agent': agent }, JSON.stringify({ ticket }))
  }
  const [phone] = (await call('web.devices')).filter((d) => d.name.includes('iPhone'))
  await call('web.rename', { id: phone.id, name: 'Phone' })

  await run(`document.querySelector('.app__settings').click()`)
  await until(`Boolean(document.querySelector('.settings__nav'))`, 'Settings')
  await run(`[...document.querySelectorAll('.settings__nav button')].find((b) => b.textContent.trim() === 'Remote & Access').click()`)
  await until(`document.querySelectorAll('.web-device').length === 2`, 'the devices')
  await both('web-devices')
  await run(`[...document.querySelectorAll('.web-access button')].find((b) => b.textContent === 'Pair a device').click()`)
  await until(`Boolean(document.querySelector('.web-pair__qr svg'))`, 'the pairing QR code')
  await both('web-pair')
  await run(`[...document.querySelectorAll('.web-pair button')].find((b) => b.textContent === 'Done').click()`)

  // Tailscale, in each state it can be in.
  const status = {
    BackendState: 'Running', CertDomains: ['studio.tail1234.ts.net'],
    Self: { DNSName: 'studio.tail1234.ts.net.', HostName: 'studio', UserID: 1, TailscaleIPs: ['100.64.0.1'] },
    Peer: { a: { HostName: 'iphone', TailscaleIPs: ['100.64.0.7'] } },
    User: { 1: { LoginName: 'me@example.com' } },
  }
  const tailscale = async (state, statusJson) => {
    writeFileSync(`${home}/tailscale-status.json`, JSON.stringify(statusJson))
    await set('web.access', 'off')
    await set('web.access', 'tailscale')
    await until(`window.superego.call('local', 'settings.watch', {}).then((r) => r.value.sections.find((s) => s.id === 'web').data?.tailscale?.state === ${JSON.stringify(state)})`, `Tailscale ${state}`)
  }
  await tailscale('logged-out', { ...status, BackendState: 'NeedsLogin' })
  await both('web-tailscale-logged-out')
  await tailscale('no-https', { ...status, CertDomains: null })
  await both('web-tailscale-no-https')
  await tailscale('serving', status)
  // The owner, from their phone, through serve (to the daemon's socket; the stub's whois says whose 100.64.0.7 is):
  // waiting to be let in, then approved.
  const proxy = JSON.parse(readFileSync(`${home}/tailscale-serve.json`, 'utf8')).Web['studio.tail1234.ts.net:443'].Handlers['/'].Proxy
  if (!proxy.startsWith('unix:')) t.fail(`serve proxies to the daemon's socket, not ${proxy}`)
  await http({ socketPath: proxy.slice('unix:'.length) }, '/rpc', { host: 'localhost', 'x-forwarded-host': 'studio.tail1234.ts.net', 'x-forwarded-for': '100.64.0.7' })
  const phoneRow = `[...document.querySelectorAll('.web-device')].find((d) => d.textContent.includes('iphone'))`
  await until(`${phoneRow}?.textContent.includes('wants in')`, 'the owner’s phone asking, via Tailscale')
  await both('web-tailscale-waiting')
  await run(`[...${phoneRow}.querySelectorAll('button')].find((b) => b.textContent === 'Approve').click()`)
  await until(`Boolean(${phoneRow}) && !${phoneRow}.textContent.includes('wants in')`, 'the owner’s phone let in')
  await both('web-tailscale-serving')
  // On a phone, at an iPhone's widths: a long address, serve's long error and the devices, nothing wider than the screen
  // (the address cut short, the error wrapped, the buttons in reach).
  writeFileSync(`${home}/tailscale-serve-fails`, 'Not Implemented: serving a path or Unix socket is not supported by this build of tailscaled; serve to a TCP port instead')
  await set('web.host', 'https://workbox-with-a-long-name.tail1ffbc8.ts.net')
  await tailscale('error', status)
  // What reaches past the page's right edge, said by its classes.
  const sideways = async (what) => {
    const spill = await run(`(() => {
      const c = document.querySelector('.settings__content')
      const wide = [...c.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > innerWidth + 0.5).map((e) => e.className || e.tagName)
      return { by: Math.max(c.scrollWidth - c.clientWidth, document.documentElement.scrollWidth - innerWidth), wide: wide.slice(0, 5) }
    })()`)
    if (spill.by > 0) t.fail(`on a phone, ${what} spills ${spill.by}px sideways: ${spill.wide.join(', ')}`)
  }
  await t.zoom(2)
  for (const [width, height] of [[390, 844], [430, 932]]) {
    await t.resize(width * 2, height * 2)
    await until(`Boolean(document.querySelector('.settings--list'))`, 'Settings as a list')
    if (!await run(`Boolean(document.querySelector('.web-access'))`)) await t.click('.settings__row', 'Remote & Access')
    await until(`document.querySelectorAll('.web-device').length === 3`, 'the devices on a phone')
    await both(`web-phone-${width}`)
    await sideways(`Remote & Access ${width} wide`)
    await run(`[...document.querySelectorAll('.web-access button')].find((b) => b.textContent === 'Pair a device').click()`)
    await until(`Boolean(document.querySelector('.web-pair__qr svg'))`, 'the pairing QR code on a phone')
    await both(`web-phone-pair-${width}`, `document.querySelector('.web-pair')?.scrollIntoView({ block: 'center' })`)
    await sideways(`pairing ${width} wide`)
    await run(`[...document.querySelectorAll('.web-pair button')].find((b) => b.textContent === 'Done').click()`)
  }
  await t.zoom(1)
  await t.resize(1100, 760)
  await set('web.host', '')
  rmSync(`${home}/tailscale-serve-fails`)
  renameSync(`${home}/bin/tailscale`, `${home}/bin/tailscale-gone`)
  await tailscale('missing', status)
  await both('web-tailscale-missing')
})
