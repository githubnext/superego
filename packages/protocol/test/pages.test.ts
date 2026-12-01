// What counts as a page on this computer or its network (driven without asking), and which keys reach the clipboard.
import { describe, expect, it } from 'vitest'
import { loopbackOf } from '../src/forward.ts'
import { clipboardKey, grantableSite, localPage, siteOf } from '../src/pages.ts'

it('knows a local page from one elsewhere', () => {
  const local = [
    'http://localhost:5173/', 'http://app.localhost/', 'http://127.0.0.1:3000/', 'http://0.0.0.0:8080/', 'http://10.0.0.5/', 'http://192.168.1.20/',
    'http://172.16.4.4/', 'http://169.254.1.1/', 'http://100.64.0.1/', 'http://100.127.255.254/', 'http://workbox:5173/', 'http://printer.local/',
    'http://[::1]:5173/', 'http://[fd12:3456::1]/', 'http://[fe80::1]/', 'https://localhost:8443/',
    'http://localhost.:5173/', 'http://[::]:5173/', 'http://[::ffff:127.0.0.1]:5173/', 'http://127.0.0.2/',
  ]
  const elsewhere = [
    'https://github.com/', 'http://localhost@evil.com/', 'http://evil.com/?localhost', 'http://100.128.0.1/', 'http://172.32.0.1/', 'http://8.8.8.8/',
    'http://[2001:db8::1]/', 'blob:http://localhost:5173/uuid', 'view-source:http://localhost:5173/', 'file:///etc/passwd', 'data:text/html,hi',
    'about:blank', 'javascript:alert(1)', 'not a url',
  ]
  for (const url of local) expect(localPage(url), url).toBe(true)
  for (const url of elsewhere) expect(localPage(url), url).toBe(false)
})

it('knows loopback however it is spelt, as a forward names it', () => {
  const as = (url: string) => loopbackOf(new URL(url).hostname)
  for (const url of ['http://localhost/', 'http://LOCALHOST./', 'http://app.localhost/', 'http://a.b.localhost./']) expect(as(url), url).toBe('localhost')
  for (const url of ['http://127.0.0.1/', 'http://127.0.0.2/', 'http://127.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://0.0.0.0/', 'http://0/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:0.0.0.0]/']) expect(as(url), url).toBe('127.0.0.1')
  for (const url of ['http://[::1]/', 'http://[0:0:0:0:0:0:0:1]/', 'http://[::]/']) expect(as(url), url).toBe('::1')
  // As a socket says them, too.
  for (const host of ['::ffff:127.0.0.1', '::1', '127.0.0.1']) expect(loopbackOf(host), host).toBeDefined()
  for (const url of ['http://localhost.evil.com/', 'http://evil-localhost/', 'http://128.0.0.1/', 'http://[::2]/', 'http://[::ffff:8.8.8.8]/', 'http://192.168.1.2/', 'http://workbox/']) expect(as(url), url).toBeUndefined()
})

it('knows the keys that copy, cut or paste on any platform', () => {
  const META = 4, CTRL = 2, SHIFT = 8, ALT = 1
  const yes = [
    { key: 'v', code: 'KeyV', modifiers: META }, { key: 'c', modifiers: CTRL }, { code: 'KeyX', modifiers: META }, { windowsVirtualKeyCode: 86, modifiers: CTRL },
    { key: 'V', code: 'KeyV', modifiers: META | SHIFT | ALT }, { key: 'Insert', modifiers: SHIFT }, { key: 'Insert', modifiers: CTRL }, { key: 'Delete', modifiers: SHIFT },
    { key: 'Paste' }, { key: 'Copy' }, { key: 'Cut' },
  ]
  const no = [{ key: 'v' }, { key: 'v', modifiers: SHIFT }, { key: 'a', code: 'KeyA', modifiers: META }, { key: 'Delete' }, { key: 'Insert' }, { key: 'Enter', modifiers: CTRL }]
  for (const event of yes) expect(clipboardKey(event), JSON.stringify(event)).toBe(true)
  for (const event of no) expect(clipboardKey(event), JSON.stringify(event)).toBe(false)
})

describe('siteOf', () => {
  it('is what the user is asked about: a registrable domain, a shared host\'s own name, an address', () => {
    const table: [string, string | undefined][] = [
      ['https://github.com/mikker', 'github.com'],
      ['https://gist.github.com/x', 'github.com'],
      ['https://api.v2.stripe.com/', 'stripe.com'],
      ['https://www.bbc.co.uk/news', 'bbc.co.uk'],
      ['https://shop.example.com.au/', 'example.com.au'],
      ['https://alice.github.io/blog', 'alice.github.io'],
      ['https://preview-123.vercel.app/', 'preview-123.vercel.app'],
      ['https://github.io/', 'github.io'],
      ['https://deep.my-app.pages.dev/', 'my-app.pages.dev'],
      ['https://GitHub.COM./', 'github.com'],
      ['https://93.184.216.34/', '93.184.216.34'],
      ['https://[2606:2800:220:1::248]/', '[2606:2800:220:1::248]'],
      ['http://example.com:8080/', 'example.com'],
      // A shared host's names, however many labels its suffix has, are each their own (the Public Suffix List's
      // private part): never every app, bucket or account under it.
      ['https://myapp.up.railway.app/', 'myapp.up.railway.app'],
      ['https://bucket.s3.amazonaws.com/key', 'bucket.s3.amazonaws.com'],
      ['https://x.execute-api.us-east-1.amazonaws.com/prod', 'x.execute-api.us-east-1.amazonaws.com'],
      ['https://svc.a.run.app/', 'svc.a.run.app'],
      ['https://acct.blob.core.windows.net/c', 'acct.blob.core.windows.net'],
      ['https://login.windows.net/', 'windows.net'],
      ['https://alice.me.uk/', 'alice.me.uk'],
      ['https://bob.eu.org/', 'bob.eu.org'],
      ['https://x.uk.com/', 'x.uk.com'],
      ['https://x.ondigitalocean.app/', 'x.ondigitalocean.app'],
      ['https://x.hf.space/', 'x.hf.space'],
      ['https://x.streamlit.app/', 'x.streamlit.app'],
      ['https://x.lovable.app/', 'x.lovable.app'],
      ['https://x.pythonanywhere.com/', 'x.pythonanywhere.com'],
      ['https://x.azurefd.net/', 'x.azurefd.net'],
      ['https://x.cloudapp.net/', 'x.cloudapp.net'],
      ['https://x.k12.ca.us/', 'x.k12.ca.us'],
      ['https://github.io.evil.com/', 'evil.com'],
      // A public suffix itself: its own site, the narrowest.
      ['https://up.railway.app/', 'up.railway.app'],
      // Local pages are used without asking; what isn't a web page isn't a site.
      ['http://localhost:5173/', undefined],
      ['http://192.168.1.4/', undefined],
      ['http://workbox:3000/', undefined],
      ['file:///etc/passwd', undefined],
      ['chrome://settings', undefined],
      ['not a url', undefined],
    ]
    for (const [url, site] of table) expect(siteOf(url), url).toBe(site)
  })
})

describe('grantableSite', () => {
  it('is a site of its own pages, never a public suffix an older rule could have kept a grant under', () => {
    for (const site of ['github.com', 'bbc.co.uk', 'alice.github.io', 'myapp.up.railway.app', 'windows.net', '93.184.216.34']) expect(grantableSite(site), site).toBe(true)
    for (const site of ['up.railway.app', 's3.amazonaws.com', 'us-east-1.amazonaws.com', 'a.run.app', 'me.uk', 'eu.org', 'uk.com', 'ca.us', 'github.io', 'gist.github.com', 'localhost', 'https://github.com', '']) expect(grantableSite(site), site).toBe(false)
  })
})
