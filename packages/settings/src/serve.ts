import type { Json, Methods, Notifications } from '@superegotools/protocol'
import type { SettingsRegistry } from './registry.ts'

type Handlers = { [M in 'settings.watch' | 'settings.set']: (params: Methods[M]['params']) => Promise<Methods[M]['result']> }

/**
 * The `settings.*` methods over `registry` for one connection. `subs` is the connection's subscription table, shared
 * with its other watches so one `unwatch` method serves them all.
 */
export function serveSettings(registry: SettingsRegistry, notify: (params: Notifications['settings.changed']) => void, subs: Map<string, () => unknown>): Handlers {
  return {
    async 'settings.watch'() {
      const sub = crypto.randomUUID()
      let last = ''
      // One snapshot read at a time, again once it's read if something changed meanwhile: they're read in parts, some
      // slow, and two at once could finish out of turn, the watcher left with the older.
      let reading = false
      let again = false
      const push = async () => {
        if (reading) { again = true; return }
        reading = true
        try {
          do {
            again = false
            // Sections' data read again only where what it depends on changed.
            const value = await registry.snapshot({ cached: true })
            const json = JSON.stringify(value)
            if (json !== last && subs.has(sub)) { last = json; notify({ sub, value }) }
          } while (again && subs.has(sub))
        } finally { reading = false }
      }
      // One that fails (the daemon closing under it) tells nothing.
      const off = registry.onChange(() => { push().catch(() => {}) })
      subs.set(sub, off)
      const value = await registry.snapshot()
      last = JSON.stringify(value)
      return { sub, value }
    },
    async 'settings.set'({ key, value }: { key: string; value: Json }) {
      await registry.set(key, value)
      return null
    },
  }
}
