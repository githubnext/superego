// A page opening a link in an app: which schemes are asked about, refused, or the web's; the user's answers, once or
// always for the site (kept, and forgotten); a page of another machine's thread refused; opening it failing, said.
import { describe, expect, it, vi } from 'vitest'
import { createOutsideApps, outsideKind, schemeOf, type OpenRefusal } from '../src/main/outside-apps.ts'
import type { OpenAsk, SiteApps } from '../src/shared/bridge.ts'

const OKTA = 'https://acme.okta.com'
const VERIFY = 'com-okta-authenticator://login?t=1'

describe('a link to an app', () => {
  it('is asked about for any scheme not the web\'s, mail and phone too', () => {
    for (const url of [VERIFY, 'oktaverify://x', 'zoommtg://zoom.us/join', 'mailto:me@example.com', 'tel:+4512345678', 'slack://open', 'x-apple.systempreferences:com.apple']) {
      expect(outsideKind(url)).toBe('ask')
    }
    expect(schemeOf('COM-Okta-Authenticator://x')).toBe('com-okta-authenticator:')
  })

  it("is the web's own for what the pane shows, and refused for files, scripts and the browser's pages", () => {
    for (const url of ['https://example.com/', 'HTTP://x', 'about:blank', 'data:text/html,hi', 'blob:https://x/1']) expect(outsideKind(url)).toBe('page')
    for (const url of ['file:///Applications/Calculator.app', 'javascript:alert(1)', 'JavaScript:void 0', 'vbscript:x', 'view-source:https://x', 'chrome://settings', 'devtools://x', 'smb://server/share', 'superego-artifact://local/t/a.html', 'not a url', '']) {
      expect(outsideKind(url)).toBe('refuse')
    }
  })
})

function setup(kept: SiteApps = {}, open = vi.fn(async (_url: string) => {})) {
  const saved: SiteApps[] = []
  const shown = new Map<string, OpenAsk | undefined>()
  const refusals: [string, string, OpenRefusal][] = []
  const changed = vi.fn()
  const apps = createOutsideApps<string>({
    store: { load: () => kept, save: (value) => { saved.push(value) } },
    open, appFor: (url) => url.startsWith('com-okta') ? 'Okta Verify' : undefined,
    asking: (view, ask) => shown.set(view, ask), refused: (view, scheme, why) => refusals.push([view, scheme, why]), changed,
  })
  return { apps, open, saved, shown, refusals, changed }
}

describe('opening a link in an app', () => {
  it('asks, with the app by name, and opens it once on Open; Cancel opens nothing', async () => {
    const { apps, open, shown, saved } = setup()
    apps.request('pane', VERIFY, OKTA, true)
    expect(shown.get('pane')).toEqual({ url: VERIFY, scheme: 'com-okta-authenticator:', origin: OKTA, app: 'Okta Verify' })
    expect(open).not.toHaveBeenCalled()
    apps.answer('pane', 'open')
    apps.answer('pane', 'open')
    expect(open).toHaveBeenCalledExactlyOnceWith(VERIFY)
    expect(shown.get('pane')).toBeUndefined()
    // Asked again next time: Open was for once.
    apps.request('pane', 'zoommtg://zoom.us/j/1', OKTA, true)
    expect(shown.get('pane')).toEqual({ url: 'zoommtg://zoom.us/j/1', scheme: 'zoommtg:', origin: OKTA })
    apps.answer('pane', 'cancel')
    expect(open).toHaveBeenCalledOnce()
    expect(saved).toEqual([])
  })

  it('opens it from then on without asking for that site and scheme alone, on Always; forgotten, it asks again', async () => {
    const { apps, open, shown, saved, changed } = setup()
    apps.request('pane', VERIFY, OKTA, true)
    apps.answer('pane', 'always')
    expect(open).toHaveBeenCalledOnce()
    expect(saved.at(-1)).toEqual({ [OKTA]: ['com-okta-authenticator:'] })
    expect(changed).toHaveBeenCalledOnce()
    apps.request('pane', 'com-okta-authenticator://login?t=2', OKTA, true)
    expect(open).toHaveBeenLastCalledWith('com-okta-authenticator://login?t=2')
    expect(shown.get('pane')).toBeUndefined()
    // Another site, or another scheme from it: asked.
    apps.request('pane', VERIFY, 'https://evil.example', true)
    expect(shown.get('pane')?.origin).toBe('https://evil.example')
    apps.request('pane', 'zoommtg://x', OKTA, true)
    expect(shown.get('pane')?.scheme).toBe('zoommtg:')
    expect(open).toHaveBeenCalledTimes(2)
    expect(apps.list()).toEqual({ [OKTA]: ['com-okta-authenticator:'] })
    apps.forget(OKTA, 'com-okta-authenticator:')
    expect(saved.at(-1)).toEqual({})
    apps.request('pane', VERIFY, OKTA, true)
    expect(shown.get('pane')?.url).toBe(VERIFY)
    expect(open).toHaveBeenCalledTimes(2)
  })

  it('keeps what was kept, without what no page may open', () => {
    const { apps } = setup({ [OKTA]: ['com-okta-authenticator:', 'file:', 5 as never], 'https://x': 'nope' as never })
    expect(apps.list()).toEqual({ [OKTA]: ['com-okta-authenticator:'] })
  })

  it('offers no Always for a page without a site of its own', () => {
    const { apps, shown, saved, open } = setup()
    apps.request('pane', 'mailto:me@example.com', undefined, true)
    expect(shown.get('pane')).toEqual({ url: 'mailto:me@example.com', scheme: 'mailto:' })
    apps.answer('pane', 'always')
    expect(saved).toEqual([])
    expect(open).toHaveBeenCalledOnce()
  })

  it("refuses a page of another machine's thread, and what no page may open, saying why", () => {
    const { apps, open, shown, refusals } = setup({ [OKTA]: ['com-okta-authenticator:'] })
    apps.request('pane', VERIFY, OKTA, false)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    apps.request('pane', 'file:///etc/passwd', OKTA, true)
    apps.request('pane', 'javascript:alert(1)', OKTA, true)
    expect(logged).toHaveBeenCalledTimes(2)
    logged.mockRestore()
    apps.request('pane', 'https://example.com/', OKTA, true)
    expect(refusals).toEqual([['pane', 'com-okta-authenticator:', 'elsewhere'], ['pane', 'file:', 'unsafe'], ['pane', 'javascript:', 'unsafe']])
    expect(shown.size).toBe(0)
    expect(open).not.toHaveBeenCalled()
  })

  it('says on the bar that opening it failed, until dismissed', async () => {
    const open = vi.fn(async () => { throw new Error('No application knows how to open it') })
    const { apps, shown } = setup({}, open)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    apps.request('pane', 'nothing-opens-this://x', OKTA, true)
    apps.answer('pane', 'open')
    await vi.waitFor(() => expect(shown.get('pane')?.error).toBe('No application knows how to open it'))
    expect(logged).toHaveBeenCalledOnce()
    logged.mockRestore()
    // Dismissed: nothing opened again.
    apps.answer('pane', 'open')
    expect(open).toHaveBeenCalledOnce()
    expect(shown.get('pane')).toBeUndefined()
  })

  it("drops what a page asked as it goes; a view gone isn't told", () => {
    const { apps, shown } = setup()
    apps.request('a', VERIFY, OKTA, true)
    apps.request('b', VERIFY, OKTA, true)
    apps.drop('a')
    expect(shown.has('a') && shown.get('a')).toBeUndefined()
    apps.drop('b', true)
    expect(shown.get('b')?.url).toBe(VERIFY)
    expect(apps.asking('b')).toBeUndefined()
  })
})
