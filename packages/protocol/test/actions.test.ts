import { describe, expect, it } from 'vitest'
import { arr, int, obj, opt, str } from '@earendil-works/pi-schema'
import { createRouter, defineAction } from '../src/index.ts'

describe('Router', () => {
  const router = createRouter<{ who: string }>({ logSize: 3 })
  const seen: unknown[] = []
  router.register(defineAction({
    id: 'thread.rename', title: 'Rename', runs: 'machine', expose: ['ui', 'cli'],
    params: obj({ thread: str(), title: str({ minLength: 1 }), times: opt(int()) }),
    run: (params, context: { who: string }) => { seen.push([params, context.who]); return 'ok' },
  }))

  it('validates, coerces and runs, with the context', async () => {
    expect(await router.dispatch('thread.rename', { thread: '2', title: 'x', times: '3' }, { who: 'test' })).toBe('ok')
    expect(seen.at(-1)).toEqual([{ thread: '2', title: 'x', times: 3 }, 'test'])
  })

  it('refuses bad params, unknown actions and the wrong exposure, and logs every attempt', async () => {
    await expect(router.dispatch('thread.rename', { thread: '2', title: '' }, { who: 't' })).rejects.toMatchObject({ kind: 'invalid_params' })
    await expect(router.dispatch('nope.nope', {}, { who: 't' })).rejects.toMatchObject({ kind: 'unknown_action' })
    await expect(router.dispatch('thread.rename', { thread: '2', title: 'y' }, { who: 't' }, { exposure: 'outside' })).rejects.toMatchObject({ kind: 'not_exposed' })
    const log = router.log()
    expect(log).toHaveLength(3)
    expect(log.map((e) => [e.id, e.ok])).toEqual([['thread.rename', false], ['nope.nope', false], ['thread.rename', false]])
  })

  it("logs the files an action is given by name, type and size, not their bytes", async () => {
    const files = createRouter()
    let got: unknown
    files.register(defineAction({
      id: 'canvas.send', title: 'Send', runs: 'machine', expose: ['ui'],
      params: obj({ thread: str(), attachments: arr(obj({ name: str(), mimeType: str(), data: str() })) }),
      run: (params) => { got = params; return null },
    }))
    const data = Buffer.from('a picture, at last').toString('base64')
    await files.dispatch('canvas.send', { thread: '2', attachments: [{ name: 'marks.png', mimeType: 'image/png', data }] }, {})
    expect(got).toMatchObject({ attachments: [{ data }] })
    expect(files.log()[0]!.params).toEqual({ thread: '2', attachments: [{ name: 'marks.png', mimeType: 'image/png', bytes: 18 }] })
  })

  it('lists actions as data, by exposure, and refuses duplicate or badly named ids', () => {
    expect(router.list('cli').map((a) => a.id)).toEqual(['thread.rename'])
    expect(router.list('outside')).toEqual([])
    expect('run' in router.list()[0]!).toBe(false)
    expect(() => router.register(defineAction({ id: 'thread.rename', title: 'x', runs: 'window', run: () => {} }))).toThrow(/already/)
    expect(() => router.register(defineAction({ id: 'Bad', title: 'x', runs: 'window', run: () => {} }))).toThrow(/dotted/)
  })

  it("refuses an agent the user's consent: an action that records it, asked from a thread's shell", async () => {
    const consent = createRouter()
    let allowed = 0
    consent.register(defineAction({ id: 'thing.allow', title: 'Allow a thing', runs: 'machine', expose: ['ui', 'cli'], consent: true, run: () => ++allowed }))
    consent.register(defineAction({ id: 'thing.look', title: 'Look', runs: 'machine', expose: ['ui', 'cli'], run: () => 'seen' }))
    await expect(consent.dispatch('thing.allow', {}, {}, { exposure: 'cli', from: 't1' })).rejects.toMatchObject({ kind: 'consent', message: "Allow a thing: that's the user's consent to give, not an agent's" })
    // Without an exposure too: whoever says it runs in a thread's shell.
    await expect(consent.dispatch('thing.allow', {}, {}, { from: 't1' })).rejects.toMatchObject({ kind: 'consent' })
    expect(allowed).toBe(0)
    expect(await consent.dispatch('thing.look', {}, {}, { exposure: 'cli', from: 't1' })).toBe('seen')
    // The user's: the window, or their own terminal.
    expect(await consent.dispatch('thing.allow', {}, {})).toBe(1)
    expect(await consent.dispatch('thing.allow', {}, {}, { exposure: 'cli' })).toBe(2)
    expect(consent.list().find((a) => a.id === 'thing.allow')).toMatchObject({ consent: true })
    expect(() => consent.register(defineAction({ id: 'thing.open', title: 'x', runs: 'machine', expose: ['ui', 'outside'], consent: true, run: () => {} }))).toThrow(/can't be exposed to outside agents/)
    // An extension's dispatch alike; and what records consent only for some params, for those.
    await expect(consent.dispatch('thing.allow', {}, {}, { extension: 'x' })).rejects.toMatchObject({ kind: 'consent' })
    consent.register({ ...defineAction({ id: 'thing.set', title: 'Set', runs: 'machine', expose: ['ui', 'cli'], run: () => 'set' }), consentIn: (params: { key?: string }) => params.key === 'door' ? 'Open the door' : undefined })
    await expect(consent.dispatch('thing.set', { key: 'door' }, {}, { extension: 'x' })).rejects.toMatchObject({ kind: 'consent', message: "Open the door: that's the user's consent to give, not an agent's" })
    await expect(consent.dispatch('thing.set', { key: 'door' }, {}, { from: 't1' })).rejects.toMatchObject({ kind: 'consent' })
    expect(await consent.dispatch('thing.set', { key: 'lamp' }, {}, { extension: 'x' })).toBe('set')
    expect(await consent.dispatch('thing.set', { key: 'door' }, {})).toBe('set')
    expect(consent.get('thing.set')).not.toHaveProperty('consentIn')
    // An outside agent alike: what it's offered may record consent for some params, and those aren't its to give.
    consent.register(defineAction({ id: 'thing.start', title: 'Start', runs: 'machine', expose: ['ui', 'cli', 'outside'], params: obj({ place: opt(str()) }), consentIn: ({ place }) => place ? 'Start it at a place' : undefined, run: () => 'started' }))
    await expect(consent.dispatch('thing.start', { place: 'vm' }, {}, { exposure: 'outside' })).rejects.toMatchObject({ kind: 'consent', message: expect.stringContaining('Start it at a place') })
    expect(await consent.dispatch('thing.start', {}, {}, { exposure: 'outside' })).toBe('started')
    expect(await consent.dispatch('thing.start', { place: 'vm' }, {}, { exposure: 'cli' })).toBe('started')
  })
})
