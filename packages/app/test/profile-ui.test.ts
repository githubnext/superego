// A profile's UI is let go of only when the profile can't run (gone, broken, no longer allowed), not on errors that
// pass: the machine away, busy with another profile's run, a token not taken yet. Another machine's
// runs only once this computer allowed exactly the sources the window received.
import { beforeEach, expect, it, vi } from 'vitest'
import { RpcError } from '@superegotools/protocol'
import { collectProfileUi, entryOf, hashProfileUi, type AllowedUi } from '@superegotools/client/profile-ui'
import type { SuperegoBridge, SuperegoEvent } from '../src/shared/bridge.ts'
import { declineUi, dismissRevokedUi, ensureProfileUi, loadListedProfileUis, pendingUi, pendingUis, reopenUi, resetProfileUi, revokedUi, setLoader, unloadedUis } from '../src/renderer/profile-ui.ts'

let answer: () => unknown
let moduleError: RpcError | undefined
let files: Record<string, string>
let allowed: AllowedUi[]
let declined: AllowedUi[]
let listeners: ((event: SuperegoEvent) => void)[]
/** The daemon is of a build before `profile-ui-extends`: entries are paths, and `profile.module` reads no `from`. */
let older: boolean
beforeEach(() => {
  resetProfileUi()
  moduleError = undefined
  older = false
  files = {}
  allowed = []
  declined = []
  listeners = []
  const bridge: Partial<SuperegoBridge> = {
    async call(machine, method, params) {
      if (machine === 'app' && method === 'profileUi.allowed') return allowed
      if (machine === 'app' && method === 'profileUi.declined') return declined
      // Entries as paths in the profile's own folder, or as given (another's: `{ dir, path }`).
      if (method === 'profile.ui') {
        const said = answer() as { hash: string; entries: (string | { dir: string; path: string })[] }
        if (older) return said
        return { ...said, entries: said.entries.map((path) => typeof path === 'string' ? { dir: (params as { dir: string }).dir, path } : path) }
      }
      if (method === 'profile.module') {
        if (moduleError) throw moduleError
        const { dir, from: given, path: asked } = params as { dir: string; from: string; path: string }
        const from = older ? dir : given
        const path = asked.replace(/^\.\//, '')
        // Another profile's files by their full path.
        const file = from === dir ? path : `${from}/${path}`
        if (!(file in files)) throw new RpcError('not_found', file)
        return { path, code: files[file] }
      }
      throw new Error(`unexpected ${method}`)
    },
    onEvent(listener) { listeners.push(listener); return () => {} },
  }
  ;(globalThis as { window?: unknown }).window = { superego: bridge }
  // No DOM to load modules from blob URLs: an extension per entry, named for the code it would run.
  setLoader(async (_profile, sources) => sources.entries.map((entry) => ({ name: sources.modules.get(entryOf(sources, entry))!.code, setup() {} })))
})

let n = 0
const profile = () => ({ scope: 'user' as const, name: 'p', dir: `/profiles/p${++n}` })
/** The app's allowed list changing, as it tells every window; and the window settling to it. */
const allowList = async (list: AllowedUi[]) => {
  allowed = list
  for (const listener of listeners) listener({ machine: 'app', method: 'profileUi.allowed', params: list })
  await new Promise((resolve) => setTimeout(resolve, 10))
}
const hashOf = async (dir: string, entries: string[]) => hashProfileUi(await collectProfileUi(dir, entries.map((path) => ({ dir, path })), async (_from, path) => ({ path: path.replace(/^\.\//, ''), code: files[path.replace(/^\.\//, '')]! })))

it('keeps the UI through errors that pass, and lets go of it once the profile is gone', async () => {
  const registry = { installProfile: vi.fn() }
  const p = profile()
  answer = () => ({ hash: 'h1', entries: [] })
  await ensureProfileUi(registry, 'm', p)
  expect(registry.installProfile).toHaveBeenCalledTimes(1)
  // The same version again installs nothing.
  await ensureProfileUi(registry, 'm', p)
  expect(registry.installProfile).toHaveBeenCalledTimes(1)
  for (const kind of ['busy', 'unauthorized', 'disconnected', 'restarting', 'internal', 'timeout']) {
    answer = () => { throw new RpcError(kind, kind) }
    await expect(ensureProfileUi(registry, 'm', p)).rejects.toThrow(kind)
  }
  expect(registry.installProfile).toHaveBeenCalledTimes(1)
  for (const kind of ['not_found', 'invalid', 'profile_not_allowed']) {
    const q = profile()
    answer = () => ({ hash: 'h1', entries: [] })
    await ensureProfileUi(registry, 'm', q)
    registry.installProfile.mockClear()
    answer = () => { throw new RpcError(kind, kind) }
    await expect(ensureProfileUi(registry, 'm', q)).rejects.toThrow(kind)
    expect(registry.installProfile).toHaveBeenCalledWith('m', q, [])
  }
})

it("says why a profile's UI didn't load, until it does", async () => {
  const registry = { installProfile: vi.fn() }
  const p = profile()
  files = { 'ui/a.ts': 'broken code' }
  answer = () => ({ hash: 'v1', entries: ['./ui/a.ts'] })
  setLoader(async () => { throw new SyntaxError("The requested module 'superego/ui' does not provide an export named 'Nope'") })
  await expect(ensureProfileUi(registry, 'local', p)).rejects.toThrow(/Nope/)
  expect(registry.installProfile).not.toHaveBeenCalled()
  expect([...unloadedUis().values()]).toEqual([{ machine: 'local', profile: p, problems: ["Its UI didn’t load: The requested module 'superego/ui' does not provide an export named 'Nope'"] }])
  // Fixed: it loads, and nothing's said any more.
  setLoader(async (_profile, sources) => sources.entries.map(() => ({ name: 'fixed', setup() {} })))
  answer = () => ({ hash: 'v2', entries: ['./ui/a.ts'] })
  await ensureProfileUi(registry, 'local', p)
  expect(registry.installProfile).toHaveBeenCalledTimes(1)
  expect(unloadedUis().size).toBe(0)
})

it("loads the rest of a profile's UI without a file that isn't served or doesn't load, saying why", async () => {
  const registry = { installProfile: vi.fn() }
  const p = profile()
  files = { 'ui/a.ts': 'a', 'ui/b.ts': 'b', 'ui/c.ts': `import x from 'lodash'` }
  answer = () => ({ hash: 'v1', entries: ['./ui/gone.ts', './ui/a.ts', './ui/b.ts', './ui/c.ts'] })
  // b's module throws as it runs.
  setLoader(async (_profile, sources, problem) => sources.entries.flatMap((entry) => {
    const code = sources.modules.get(entryOf(sources, entry))!.code
    if (code === 'b') { problem(`${entry.path}: b is broken`); return [] }
    return [{ name: code, setup() {} }]
  }))
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  await ensureProfileUi(registry, 'local', p)
  expect(registry.installProfile).toHaveBeenCalledWith('local', p, [expect.objectContaining({ name: 'a' })])
  const problems = ['Its UI didn’t load: ui/gone.ts', expect.stringMatching(/^Its UI didn’t load: ui\/c\.ts imports lodash/), 'Its UI didn’t load: ./ui/b.ts: b is broken']
  expect([...unloadedUis().values()]).toEqual([{ machine: 'local', profile: p, problems }])
  // In the console too, each once.
  expect(errors.mock.calls.map((call) => call[0])).toEqual(problems.map((problem) => typeof problem === 'string' ? `The p profile's UI: ${problem}` : expect.stringContaining('ui/c.ts imports lodash')))
  errors.mockRestore()
})

it("runs this computer's profile UI on its daemon's say", async () => {
  const registry = { installProfile: vi.fn() }
  const p = profile()
  files = { 'ui/a.ts': 'local code' }
  answer = () => ({ hash: 'v1', entries: ['./ui/a.ts'] })
  await ensureProfileUi(registry, 'local', p)
  expect(registry.installProfile).toHaveBeenCalledWith('local', p, [expect.objectContaining({ name: 'local code' })])
  expect(pendingUi('local', p.dir)).toBeUndefined()
})

it("runs the UI of an older machine's profile: its entries paths, its modules from the profile's folder", async () => {
  const registry = { installProfile: vi.fn() }
  const p = profile()
  older = true
  files = { 'ui/a.ts': `import { b } from './b.ts'\nold code`, 'ui/b.ts': 'export const b = 1' }
  answer = () => ({ hash: 'v1', entries: ['./ui/a.ts'] })
  await ensureProfileUi(registry, 'local', p)
  expect(registry.installProfile).toHaveBeenCalledWith('local', p, [expect.objectContaining({ name: expect.stringContaining('old code') })])
})

it("runs the UI of the profiles it extends too, each module from its own profile's folder", async () => {
  const registry = { installProfile: vi.fn() }
  const p = profile()
  const base = '/app/profiles/lead'
  files = { 'ui.ts': 'own code', [`${base}/board.tsx`]: `import { b } from './shared.ts'\nboard code`, [`${base}/shared.ts`]: 'export const b = 1' }
  answer = () => ({ hash: 'v1', entries: [{ dir: base, path: './board.tsx' }, './ui.ts'] })
  await ensureProfileUi(registry, 'remote', p)
  // Named in full where they're another profile's: what this computer is asked to allow says whose each file is.
  const pending = pendingUi('remote', p.dir)!
  expect(pending.files.map((f) => f.path)).toEqual([`${base}/board.tsx`, `${base}/shared.ts`, 'ui.ts'])
  expect(pending.code(`${base}/shared.ts`)).toBe('export const b = 1')
  await allowList([{ machine: 'remote', profile: p, hash: pending.hash, files: [], at: 0 }])
  // The base's half first, then its own.
  expect(registry.installProfile).toHaveBeenLastCalledWith('remote', p, [expect.objectContaining({ name: files[`${base}/board.tsx`] }), expect.objectContaining({ name: 'own code' })])
})

it("runs another machine's profile UI only once allowed here, for exactly those sources", async () => {
  const registry = { installProfile: vi.fn() }
  const p = profile()
  files = { 'ui/a.ts': `import { b } from '../b.ts'`, 'b.ts': 'export const b = 1' }
  answer = () => ({ hash: 'v1', entries: ['./ui/a.ts'] })
  // Not allowed: nothing runs, and it waits for a say, with what it is.
  await ensureProfileUi(registry, 'remote', p)
  expect(registry.installProfile).not.toHaveBeenCalled()
  const pending = pendingUi('remote', p.dir)!
  expect(pending.files.map((f) => f.path)).toEqual(['b.ts', 'ui/a.ts'])
  expect(pending.code('b.ts')).toBe('export const b = 1')
  const hash = await hashOf(p.dir, ['./ui/a.ts'])
  expect(pending.hash).toBe(hash)

  // A hash the machine reports means nothing: allowing another hash runs nothing.
  await allowList([{ machine: 'remote', profile: p, hash: 'v1', files: [], at: 0 }])
  expect(registry.installProfile).not.toHaveBeenCalled()
  // Allowed for what the window received (on another machine's say, too: no).
  await allowList([{ machine: 'other', profile: p, hash, files: [], at: 0 }])
  expect(registry.installProfile).not.toHaveBeenCalled()
  await allowList([{ machine: 'remote', profile: p, hash, files: [], at: 0 }])
  expect(registry.installProfile).toHaveBeenLastCalledWith('remote', p, [expect.objectContaining({ name: files['ui/a.ts'] })])
  expect(pendingUi('remote', p.dir)).toBeUndefined()

  // A source changes there: it stops running, and waits for a say again.
  registry.installProfile.mockClear()
  files['b.ts'] = 'export const b = 2'
  answer = () => ({ hash: 'v2', entries: ['./ui/a.ts'] })
  await ensureProfileUi(registry, 'remote', p)
  expect(registry.installProfile).toHaveBeenCalledWith('remote', p, [])
  expect(pendingUi('remote', p.dir)?.hash).not.toBe(hash)
  expect(revokedUi()).toEqual([])

  // Allowed again, then revoked: what it registered is taken out at once, and, as its code ran here, a reload offered.
  const again = await hashOf(p.dir, ['./ui/a.ts'])
  await allowList([{ machine: 'remote', profile: p, hash: again, files: [], at: 0 }])
  expect(registry.installProfile).toHaveBeenLastCalledWith('remote', p, [expect.anything()])
  await allowList([])
  expect(registry.installProfile).toHaveBeenLastCalledWith('remote', p, [])
  expect(revokedUi()).toEqual([{ machine: 'remote', profile: p }])
  // Later: no longer offered.
  dismissRevokedUi(revokedUi())
  expect(revokedUi()).toEqual([])
  // Allowed again: running, so nothing to reload for; revoked again, offered again.
  await allowList([{ machine: 'remote', profile: p, hash: again, files: [], at: 0 }])
  await allowList([])
  expect(revokedUi()).toHaveLength(1)
  await allowList([{ machine: 'remote', profile: p, hash: again, files: [], at: 0 }])
  expect(revokedUi()).toEqual([])
})

it('offers no reload for UI revoked before it ever ran', async () => {
  const registry = { installProfile: vi.fn() }
  const p = profile()
  files = { 'a.ts': 'code' }
  answer = () => ({ hash: 'v1', entries: ['./a.ts'] })
  await ensureProfileUi(registry, 'remote', p)
  await allowList([])
  expect(registry.installProfile).not.toHaveBeenCalled()
  expect(revokedUi()).toEqual([])
})

it('allowed already: runs at once, without asking', async () => {
  const registry = { installProfile: vi.fn() }
  const p = profile()
  files = { 'a.ts': 'code' }
  allowed = [{ machine: 'remote', profile: p, hash: await hashOf(p.dir, ['./a.ts']), files: [], at: 0 }]
  answer = () => ({ hash: 'v1', entries: ['./a.ts'] })
  await ensureProfileUi(registry, 'remote', p)
  expect(registry.installProfile).toHaveBeenCalledWith('remote', p, [expect.objectContaining({ name: 'code' })])
})

it('remembers "Not now" for those sources: asks again when they change, when revoked, or from the header', async () => {
  const registry = { installProfile: vi.fn() }
  const p = profile()
  files = { 'a.ts': 'code' }
  const hash = await hashOf(p.dir, ['./a.ts'])
  // Put off on this computer before (in another window, or before a restart): not asked again.
  declined = [{ machine: 'remote', profile: p, hash, files: [], at: 0 }]
  answer = () => ({ hash: 'v1', entries: ['./a.ts'] })
  await ensureProfileUi(registry, 'remote', p)
  expect(registry.installProfile).not.toHaveBeenCalled()
  expect(pendingUi('remote', p.dir)).toMatchObject({ hash, declined: true })
  // The header's marker asks again, in this window; Not now puts it off again.
  reopenUi(pendingUi('remote', p.dir)!, true)
  expect(pendingUi('remote', p.dir)?.declined).toBe(false)
  declineUi(pendingUi('remote', p.dir)!)
  expect(pendingUi('remote', p.dir)?.declined).toBe(true)

  // Revoked (the app clears it): asked again.
  for (const listener of listeners) listener({ machine: 'app', method: 'profileUi.declined', params: [] })
  expect(pendingUi('remote', p.dir)?.declined).toBe(false)

  // Put off again, then the sources change there: asked about the new ones.
  declineUi(pendingUi('remote', p.dir)!)
  files['a.ts'] = 'changed'
  answer = () => ({ hash: 'v2', entries: ['./a.ts'] })
  await ensureProfileUi(registry, 'remote', p)
  expect(pendingUi('remote', p.dir)).toMatchObject({ hash: await hashOf(p.dir, ['./a.ts']), declined: false })
})

it.each([true, false])('refreshes once after a slow project import only if the listing is current (%s)', async (current) => {
  const registry = { installProfile: vi.fn() }
  const p = { ...profile(), scope: 'project' as const }
  let start!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { start = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  let reads = 0
  files = { 'a.ts': 'old' }
  answer = () => { reads++; return { hash: files['a.ts'], entries: ['./a.ts'] } }
  setLoader(async (_profile, sources) => {
    start()
    await gate
    return [{ name: [...sources.modules.values()][0]!.code, setup() {} }]
  })
  let alive = true
  const list = () => loadListedProfileUis(registry, 'local', [p], () => alive)
  const first = list()
  await started
  files['a.ts'] = 'new'
  const pending = [list(), list()]
  alive = current
  release()
  await Promise.all([first, ...pending])
  expect(registry.installProfile.mock.calls.at(-1)?.[2][0].name).toBe(current ? 'new' : 'old')
  expect(reads).toBe(current ? 2 : 1)
})

it("loads listed threads' profile UIs once per profile; another machine's only if allowed there before", async () => {
  const registry = { installProfile: vi.fn() }
  let asked = 0
  files = { 'ui/a.ts': 'listed code' }
  answer = () => { asked++; return { hash: 'v1', entries: ['./ui/a.ts'] } }
  const [p, q] = [profile(), profile()]
  // Two asking at once for one profile: fetched once.
  await Promise.all([loadListedProfileUis(registry, 'local', [p, q]), loadListedProfileUis(registry, 'local', [p])])
  expect(asked).toBe(2)
  expect(registry.installProfile.mock.calls.map(([m, ref]) => [m, ref.dir]).sort()).toEqual([['local', p.dir], ['local', q.dir]].sort())

  // Another machine's, never allowed here: not even fetched (a thread of it shown asks).
  registry.installProfile.mockClear(); asked = 0
  const r = profile()
  await loadListedProfileUis(registry, 'remote', [r])
  expect(asked).toBe(0)
  expect(pendingUi('remote', r.dir)).toBeUndefined()
  // Allowed before, for these sources: runs at once. For other sources: fetched, and waits to be allowed again.
  const s = profile()
  const hash = await hashOf(p.dir, ['./ui/a.ts'])
  await allowList([{ machine: 'remote', profile: r, hash, files: [], at: 1 }, { machine: 'remote', profile: s, hash: 'old', files: [], at: 1 }])
  await loadListedProfileUis(registry, 'remote', [r, s])
  expect(registry.installProfile).toHaveBeenCalledTimes(1)
  expect(registry.installProfile.mock.calls[0]![1]).toBe(r)
  expect(pendingUi('remote', s.dir)?.hash).toBe(hash)

  // A profile gone from under a listed thread: let be, without a word.
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  answer = () => { throw new RpcError('not_found', 'gone') }
  await loadListedProfileUis(registry, 'local', [profile()])
  expect(error).not.toHaveBeenCalled()
  error.mockRestore()
})

it("lists a machine's UIs waiting to be allowed: with a thread, its profile's and the installed extensions'", async () => {
  const registry = { installProfile: vi.fn() }
  const [own, other] = [profile(), profile()]
  const extension = { ...profile(), name: 'board', extension: true as const }
  files = { 'a.ts': 'code' }
  answer = () => ({ hash: 'v1', entries: ['./a.ts'] })
  for (const p of [other, extension, own]) await ensureProfileUi(registry, 'remote', p)
  await ensureProfileUi(registry, 'elsewhere', profile())
  expect(pendingUis('remote').map((p) => p.profile.dir).sort()).toEqual([own.dir, other.dir, extension.dir].sort())
  // The thread's own profile first.
  expect(pendingUis('remote', { profile: own }).map((p) => p.profile.dir)).toEqual([own.dir, extension.dir])
  expect(pendingUis('remote', { profile: undefined }).map((p) => p.profile.dir)).toEqual([extension.dir])
  // Allowed: no longer waiting.
  await allowList([{ machine: 'remote', profile: extension, hash: pendingUi('remote', extension.dir)!.hash, files: [], at: 0 }])
  expect(pendingUis('remote', { profile: own }).map((p) => p.profile.dir)).toEqual([own.dir])
})

it('keeps a local registration on a syntax error but not a denied module or a removed entry', async () => {
  const registry = { installProfile: vi.fn() }
  const p = { ...profile(), scope: 'project' as const }
  files = { 'a.ts': 'one' }
  answer = () => ({ hash: 'one', entries: ['./a.ts'] })
  await ensureProfileUi(registry, 'local', p)
  answer = () => ({ hash: 'two', entries: ['./a.ts'] })
  setLoader(async (_p, _sources, problem) => { problem('bad syntax', new SyntaxError()); return [] })
  await ensureProfileUi(registry, 'local', p)
  expect(registry.installProfile).toHaveBeenCalledTimes(1)
  expect([...unloadedUis().values()][0]?.problems).toEqual(['Its UI didn’t load: bad syntax'])
  moduleError = new RpcError('profile_not_allowed', 'changed during fetch', { data: { dir: p.dir, hash: 'new' } })
  await expect(ensureProfileUi(registry, 'local', p)).rejects.toThrow('changed during fetch')
  expect(registry.installProfile).toHaveBeenLastCalledWith('local', p, [])
  expect([...unloadedUis().values()][0]?.approvalHash).toBe('new')
  moduleError = undefined
  setLoader(async () => [{ name: 'fixed', setup() {} }])
  await ensureProfileUi(registry, 'local', p)
  answer = () => ({ hash: 'three', entries: [] })
  await ensureProfileUi(registry, 'local', p)
  expect(registry.installProfile).toHaveBeenLastCalledWith('local', p, [])
  expect(unloadedUis().size).toBe(0)
})

it('never retains remote registrations when replacement sources cannot compile', async () => {
  const registry = { installProfile: vi.fn() }
  const p = profile()
  files = { 'a.ts': 'code' }
  allowed = [{ machine: 'remote', profile: p, hash: await hashOf(p.dir, ['./a.ts']), files: [], at: 0 }]
  answer = () => ({ hash: 'one', entries: ['./a.ts'] })
  await ensureProfileUi(registry, 'remote', p)
  expect(registry.installProfile).toHaveBeenLastCalledWith('remote', p, [expect.anything()])
  answer = () => ({ hash: 'two', entries: ['./a.ts'] })
  moduleError = new RpcError('invalid', 'a.ts: Unexpected token')
  await ensureProfileUi(registry, 'remote', p)
  expect(registry.installProfile).toHaveBeenLastCalledWith('remote', p, [])
  expect(pendingUi('remote', p.dir)).toBeUndefined()
})

it('does not install remote UI revoked while its modules are loading', async () => {
  const registry = { installProfile: vi.fn() }
  const p = profile()
  files = { 'a.ts': 'code' }
  answer = () => ({ hash: 'one', entries: ['./a.ts'] })
  allowed = [{ machine: 'remote', profile: p, hash: await hashOf(p.dir, ['./a.ts']), files: [], at: 0 }]
  setLoader(async () => {
    await allowList([])
    return [{ name: 'revoked', setup() {} }]
  })
  await ensureProfileUi(registry, 'remote', p)
  expect(registry.installProfile).not.toHaveBeenCalled()
  expect(pendingUi('remote', p.dir)).toBeDefined()
  expect(revokedUi()).toEqual([{ machine: 'remote', profile: p }])
})

it('does not offer approval for another directory or an unknown revision', async () => {
  const p = { ...profile(), scope: 'project' as const }
  for (const data of [{ dir: '/another', hash: 'one' }, { dir: p.dir }]) {
    answer = () => { throw new RpcError('profile_not_allowed', 'review', { data }) }
    await expect(ensureProfileUi({ installProfile: vi.fn() }, 'local', p)).rejects.toThrow('review')
    expect([...unloadedUis().values()][0]?.approvalHash).toBeUndefined()
  }
})

it('does not retain removed entries when another declared entry fails preflight', async () => {
  const registry = { installProfile: vi.fn() }
  const p = profile()
  files = { 'a.ts': 'one', 'b.ts': 'two' }
  answer = () => ({ hash: 'one', entries: ['./a.ts', './b.ts'] })
  await ensureProfileUi(registry, 'local', p)
  answer = () => ({ hash: 'two', entries: [], failed: [{ dir: p.dir, path: './a.ts', error: "a.ts doesn't compile: syntax error" }] })
  await ensureProfileUi(registry, 'local', p)
  expect(registry.installProfile).toHaveBeenLastCalledWith('local', p, [])
})
