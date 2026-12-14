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
      let reading = true
      let again = false
      let retry: ReturnType<typeof setTimeout> | undefined
      const push = async (canRetry: boolean) => {
        if (reading) { again = true; return }
        reading = true
        try {
          do {
            again = false
            try {
              const value = await registry.snapshot({ cached: true })
              if (!subs.has(sub)) return
              const json = JSON.stringify(value)
              if (json !== last) { notify({ sub, value }); last = json }
            } catch (error) {
              if (!subs.has(sub)) return
              console.error('Settings: refreshing watch failed:', error)
              if (!again && canRetry) retry = setTimeout(() => { void push(false) }, 250)
            }
            // A change during this read gets its own retry budget.
            canRetry = true
          } while (again && subs.has(sub))
        } finally { reading = false }
      }
      const unsubscribe = registry.onChange(() => {
        clearTimeout(retry)
        void push(true)
      })
      const off = () => { clearTimeout(retry); unsubscribe() }
      subs.set(sub, off)
      try {
        // Fold changes during startup into the reply: the client can't bind sub until it arrives.
        let value
        let cached = false
        do {
          again = false
          value = await registry.snapshot({ cached })
          cached = true
          last = JSON.stringify(value)
        } while (again && subs.has(sub))
        reading = false
        return { sub, value }
      } catch (error) {
        if (subs.delete(sub)) off()
        throw error
      }
    },
    async 'settings.set'({ key, value }: { key: string; value: Json }) {
      await registry.set(key, value)
      return null
    },
  }
}
