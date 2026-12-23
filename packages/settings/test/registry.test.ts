import { describe, expect, it, vi } from 'vitest'
import { declaredSpec, MemorySecretStore, MemorySettingsStore, SettingsRegistry } from '../src/index.ts'

const flush = () => new Promise((resolve) => setTimeout(resolve))

describe('SettingsRegistry', () => {
  it('reads defaults, validates and stores values, and notifies watchers', async () => {
    const store = new MemorySettingsStore()
    const settings = new SettingsRegistry(store)
    let changes = 0
    settings.onChange(() => changes++)
    let options = ['a', 'b']
    settings.register({ id: 's', title: 'S', settings: [
      { key: 'flag', title: 'Flag', default: false, type: { type: 'boolean' } },
      { key: 'pick', title: 'Pick', default: null, type: () => ({ type: 'choice', nullable: true, options: options.map((value) => ({ value, label: value })) }) },
      { key: 'n', title: 'N', default: 1, type: { type: 'number', min: 0, max: 3 } },
      { key: 'word', title: 'Word', default: '', type: { type: 'string' }, validate: (v) => / /.test(String(v)) ? 'one word' : undefined },
    ] })
    await flush()
    changes = 0
    expect(settings.get('flag')).toBe(false)

    await settings.set('flag', true)
    await settings.set('pick', 'b')
    await flush()
    expect(changes).toBeGreaterThan(0)
    expect(store.values).toEqual({ flag: true, pick: 'b' })

    await expect(settings.set('flag', 'yes')).rejects.toMatchObject({ kind: 'invalid_setting' })
    await expect(settings.set('n', 9)).rejects.toMatchObject({ kind: 'invalid_setting' })
    await expect(settings.set('pick', 'c')).rejects.toMatchObject({ kind: 'invalid_setting' })
    await expect(settings.set('word', 'two words')).rejects.toMatchObject({ kind: 'invalid_setting', message: 'Word: one word' })
    options = ['a', 'b', 'c']
    await settings.set('pick', 'c')
    await expect(settings.set('missing', 1)).rejects.toMatchObject({ kind: 'unknown_setting' })

    const snapshot = await settings.snapshot()
    expect(snapshot.values).toEqual({ flag: true, pick: 'c', n: 1, word: '' })
    expect(snapshot.sections[0]!.settings[1]).toMatchObject({ type: 'choice', options: [{ value: 'a' }, { value: 'b' }, { value: 'c' }] })
  })

  it('keeps values of sections that are not registered yet, and refuses duplicate keys', async () => {
    const settings = new SettingsRegistry(new MemorySettingsStore({ later: 'kept' }))
    const off = settings.register({ id: 'x', title: 'X', settings: [{ key: 'later', title: 'Later', default: '', type: { type: 'string' } }] })
    expect(settings.get('later')).toBe('kept')
    expect(() => settings.register({ id: 'y', title: 'Y', settings: [{ key: 'later', title: 'Again', default: '', type: { type: 'string' } }] })).toThrow()
    off()
    expect((await settings.snapshot()).sections).toEqual([])
  })
})

describe('profile', () => {
  it('offers the profiles its owner lists, and none, as a choice', async () => {
    const settings = new SettingsRegistry()
    settings.register({ id: 's', title: 'S', settings: [{ key: 'as', title: 'As', default: null, type: { type: 'profile', nullLabel: 'The default' } }] })
    expect((await settings.snapshot()).sections[0]!.settings[0]).toMatchObject({ type: 'choice', nullable: true, nullLabel: 'The default', options: [] })
    await expect(settings.set('as', 'lead')).rejects.toMatchObject({ kind: 'invalid_setting' })
    settings.profiles(() => [{ value: 'lead', label: 'lead' }])
    await settings.set('as', 'lead')
    await settings.set('as', null)
    expect((await settings.snapshot()).sections[0]!.settings[0]).toMatchObject({ options: [{ value: 'lead' }] })
  })

  it("is a machine's setting, not a window's", () => {
    expect(() => declaredSpec({ id: 's', title: 'S', settings: [{ key: 'as', title: 'As', default: null, type: 'profile' }] })).toThrow(/machine's setting/)
  })
})

describe('upsert', () => {
  it('replaces a section declared again, keeping stored values', async () => {
    const settings = new SettingsRegistry(new MemorySettingsStore({ 'threads.sort': 'status' }))
    const section = { id: 'threads', title: 'Sidebar', settings: [{ key: 'threads.sort', title: 'Sort', default: 'created', type: { type: 'choice' as const, options: [{ value: 'created', label: 'Newest' }, { value: 'status', label: 'Needs you' }] } }] }
    settings.upsert(section)
    settings.upsert({ ...section, title: 'Threads' })
    const snapshot = await settings.snapshot()
    expect(snapshot.sections.map((s) => s.title)).toEqual(['Threads'])
    expect(snapshot.values['threads.sort']).toBe('status')
  })

  it('takes a colour as the CSS it is', async () => {
    const settings = new SettingsRegistry()
    settings.register({ id: 'a', title: 'A', settings: [{ key: 'accent', title: 'Accent', default: '#2f5bd3', type: { type: 'color' } }] })
    await settings.set('accent', 'color(display-p3 0.155 0.319 0.654)')
    expect(settings.get('accent')).toBe('color(display-p3 0.155 0.319 0.654)')
    await expect(settings.set('accent', ' ')).rejects.toMatchObject({ kind: 'invalid_setting' })
    await expect(settings.set('accent', 3)).rejects.toMatchObject({ kind: 'invalid_setting' })
  })

  it('takes keymaps of shortcuts by action id', async () => {
    const settings = new SettingsRegistry()
    settings.register({ id: 'k', title: 'K', settings: [{ key: 'keys', title: 'Shortcuts', default: {}, type: { type: 'keymap' } }] })
    await settings.set('keys', { 'threads.rail': 'mod+shift+r', 'app.palette': null, 'x.plus': 'mod++' })
    expect(settings.get('keys')).toEqual({ 'threads.rail': 'mod+shift+r', 'app.palette': null, 'x.plus': 'mod++' })
    await expect(settings.set('keys', ['mod+k'])).rejects.toMatchObject({ kind: 'invalid_setting' })
    await expect(settings.set('keys', { 'a.b': 'mod+ k' })).rejects.toMatchObject({ kind: 'invalid_setting' })
    await expect(settings.set('keys', { 'a.b': 3 })).rejects.toMatchObject({ kind: 'invalid_setting' })
  })

  it('takes pins, each a thread by its machine and id', async () => {
    const settings = new SettingsRegistry()
    settings.register({ id: 'p', title: 'P', settings: [{ key: 'pins', title: 'Pinned threads', default: [], type: { type: 'pins' } }] })
    await settings.set('pins', [{ machine: 'local', thread: 'a' }, { machine: 'box', thread: 'b' }])
    expect(settings.get('pins')).toEqual([{ machine: 'local', thread: 'a' }, { machine: 'box', thread: 'b' }])
    await expect(settings.set('pins', { machine: 'local', thread: 'a' })).rejects.toMatchObject({ kind: 'invalid_setting' })
    await expect(settings.set('pins', [{ machine: 'local' }])).rejects.toMatchObject({ kind: 'invalid_setting' })
    await expect(settings.set('pins', [null])).rejects.toMatchObject({ kind: 'invalid_setting' })
  })

  it('moves a secret to another key once, set there before it is taken out of the old', async () => {
    const secrets = new MemorySecretStore()
    const settings = new SettingsRegistry(new MemorySettingsStore(), secrets)
    settings.register({ id: 'vms', title: 'VMs', settings: ['vms.key', 'vms.acme.key'].map((key) => ({ key, title: key, type: { type: 'secret' } })) })
    expect(await settings.moveSecret('vms.key', 'vms.acme.key')).toBe(false)
    await settings.setSecret('vms.key', 'abc')
    await expect(settings.moveSecret('vms.key', 'vms.nope')).rejects.toMatchObject({ kind: 'unknown_setting' })
    expect(secrets.values.get('vms.key')).toBe('abc')
    const heard: string[] = []
    settings.onSecretChange((key) => heard.push(key))
    expect(await settings.moveSecret('vms.key', 'vms.acme.key')).toBe(true)
    expect([...secrets.values]).toEqual([['vms.acme.key', 'abc']])
    expect(heard).toEqual(['vms.acme.key', 'vms.key'])
    // Cut short with it in both: finished. Another value there is never written over.
    await settings.setSecret('vms.key', 'abc')
    expect(await settings.moveSecret('vms.key', 'vms.acme.key')).toBe(true)
    await settings.setSecret('vms.key', 'other')
    await expect(settings.moveSecret('vms.key', 'vms.acme.key')).rejects.toMatchObject({ kind: 'conflict' })
    expect([...secrets.values]).toEqual([['vms.acme.key', 'abc'], ['vms.key', 'other']])
  })

  it('keeps a secret in its store: everyone else sees only whether it is set, and only setSecret changes it', async () => {
    const store = new MemorySettingsStore()
    const secrets = new MemorySecretStore()
    const settings = new SettingsRegistry(store, secrets)
    settings.register({ id: 'mail', title: 'Mail', settings: [{ key: 'mail.token', title: 'Token', type: { type: 'secret', placeholder: 'fmu1-…' } }] })
    const heard: string[] = []
    settings.onSecretChange((key) => heard.push(key))
    expect(settings.get('mail.token')).toBe(false)
    expect(settings.isSet('mail.token')).toBe(false)

    await settings.setSecret('mail.token', 'fmu1-very-secret\n')
    expect(secrets.values.get('mail.token')).toBe('fmu1-very-secret')
    expect(await settings.secret('mail.token')).toBe('fmu1-very-secret')
    expect(settings.get('mail.token')).toBe(true)
    expect(store.values).toEqual({})
    const snapshot = await settings.snapshot()
    expect(snapshot.values).toEqual({ 'mail.token': true })
    // Always the user's to set, whatever the extension said.
    expect(snapshot.sections[0]!.settings[0]).toEqual({ type: 'secret', placeholder: 'fmu1-…', key: 'mail.token', title: 'Token', default: false, consent: true })
    expect(JSON.stringify(snapshot)).not.toContain('very-secret')

    await expect(settings.set('mail.token', 'other')).rejects.toMatchObject({ kind: 'secret' })
    await expect(settings.setSecret('mail.token', '  ')).rejects.toMatchObject({ kind: 'invalid_setting' })
    await expect(settings.setSecret('mail.other', 'x')).rejects.toMatchObject({ kind: 'unknown_setting' })
    await settings.setSecret('mail.token', null)
    expect(settings.get('mail.token')).toBe(false)
    expect(heard).toEqual(['mail.token', 'mail.token'])

    // One whose extension is gone can still be cleared, never set.
    await secrets.set('gone.token', 'left behind')
    await settings.setSecret('gone.token', null)
    expect(secrets.values.size).toBe(0)
  })

  it("takes a secret's key only as letters, digits, dots, dashes and underscores: a keychain's command line has it as it is", () => {
    const settings = new SettingsRegistry(new MemorySettingsStore(), new MemorySecretStore())
    for (const key of ['mail.to ken', 'mail.token\nadd-generic-password', 'Mail.Token', '.mail', 'mail.tök', 'mail.token"'])
      expect(() => settings.register({ id: `s${key}`, title: 'S', settings: [{ key, title: 'Key', type: { type: 'secret' } }] })).toThrow(/a secret's key is lowercase letters/)
    expect(settings.spec('mail.to ken')).toBeUndefined()
    settings.register({ id: 'mail', title: 'Mail', settings: [{ key: 'mail.api_token-2', title: 'Key', type: { type: 'secret' } }] })
  })

  it("refuses a string setting that asks to be masked: a key is a secret, kept out of the settings", () => {
    const settings = new SettingsRegistry(new MemorySettingsStore(), new MemorySecretStore())
    expect(() => settings.register({ id: 'mail', title: 'Mail', settings: [{ key: 'mail.token', title: 'Token', type: { type: 'string', secret: true } as never, default: '' }] }))
      .toThrow(/make it \{ type: 'secret' \}/)
    expect(settings.spec('mail.token')).toBeUndefined()
  })

  it("says what's wrong with the whole secret store beside each secret, and lists those set that no setting asks for", async () => {
    const secrets = Object.assign(new MemorySecretStore(), { broken: undefined as string | undefined, problem() { return this.broken } })
    const settings = new SettingsRegistry(new MemorySettingsStore(), secrets)
    settings.register({ id: 'mail', title: 'Mail', settings: [{ key: 'mail.token', title: 'Token', type: { type: 'secret' } }, { key: 'mail.from', title: 'From', type: { type: 'string' }, default: '' }] })
    expect((await settings.snapshot()).sections[0]!.settings[0]!.problem).toBeUndefined()
    secrets.broken = "secrets.json can't be read"
    const [secret, plain] = (await settings.snapshot()).sections[0]!.settings
    expect(secret!.problem).toBe("secrets.json can't be read")
    expect(plain!.problem).toBeUndefined()

    await secrets.set('mail.token', 'x')
    await secrets.set('gone.token', 'y')
    await secrets.set('mail.from', 'z')
    expect(settings.leftoverSecrets()).toEqual(['gone.token', 'mail.from'])
  })

  it('refuses a secret where there is no secret store (a window\'s settings)', () => {
    const settings = new SettingsRegistry()
    expect(() => settings.register({ id: 'x', title: 'X', settings: [{ key: 'x.key', title: 'Key', type: { type: 'secret' } }] })).toThrow(/no secret store/)
    expect(() => declaredSpec({ id: 'y', title: 'Y', settings: [{ key: 'y.key', title: 'Key', type: 'secret', default: false }] })).toThrow(/machine's setting/)
  })

  it('moves a value kept with the settings into the secret store once its key is a secret (a masked string before)', async () => {
    const store = new MemorySettingsStore({ 'mail.token': 'fmu1-was-plain', 'mail.other': 'kept' })
    const secrets = new MemorySecretStore()
    const settings = new SettingsRegistry(store, secrets)
    const heard: string[] = []
    settings.onSecretChange((key) => heard.push(key))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    settings.register({ id: 'mail', title: 'Mail', settings: [{ key: 'mail.token', title: 'Token', type: { type: 'secret' } }] })
    await settings.close()
    log.mockRestore()
    expect(secrets.values.get('mail.token')).toBe('fmu1-was-plain')
    expect(store.values).toEqual({ 'mail.other': 'kept' })
    expect(settings.get('mail.token')).toBe(true)
    expect(heard).toEqual(['mail.token'])
  })

  it('keeps settings changed while a value moves into the secret store, and says so under it when the move fails', async () => {
    let release!: () => void
    const slow = new MemorySecretStore()
    const set = slow.set.bind(slow)
    slow.set = async (key, value) => { await new Promise<void>((resolve) => { release = resolve }); await set(key, value) }
    const store = new MemorySettingsStore({ 'mail.token': 'fmu1-was-plain' })
    const settings = new SettingsRegistry(store, slow)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    settings.register({ id: 'other', title: 'Other', settings: [{ key: 'other.x', title: 'X', default: 'a', type: { type: 'string' } }] })
    settings.register({ id: 'mail', title: 'Mail', settings: [{ key: 'mail.token', title: 'Token', type: { type: 'secret' } }] })
    await flush()
    const changing = settings.set('other.x', 'changed meanwhile')
    release()
    await changing
    await settings.close()
    log.mockRestore()
    expect(store.values).toEqual({ 'other.x': 'changed meanwhile' })
    expect(slow.values.get('mail.token')).toBe('fmu1-was-plain')

    const broken = new MemorySecretStore()
    broken.set = async () => { throw new Error('keychain locked') }
    const kept = new MemorySettingsStore({ 'mail.token': 'fmu1-was-plain' })
    const failing = new SettingsRegistry(kept, broken)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    failing.register({ id: 'mail', title: 'Mail', settings: [{ key: 'mail.token', title: 'Token', type: { type: 'secret' } }] })
    await failing.close()
    error.mockRestore()
    expect(kept.values).toEqual({ 'mail.token': 'fmu1-was-plain' })
    const [setting] = (await failing.snapshot()).sections[0]!.settings
    expect(setting!.problem).toMatch(/Couldn't move it into the secret store \(keychain locked\).*set it again here/)
  })

  it('says beside a secret where it is kept, and never quotes it in an error', async () => {
    const secrets = Object.assign(new MemorySecretStore(), { about: (key: string) => secrets.has(key) ? 'Kept in the macOS keychain.' : undefined })
    const settings = new SettingsRegistry(new MemorySettingsStore(), secrets)
    settings.register({ id: 'mail', title: 'Mail', settings: [
      { key: 'mail.token', title: 'Token', type: { type: 'secret' }, validate: (value) => String(value).startsWith('fmu1-') ? undefined : `${String(value)} isn't a Fastmail token` },
    ] })
    expect((await settings.snapshot()).sections[0]!.settings[0]!.note).toBeUndefined()
    await expect(settings.setSecret('mail.token', 'sk-wrong-kind')).rejects.toThrow("Token: ••• isn't a Fastmail token")
    await settings.setSecret('mail.token', 'fmu1-right')
    expect((await settings.snapshot()).sections[0]!.settings[0]!.note).toBe('Kept in the macOS keychain.')
  })
})

it('rewrites what it keeps once, for a migration, keys no setting declares too', async () => {
  const store = new MemorySettingsStore({ 'old.key': 1, kept: 'yes' })
  const registry = new SettingsRegistry(store)
  let heard = 0
  registry.onChange(() => heard++)
  await registry.migrate(({ 'old.key': _old, ...rest }) => ({ ...rest, 'new.key': 2 }))
  expect(store.load()).toEqual({ kept: 'yes', 'new.key': 2 })
  // Nothing to do: nothing saved.
  await registry.migrate(() => undefined)
  expect(store.load()).toEqual({ kept: 'yes', 'new.key': 2 })
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(heard).toBeGreaterThan(0)
})

describe('SettingsRegistry data', () => {
  it("keeps sections' data for watchers until what it depends on changes", async () => {
    const settings = new SettingsRegistry(new MemorySettingsStore())
    const reads = { plain: 0, reading: 0, slow: 0, said: 0 }
    settings.register({ id: 'a', title: 'A', settings: [{ key: 'a.on', title: 'On', default: false, type: { type: 'boolean' } }], data: () => { reads.plain++; return reads.plain } })
    settings.register({ id: 'b', title: 'B', settings: [], data: () => { reads.reading++; return settings.get<boolean>('a.on') } })
    settings.register({ id: 'c', title: 'C', settings: [{ key: 'c.n', title: 'N', default: 0, type: { type: 'number' } }], data: async () => { await flush(); reads.slow++; return reads.slow } })
    settings.register({ id: 'd', title: 'D', settings: [], dataReads: [], data: async () => { await flush(); reads.said++; return reads.said } })
    const count = () => ({ ...reads })
    await settings.snapshot({ cached: true })
    expect(count()).toEqual({ plain: 1, reading: 1, slow: 1, said: 1 })
    // Nothing changed: all kept.
    await settings.snapshot({ cached: true })
    expect(count()).toEqual({ plain: 1, reading: 1, slow: 1, said: 1 })
    // c's own value: c's, and the async one that doesn't say what it reads; not a's, b's (reads a.on) or d's.
    await settings.set('c.n', 2)
    await settings.snapshot({ cached: true })
    expect(count()).toEqual({ plain: 1, reading: 1, slow: 2, said: 1 })
    // a.on: a's (its own), b's (reads it), c's (unknown).
    await settings.set('a.on', true)
    const snapshot = await settings.snapshot({ cached: true })
    expect(count()).toEqual({ plain: 2, reading: 2, slow: 3, said: 1 })
    expect(snapshot.sections.find((s) => s.id === 'b')!.data).toBe(true)
    // One section invalidated: its alone; all of them: every one.
    settings.invalidate('d')
    await settings.snapshot({ cached: true })
    expect(count()).toEqual({ plain: 2, reading: 2, slow: 3, said: 2 })
    settings.invalidate()
    await settings.snapshot({ cached: true })
    expect(count()).toEqual({ plain: 3, reading: 3, slow: 4, said: 3 })
    // A snapshot that isn't a watcher's reads it all afresh.
    await settings.snapshot()
    expect(count()).toEqual({ plain: 4, reading: 4, slow: 5, said: 4 })
  })

  it("shares data being read between snapshots, and doesn't keep a failed read", async () => {
    const settings = new SettingsRegistry(new MemorySettingsStore())
    let reads = 0
    let fail = true
    settings.register({ id: 'a', title: 'A', settings: [], data: async () => { reads++; await flush(); if (fail) throw new Error('nope'); return reads } })
    await expect(settings.snapshot({ cached: true })).rejects.toThrow('nope')
    fail = false
    const [one, two] = await Promise.all([settings.snapshot({ cached: true }), settings.snapshot({ cached: true })])
    expect(reads).toBe(2)
    expect(one.sections[0]!.data).toBe(2)
    expect(two.sections[0]!.data).toBe(2)
  })
})

const switches = { id: 'extensions', title: 'Extensions', settings: ['on', 'other'].map(key => ({ key, title: key, default: false, type: { type: 'boolean' as const } })) }

it.each([true, false])('drains accepted changes against only committed values (first fails: %s)', async (fails) => {
  const store = new MemorySettingsStore({ old: 1 })
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const save = store.save.bind(store)
  const saves = vi.spyOn(store, 'save').mockImplementationOnce(async values => {
    await gate
    if (fails) throw new Error('disk full')
    await save(values)
  })
  const registry = new SettingsRegistry(store)
  const offers = () => registry.get<boolean>('on') ? ['enabled'] : []
  registry.register({ ...switches, data: offers })
  const warm = await registry.snapshot()
  const changed = vi.fn()
  registry.onChange(changed)
  const first = registry.change({ on: true, other: true })
  const second = registry.migrate(({ old, ...rest }) => ({ ...rest, moved: old! }))
  const closed = vi.fn()
  const closing = registry.close().then(closed)
  await expect(registry.set('on', false)).rejects.toMatchObject({ kind: 'closing' })
  await flush()
  expect(closed).not.toHaveBeenCalled()
  expect(offers()).toEqual([])
  expect(await registry.snapshot({ cached: true })).toEqual(warm)
  expect(saves).toHaveBeenCalledTimes(1)
  release()
  if (fails) await expect(first).rejects.toThrow('disk full')
  else await first
  await closing
  expect(store.load()).toEqual(fails ? { moved: 1 } : { moved: 1, on: true, other: true })
  await second
  expect(changed).toHaveBeenCalledTimes(fails ? 1 : 2)
  expect(new SettingsRegistry(store).isSet('on')).toBe(!fails)
})

it('does not carry a failed migration into a later set', async () => {
  const store = new MemorySettingsStore({ old: true })
  const registry = new SettingsRegistry(store)
  registry.register(switches)
  vi.spyOn(store, 'save').mockRejectedValueOnce(new Error('full'))
  await expect(registry.migrate(() => ({}))).rejects.toThrow('full')
  await registry.set('on', true)
  expect(store.load()).toEqual({ old: true, on: true })
})

it('retains a failed cleanup for retry and drains the entire secret write on close', async () => {
  const store = new MemorySettingsStore({ token: 'old' })
  const registry = new SettingsRegistry(store, new MemorySecretStore())
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const saves = vi.spyOn(store, 'save').mockRejectedValueOnce(new Error('full'))
  registry.register({ id: 'mail', title: 'Mail', settings: [{ key: 'token', title: 'Token', type: { type: 'secret' } }] })
  await flush()
  expect(error).toHaveBeenCalledOnce()
  error.mockRestore()
  expect((await registry.snapshot()).sections[0]!.settings[0]!.problem).toMatch(/full/)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  saves.mockImplementationOnce(async values => { await gate; store.values = values })
  const retry = registry.setSecret('token', 'new')
  const closed = vi.fn()
  const closing = registry.close().then(closed)
  await flush()
  expect(closed).not.toHaveBeenCalled()
  release()
  await closing
  expect(store.load()).toEqual({})
  await retry
})

it('preflights every key before replacing a section and retires even a reused spec’s disposer', async () => {
  const registry = new SettingsRegistry()
  const stale = registry.register(switches)
  const key = switches.settings[0]!
  const before = await registry.snapshot()
  const changed = vi.fn()
  registry.onChange(changed)
  expect(() => registry.upsert({ ...switches, settings: [key, { key: 'token', title: 'Token', type: { type: 'secret' } }] })).toThrow(/secret store/)
  expect(registry.spec(key.key)).toBe(key)
  expect(() => registry.upsert({ ...switches, settings: [key, key] })).toThrow(/already registered/)
  expect(await registry.snapshot()).toEqual(before)
  expect(changed).not.toHaveBeenCalled()
  registry.upsert(switches)
  stale()
  expect(await registry.snapshot()).toEqual(before)
})

it('keeps the current value across restart if legacy cleanup blocks a clear', async () => {
  const store = new MemorySettingsStore({ token: 'old' })
  const secrets = new MemorySecretStore()
  await secrets.set('token', 'current')
  const open = () => {
    const registry = new SettingsRegistry(store, secrets)
    registry.register({ id: 'mail', title: 'Mail', settings: [{ key: 'token', title: 'Token', type: { type: 'secret' } }] })
    return registry
  }
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(store, 'save').mockRejectedValueOnce(new Error('full')).mockRejectedValueOnce(new Error('full'))
  const registry = open()
  const heard = vi.fn()
  registry.onSecretChange(heard)
  try {
    await expect(registry.setSecret('token', null)).rejects.toThrow('full')
    expect(error).toHaveBeenCalledOnce()
  } finally { error.mockRestore() }
  await registry.close()
  const before = registry.get('token')
  const reopened = open()
  await reopened.close()
  expect([before, reopened.get('token')]).toEqual([true, true])
  expect(await reopened.secret('token')).toBe('current')
  expect(heard).not.toHaveBeenCalled()
  expect(store.load()).toEqual({})
})
