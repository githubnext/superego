// A renamed bundled extension (renamed.ts): what a machine kept under its old name (settings, whether it's on, secrets,
// its data folder) moved to the new as the daemon starts, what the new name has already kept winning; and a thread's
// state with it, its panes and its `without` moved as the thread is read.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { MemorySecretStore, MemorySettingsStore } from '@superegotools/settings'
import type { ThreadMeta } from '../src/host.ts'
import { moveRenamed, renameIn } from '../src/renamed.ts'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-renamed-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

it("moves a machine's settings, secrets and data folder to the new name", async () => {
  const store = new MemorySettingsStore({ 'studio.image-model': 'gpt-image-1', 'extensions.studio': false, 'terminal.font': 'Menlo', 'old.studio.x': 1 })
  const secrets = new MemorySecretStore()
  await secrets.set('studio.openai-key', 'sk-old')
  await mkdir(join(dir, 'extensions', 'studio', 'snapshots'), { recursive: true })
  await writeFile(join(dir, 'extensions', 'studio', 'snapshots', 'r1a.png'), 'png')

  await moveRenamed(dir, store, secrets, { studio: 'canvas' })
  expect(store.load()).toEqual({ 'canvas.image-model': 'gpt-image-1', 'extensions.canvas': false, 'terminal.font': 'Menlo', 'old.studio.x': 1 })
  expect(secrets.keys()).toEqual(['canvas.openai-key'])
  expect(await secrets.get('canvas.openai-key')).toBe('sk-old')
  expect(await readFile(join(dir, 'extensions', 'canvas', 'snapshots', 'r1a.png'), 'utf8')).toBe('png')

  // Again, with nothing left under the old name: nothing moves.
  await moveRenamed(dir, store, secrets, { studio: 'canvas' })
  expect(store.load()['canvas.image-model']).toBe('gpt-image-1')
})

it('keeps what the new name has already, and lets the old go', async () => {
  const store = new MemorySettingsStore({ 'studio.image-model': 'old', 'canvas.image-model': 'new' })
  const secrets = new MemorySecretStore()
  await secrets.set('studio.openai-key', 'sk-old')
  await secrets.set('canvas.openai-key', 'sk-new')
  await mkdir(join(dir, 'extensions', 'studio'), { recursive: true })
  await mkdir(join(dir, 'extensions', 'canvas'), { recursive: true })
  await moveRenamed(dir, store, secrets, { studio: 'canvas' })
  expect(store.load()).toEqual({ 'canvas.image-model': 'new' })
  expect(await secrets.get('canvas.openai-key')).toBe('sk-new')
  expect(secrets.has('studio.openai-key')).toBe(false)
})

it("moves a thread's state, panes and without to the new name", () => {
  const meta: ThreadMeta = {
    title: 't', cwd: '/', createdAt: 0, ext: { studio: { title: 'heroes' }, git: { a: 1 } }, without: ['studio', 'terminal'],
    panes: [{ id: 'p1', kind: 'studio' }, { id: 'p2', kind: 'studio.note' }, { id: 'p3', kind: 'editor', params: { path: 'studio.md' } }],
  }
  expect(renameIn(meta, { studio: 'canvas' })).toBe(true)
  expect(meta.ext).toEqual({ canvas: { title: 'heroes' }, git: { a: 1 } })
  expect(meta.without).toEqual(['canvas', 'terminal'])
  expect(meta.panes!.map((p) => p.kind)).toEqual(['canvas', 'canvas.note', 'editor'])
  expect(renameIn(meta, { studio: 'canvas' })).toBe(false)
})

it("makes an extension's own hidden thread the new name's", () => {
  const meta: ThreadMeta = { title: 'Superego', cwd: '/', createdAt: 0, hidden: true, owner: 'ego', ext: { ego: true } }
  expect(renameIn(meta)).toBe(true)
  expect(meta).toMatchObject({ owner: 'superego-agent', ext: { 'superego-agent': true } })
})
