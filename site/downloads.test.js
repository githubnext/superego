import assert from 'node:assert/strict'
import test from 'node:test'
import { Window } from 'happy-dom'
import { homeBody } from './home.ts'
import { downloads, releaseDownloads, platform } from './downloads.js'

test('desktop platforms, leaving mobile and unknown devices on all downloads', () => {
  assert.equal(platform({ userAgent: 'Macintosh; Intel Mac OS X' }), 'mac')
  assert.equal(platform({ userAgent: 'Windows NT 10.0; Win64' }), 'windows')
  for (const arch of ['x86_64', 'aarch64']) assert.equal(platform({ userAgent: `X11; Linux ${arch}` }), 'linux')
  for (const userAgent of ['Linux; Android 14', 'iPhone; CPU iPhone OS like Mac OS X', 'X11; CrOS', 'unknown']) {
    assert.equal(platform({ userAgent }), undefined)
  }
  assert.equal(platform({ userAgent: 'Macintosh; Intel Mac OS X', maxTouchPoints: 5 }), undefined)
})

test('only use a published Mac ZIP, preferring the platform-labelled asset', () => {
  const old = asset('Superego-0.18.0-arm64.zip')
  const current = asset('Superego-0.19.0-mac-arm64.zip')
  const assets = [asset('Superego-0.19.0-linux-arm64.zip'), asset(`${current.name}.sig`), { ...current, browser_download_url: 'https://example.org/' }]
  assert.equal(releaseDownloads({ assets }).mac, undefined)
  assert.equal(releaseDownloads({ assets: [...assets, old] }).mac, old.browser_download_url)
  assert.equal(releaseDownloads({ assets: [...assets, old, current] }).mac, current.browser_download_url)
})

const repo = 'https://github.com/githubnext/superego'
const download = `${repo}/releases/latest`
const asset = name => ({ name, state: 'uploaded', digest: `sha256:${'a'.repeat(64)}`, browser_download_url: `${repo}/releases/download/v0.19.0/${name}` })
const script = asset('install-wsl.ps1')
const zip = asset('Superego-0.19.0-mac-arm64.zip')
const x64 = 'Superego-linux-x64.AppImage'
const arm = 'Superego-linux-arm64.AppImage'
const signed = name => [asset(name), asset(`${name}.sig`)]

function page(assets) {
  const window = new Window({ settings: { disableJavaScriptEvaluation: true, disableCSSFileLoading: true, disableJavaScriptFileLoading: true } })
  window.document.body.innerHTML = homeBody({ base: '/superego/', download, repo })
  return { document: window.document, navigator: { userAgent: 'Windows NT' }, fetch: async () => ({ ok: true, json: async () => ({ assets }) }) }
}

test('Mac shows the ZIP format below the button with or without a direct download', async () => {
  for (const assets of [[], [zip]]) {
    const p = page(assets)
    p.navigator.userAgent = 'Macintosh'
    await downloads(p)
    const button = p.document.querySelector('.links .button')
    assert.equal(button.textContent, 'Download for Mac')
    assert.equal(button.href, assets.length ? zip.browser_download_url : download)
    const format = p.document.getElementById(button.getAttribute('aria-describedby'))
    assert.equal(format.textContent, 'Apple Silicon ZIP')
    assert.equal(format.hidden, false)
    assert.equal(p.document.querySelector('#all-downloads').hidden, false)
  }
})

test('unconfirmed downloads stay off the page before JS, on API failure and while uploads are incomplete', async t => {
  const p = page([script, asset(x64), { ...asset(`${x64}.sig`), state: 'starter' }, asset('latest-linux.yml')])
  function fallback(doc) {
    assert.equal(doc.querySelector('#mac-format').hidden, true)
    assert.equal(doc.querySelector('#all-downloads').hidden, true)
    assert.equal(doc.querySelector('.links .button').getAttribute('href'), '#install')
    for (const id of ['linux', 'windows']) assert.equal(doc.querySelector(`#${id} a`).href, download)
    assert.equal(doc.querySelectorAll('.command').length, 1) // Homebrew only
  }
  fallback(p.document)
  await downloads(p)
  fallback(p.document)
  assert.match(p.document.querySelector('#wsl-status').textContent, /pending/)
  const failed = page([])
  t.mock.method(console, 'error', () => {})
  await downloads({ ...failed, fetch: async () => ({ ok: false, status: 403 }) })
  fallback(failed.document)
  assert.match(failed.document.querySelector('#release-error').textContent, /GitHub/)
})

test('only offer signed architectures and wait for each WSL feed and the script', async () => {
  const assets = [zip, ...signed(arm), asset(x64), asset('latest-linux.yml')]
  const feed = asset('latest-linux-arm64.yml')
  for (const partial of [[...assets, script], [...assets, feed]]) {
    const p = page(partial)
    await downloads(p)
    const doc = p.document
    assert.equal(doc.querySelector('#linux-assets a').href, asset(arm).browser_download_url)
    assert.match(doc.querySelector('#linux-assets').textContent, /x64 pending/)
    assert.match(doc.body.textContent, /Terminal \(Mac, Linux arm64\)/)
    assert.equal(doc.querySelectorAll('.command button').length, 2)
    assert.equal(doc.querySelector('#windows button'), null)
  }
  const ready = page([...assets, feed, script])
  await downloads(ready)
  assert.equal(ready.document.querySelector('#mac-format').hidden, true)
  assert.equal(ready.document.querySelector('#wsl-status').textContent, 'PowerShell (arm64)')
  assert.equal(ready.document.querySelectorAll('.command button').length, 3)
  assert.equal(ready.document.querySelector('.links .button').getAttribute('href'), '#windows')
  const full = releaseDownloads({ assets: [...assets, feed, script, asset(`${x64}.sig`)] })
  assert.deepEqual(full.windows, ['x64', 'arm64'])
  assert.deepEqual(full.terminal, ['Mac', 'Linux x64', 'Linux arm64'])
})

test('Linux x64 can ship first, but the terminal command needs a digest', async () => {
  const p = page([{ ...asset(x64), digest: null }, asset(`${x64}.sig`), script, asset('latest-linux.yml')])
  p.navigator.userAgent = 'X11; Linux x86_64'
  await downloads(p)
  const doc = p.document
  assert.equal(doc.querySelector('.links .button').textContent, 'Download for Linux (x64)')
  assert.match(doc.querySelector('#linux-assets').textContent, /arm64 pending/)
  assert.equal(doc.querySelector('#wsl-status').textContent, 'PowerShell (x64)')
  assert.doesNotMatch(doc.body.textContent, /curl -fsSL/)
})
