import assert from 'node:assert/strict'
import test from 'node:test'
import { macZip, platform } from './downloads.js'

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
  const asset = (name) => ({ name, browser_download_url: `https://github.com/githubnext/superego/releases/download/latest-tag/${name}` })
  const old = asset('Superego-0.18.0-arm64.zip')
  const current = asset('Superego-0.19.0-mac-arm64.zip')
  const assets = [asset('Superego-0.19.0-linux-arm64.zip'), asset(`${current.name}.sig`), { ...current, browser_download_url: 'https://example.org/' }]
  assert.equal(macZip({ assets }), undefined)
  assert.equal(macZip({ assets: [...assets, old] }), old.browser_download_url)
  assert.equal(macZip({ assets: [...assets, old, current] }), current.browser_download_url)
})
