// A remote machine's profile UI runs here only for the exact sources allowed: the hash is the client's, over what it got.
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { collectProfileUi, filesOf, hashProfileUi, pointImports, type ProfileModule } from '../src/profile-ui.ts'
import { UiAllowStore } from '../src/ui-allowed.ts'

const served = (files: Record<string, string>) => async (_from: string, path: string): Promise<ProfileModule> => {
  const name = path.replace(/^\.\//, '')
  const found = [name, `${name}.ts`].find((p) => p in files)
  if (!found) throw new Error(`no ${path}`)
  return { path: found, code: files[found]! }
}

const DIR = '/home/me/.superego/profiles/p'
const own = (path: string) => ({ dir: DIR, path })

const profile = {
  'ui/badge.ts': `import { h } from 'superego/ui'\nimport { label } from './label.ts'\nexport default { name: 'badge', setup() {} }`,
  'ui/label.ts': `export const label = 'hi'`,
  'other.ts': `export const unused = 1`,
}

it('walks the imports, and hashes exactly what would run', async () => {
  const sources = await collectProfileUi(DIR, [own('./ui/badge.ts')], served(profile))
  expect([...sources.modules.keys()]).toEqual(['./ui/badge.ts', 'ui/label.ts'])
  expect(filesOf(sources)).toEqual([{ path: 'ui/badge.ts', size: profile['ui/badge.ts'].length }, { path: 'ui/label.ts', size: 25 }])
  const hash = await hashProfileUi(sources)
  expect(hash).toMatch(/^[0-9a-f]{64}$/)
  expect(await hashProfileUi(await collectProfileUi(DIR, [own('./ui/badge.ts')], served(profile)))).toBe(hash)
  // A file it doesn't import is no part of it.
  expect(await hashProfileUi(await collectProfileUi(DIR, [own('./ui/badge.ts')], served({ ...profile, 'other.ts': 'changed' })))).toBe(hash)
  // Any change to a module it runs is another hash, however deep.
  expect(await hashProfileUi(await collectProfileUi(DIR, [own('./ui/badge.ts')], served({ ...profile, 'ui/label.ts': `export const label = 'ho'` })))).not.toBe(hash)
  // So is another entry.
  expect(await hashProfileUi(await collectProfileUi(DIR, [own('./ui/badge.ts'), own('./other.ts')], served(profile)))).not.toBe(hash)
})

it("fetches the UI of a profile it extends from that one's folder, the app's named by its scope and name", async () => {
  const base = '/app/profiles/lead'
  const folders: Record<string, Record<string, string>> = {
    [DIR]: { 'ui.ts': `import { a } from './shared.ts'\nexport default {}`, 'shared.ts': 'export const a = 1' },
    [base]: { 'board.tsx': `import { b } from './shared.ts'\nexport default {}`, 'shared.ts': 'export const b = 2' },
  }
  const asked: string[] = []
  const sources = await collectProfileUi(DIR, [{ dir: base, path: './board.tsx', scope: 'app:lead' }, own('./ui.ts')], async (from, path) => {
    asked.push(`${from}:${path}`)
    return served(folders[from]!)(from, path)
  })
  expect(asked).toEqual([`${base}:./board.tsx`, `${base}:shared.ts`, `${DIR}:./ui.ts`, `${DIR}:shared.ts`])
  expect(filesOf(sources).map((f) => f.path)).toEqual(['app:lead/board.tsx', 'app:lead/shared.ts', 'shared.ts', 'ui.ts'])
  // The app's own in another folder (after an update) are the same sources.
  const moved = await collectProfileUi(DIR, [{ dir: '/elsewhere/lead', path: './board.tsx', scope: 'app:lead' }, own('./ui.ts')], async (from, path) => served(folders[from] ?? folders[base]!)(from, path))
  expect(await hashProfileUi(moved)).toBe(await hashProfileUi(sources))
  // Another profile's, by its folder: the same files from another folder are other sources.
  const user = await collectProfileUi(DIR, [{ dir: base, path: './board.tsx' }, own('./ui.ts')], async (from, path) => served(folders[from]!)(from, path))
  expect(filesOf(user).map((f) => f.path)).toEqual([`${base}/board.tsx`, `${base}/shared.ts`, 'shared.ts', 'ui.ts'])
  const elsewhere = await collectProfileUi(DIR, [{ dir: '/elsewhere/lead', path: './board.tsx' }, own('./ui.ts')], async (from, path) => served(folders[from] ?? folders[base]!)(from, path))
  expect(await hashProfileUi(elsewhere)).not.toBe(await hashProfileUi(user))
})

it("takes an older machine's entries, each a path in the profile's own folder", async () => {
  const asked: string[] = []
  const sources = await collectProfileUi(DIR, ['./ui/badge.ts'], async (from, path) => { asked.push(`${from}:${path}`); return served(profile)(from, path) })
  expect(sources.entries).toEqual([own('./ui/badge.ts')])
  expect(asked).toEqual([`${DIR}:./ui/badge.ts`, `${DIR}:ui/label.ts`])
  expect(await hashProfileUi(sources)).toBe(await hashProfileUi(await collectProfileUi(DIR, [own('./ui/badge.ts')], served(profile))))
})

it("allows one of the app's own profiles by its name, wherever an update put it", async () => {
  const store = new UiAllowStore(mkdtempSync(join(tmpdir(), 'ui-allowed-')))
  const lead = { scope: 'app' as const, name: 'lead', dir: '/app/builds/1/profiles/lead' }
  await store.allow({ machine: 'm1', profile: lead, hash: 'h1', files: [] })
  expect(store.allowed('m1', { ...lead, dir: '/app/builds/2/profiles/lead' }, 'h1')).toBe(true)
  // Yours of that name is another profile.
  expect(store.allowed('m1', { scope: 'user', name: 'lead', dir: '/app/builds/1/profiles/lead' }, 'h1')).toBe(false)
  // Allowed again from its new folder, it takes the old one's place.
  await store.allow({ machine: 'm1', profile: { ...lead, dir: '/app/builds/2/profiles/lead' }, hash: 'h2', files: [] })
  expect(store.list().map((a) => a.profile.dir)).toEqual(['/app/builds/2/profiles/lead'])
})

it('refuses imports a profile UI cannot make, and leaves out only the entry that makes one', async () => {
  const sources = await collectProfileUi(DIR, [own('./a.ts'), own('./ui/badge.ts')], served({ ...profile, 'a.ts': `import { label } from './ui/label.ts'\nimport x from 'https://evil.example/x.js'` }))
  expect(sources.problems).toEqual([expect.stringContaining("a.ts imports https://evil.example/x.js: a profile's UI can import")])
  expect(sources.entries).toEqual([own('./ui/badge.ts')])
  // What only the one left out fetched isn't in what's hashed: the same as had it never been listed.
  expect([...sources.modules.keys()]).toEqual(['./ui/badge.ts', 'ui/label.ts'])
  expect(await hashProfileUi(sources)).toBe(await hashProfileUi(await collectProfileUi(DIR, [own('./ui/badge.ts')], served(profile))))
})

it("says an entry that isn't served, and fetches the rest", async () => {
  const sources = await collectProfileUi(DIR, [own('./gone.ts'), own('./ui/badge.ts')], served(profile))
  expect(sources.problems).toEqual(['no ./gone.ts'])
  expect(sources.entries).toEqual([own('./ui/badge.ts')])
})

it('follows an import out of the folder by its path from it', async () => {
  const asked: string[] = []
  const files: Record<string, string> = {
    'ui.tsx': `export { default } from '../default/run/ui.tsx'`,
    '../default/run/ui.tsx': `import { label } from './label.ts'\nimport { deep } from '../../../shared/deep.ts'\nexport default { name: 'run', setup() {} }`,
    '../default/run/label.ts': `export const label = 1`,
    '../../shared/deep.ts': `export const deep = 1`,
  }
  const sources = await collectProfileUi(DIR, [own('./ui.tsx')], async (from, path) => { asked.push(path); return served(files)(from, path) })
  expect(sources.problems).toEqual([])
  expect(asked).toEqual(['./ui.tsx', '../default/run/ui.tsx', '../default/run/label.ts', '../../shared/deep.ts'])
})

it('reads imports as JavaScript does: an import split by a comment is one, an import commented out or in a string none', async () => {
  const code = `// import { old } from './old.ts'\nimport { label } from /* the label */ './label.ts'\nconst s = "import x from './str.ts'"\nexport const later = () => import('./later.ts')\n`
  const sources = await collectProfileUi(DIR, [own('./a.ts')], served({ 'a.ts': code, 'label.ts': `export const label = 1`, 'later.ts': `export {}` }))
  expect([...sources.modules.keys()]).toEqual(['./a.ts', 'label.ts', 'later.ts'])
  expect(pointImports({ path: 'a.ts', code }, (specifier) => `blob:${specifier}`)).toBe(code.replace(`/* the label */ './label.ts'`, `/* the label */ 'blob:./label.ts'`).replace(`import('./later.ts')`, `import('blob:./later.ts')`))
  // One whose path is worked out as it runs can't be fetched, hashed or pointed at.
  expect((await collectProfileUi(DIR, [own('./a.ts')], served({ 'a.ts': `const name = './b.ts'\nexport const b = () => import(name)` }))).problems)
    .toEqual([expect.stringContaining('a.ts:2 imports import(name)')])
})

it('allows a profile for one hash, forgets it on a change, and revokes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ui-allowed-'))
  const store = new UiAllowStore(dir)
  const ref = { scope: 'user' as const, name: 'default', dir: '/home/me/.superego/profiles/default' }
  expect(store.allowed('m1', ref, 'h1')).toBe(false)
  await store.allow({ machine: 'm1', profile: ref, hash: 'h1', files: [] })
  expect(store.allowed('m1', ref, 'h1')).toBe(true)
  // Only from that machine, and only those sources.
  expect(store.allowed('m2', ref, 'h1')).toBe(false)
  expect(store.allowed('m1', ref, 'h2')).toBe(false)
  // Kept on disk, for the app and the CLI alike.
  expect(new UiAllowStore(dir).allowed('m1', ref, 'h1')).toBe(true)
  expect(JSON.parse(readFileSync(join(dir, 'ui-allowed.json'), 'utf8'))).toHaveLength(1)
  // Allowing the changed sources replaces the old.
  await store.allow({ machine: 'm1', profile: ref, hash: 'h2', files: [] })
  expect(store.list()).toHaveLength(1)
  expect(store.allowed('m1', ref, 'h1')).toBe(false)
  await store.revoke('m1', ref.dir)
  expect(store.allowed('m1', ref, 'h2')).toBe(false)
  // A machine removed takes all of its with it.
  await store.allow({ machine: 'm1', profile: ref, hash: 'h3', files: [] })
  await store.allow({ machine: 'm1', profile: { ...ref, dir: '/other' }, hash: 'h3', files: [] })
  await store.revoke('m1')
  expect(store.list()).toEqual([])
})

it('remembers "Not now" for one hash, apart from the allowed list, until allowed or revoked', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ui-declined-'))
  const store = new UiAllowStore(dir)
  const ref = { scope: 'user' as const, name: 'default', dir: '/home/me/.superego/profiles/default' }
  await store.decline({ machine: 'm1', profile: ref, hash: 'h1', files: [{ path: 'ui/a.ts', size: 3 }] })
  expect(store.declined('m1', ref, 'h1')).toBe(true)
  // Declined is never allowed, and is kept in a file of its own: nothing reading the allowed list can mistake it.
  expect(store.allowed('m1', ref, 'h1')).toBe(false)
  expect(store.list()).toEqual([])
  expect(JSON.parse(readFileSync(join(dir, 'ui-declined.json'), 'utf8'))).toMatchObject([{ machine: 'm1', hash: 'h1' }])
  // Kept on disk.
  expect(new UiAllowStore(dir).declined('m1', ref, 'h1')).toBe(true)
  // Only for those sources: changed code is asked about again.
  expect(store.declined('m1', ref, 'h2')).toBe(false)
  expect(store.declined('m2', ref, 'h1')).toBe(false)
  // Allowing takes it out of the declined list, and declining again takes it out of the allowed one.
  await store.allow({ machine: 'm1', profile: ref, hash: 'h1', files: [] })
  expect(store.declinedList()).toEqual([])
  expect(store.allowed('m1', ref, 'h1')).toBe(true)
  await store.decline({ machine: 'm1', profile: ref, hash: 'h2', files: [] })
  expect(store.list()).toEqual([])
  expect(store.declinedList()).toHaveLength(1)
  // Revoke clears it too: the window asks again.
  await store.revoke('m1', ref.dir)
  expect(store.declinedList()).toEqual([])
  expect(new UiAllowStore(dir).declined('m1', ref, 'h2')).toBe(false)
})
