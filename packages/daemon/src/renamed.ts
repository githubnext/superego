// Bundled extensions that were renamed, and moving what a machine kept under the old name to the new: its settings and
// secrets (`<old>.…`, and whether it's on, `extensions.<old>`) and its data folder as the daemon starts; a thread's
// state with it, its panes of its kinds, its `without` and (its own hidden thread) its owner as the thread is read
// (threads.ts). A profile that names the
// old one (`without`, `load`) isn't rewritten: it's the profile's to say the new name (the changelog's upgrade note).
import { rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Json } from '@superego/protocol'
import type { SecretStore, SettingsStore } from '@superego/settings'
import type { ThreadMeta } from './host.ts'

/** Old name → new: Studio is Canvas, and Ego the Superego agent, from 5.75. */
export const RENAMED: Readonly<Record<string, string>> = { studio: 'canvas', ego: 'superego-agent' }

/** A setting's or a secret's key under the new name, or undefined when it isn't a renamed extension's. */
export function renamedKey(key: string, renamed: Readonly<Record<string, string>> = RENAMED): string | undefined {
  for (const [old, now] of Object.entries(renamed)) {
    if (key === `extensions.${old}`) return `extensions.${now}`
    if (key.startsWith(`${old}.`)) return `${now}.${key.slice(old.length + 1)}`
  }
  return undefined
}

/** A pane kind under the new name: an extension's own kinds are its name, or start with it and a dot. */
export function renamedKind(kind: string, renamed: Readonly<Record<string, string>> = RENAMED): string | undefined {
  for (const [old, now] of Object.entries(renamed)) {
    if (kind === old) return now
    if (kind.startsWith(`${old}.`)) return `${now}.${kind.slice(old.length + 1)}`
  }
  return undefined
}

/**
 * Move a machine's settings, secrets and extensions' data folders kept under old names to the new. What the new name has
 * already wins, and the old is left as it is. Run before the settings are read.
 */
export async function moveRenamed(dataDir: string, store: SettingsStore, secrets: SecretStore, renamed: Readonly<Record<string, string>> = RENAMED) {
  const values = store.load()
  const moved: Record<string, Json> = { ...values }
  let changed = false
  for (const key of Object.keys(values)) {
    const now = renamedKey(key, renamed)
    if (!now) continue
    if (!(now in moved)) moved[now] = values[key]!
    delete moved[key]
    changed = true
  }
  if (changed) await store.save(moved)
  for (const key of secrets.keys()) {
    const now = renamedKey(key, renamed)
    if (!now) continue
    if (!secrets.has(now)) {
      const value = await secrets.get(key)
      if (value !== undefined) await secrets.set(now, value)
    }
    await secrets.set(key, undefined)
  }
  for (const [old, now] of Object.entries(renamed)) {
    const from = join(dataDir, 'extensions', old)
    const to = join(dataDir, 'extensions', now)
    if (!await exists(from) || await exists(to)) continue
    await rename(from, to)
  }
}

const exists = (path: string) => stat(path).then(() => true, (error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT') return false
  throw error
})

/**
 * A thread's meta with what it kept under old names moved to the new: its state, its panes' kinds, its `without`, and
 * whose own thread it is (`owner`: the Superego agent's, Ego's before). True when there was some.
 */
export function renameIn(meta: ThreadMeta, renamed: Readonly<Record<string, string>> = RENAMED): boolean {
  let changed = false
  for (const [old, now] of Object.entries(renamed)) {
    if (meta.owner === old) {
      meta.owner = now
      changed = true
    }
    if (meta.ext && Object.hasOwn(meta.ext, old)) {
      if (!Object.hasOwn(meta.ext, now)) meta.ext[now] = meta.ext[old]!
      delete meta.ext[old]
      changed = true
    }
    if (meta.without?.includes(old)) {
      meta.without = [...new Set(meta.without.map((name) => name === old ? now : name))]
      changed = true
    }
  }
  for (const pane of meta.panes ?? []) {
    const kind = renamedKind(pane.kind, renamed)
    if (!kind) continue
    pane.kind = kind
    changed = true
  }
  return changed
}
