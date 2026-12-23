// Settings → Remote & Access → Connected: who is using the machine right now (its daemon's client list, `clients.watch`).
import { useEffect, useRef, useState } from 'react'
import type { ClientInfo, SectionInfo } from '@superegotools/protocol'
import { isLive } from './machine-state.ts'
import { useClients } from './client.ts'
import { useMachines } from './state.tsx'
import { ago } from './web-access.tsx'

const KINDS: Record<string, string> = { 'superego-app': 'the app', web: 'a browser', 'superego-cli': 'the command line', 'superego-daemon': 'another machine', 'superego-outside': 'an outside agent' }

/** How long a newly arrived client must stay connected before showing, so short-lived CLI polls don't flash and jump the layout. */
export const CLIENT_SETTLE_MS = 500

/**
 * Filter `list` so the initial snapshot shows at once, already-shown clients update and leave immediately, and newly
 * arriving clients wait `settleMs` before appearing. Resets when `key` (the target machine) changes.
 */
export function useSettledClients(list: ClientInfo[] | undefined, key: string, settleMs = CLIENT_SETTLE_MS): ClientInfo[] | undefined {
  const [, rerender] = useState(0)
  const state = useRef({
    key,
    initialized: false,
    shown: new Set<string>(),
    pending: new Map<string, ReturnType<typeof setTimeout>>(),
  })

  const s = state.current
  if (s.key !== key) {
    for (const timer of s.pending.values()) clearTimeout(timer)
    s.pending.clear()
    s.shown.clear()
    s.initialized = false
    s.key = key
  }

  // First snapshot for this target: seed `shown` synchronously so the initial render has zero delay.
  if (!s.initialized && list !== undefined) {
    s.initialized = true
    for (const c of list) s.shown.add(c.id)
  }

  useEffect(() => {
    const cur = state.current
    if (!list) return
    const present = new Set(list.map((c) => c.id))
    // Drop clients that have disconnected from both shown and pending.
    for (const id of cur.shown) {
      if (!present.has(id)) cur.shown.delete(id)
    }
    for (const [id, timer] of cur.pending) {
      if (!present.has(id)) {
        clearTimeout(timer)
        cur.pending.delete(id)
      }
    }
    // Schedule timers for newly arrived clients.
    for (const c of list) {
      if (cur.shown.has(c.id) || cur.pending.has(c.id)) continue
      const timer = setTimeout(() => {
        cur.pending.delete(c.id)
        cur.shown.add(c.id)
        rerender((n) => n + 1)
      }, settleMs)
      cur.pending.set(c.id, timer)
    }
  }, [list, key, settleMs])

  useEffect(() => () => {
    for (const timer of state.current.pending.values()) clearTimeout(timer)
    state.current.pending.clear()
  }, [])

  if (!list) return undefined
  return list.filter((c) => s.shown.has(c.id))
}

export function ConnectedClientsCard({ list, error }: { list: ClientInfo[] | undefined; error?: Error }) {
  // What "active 2 minutes ago" says, kept current.
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 30_000)
    return () => clearInterval(timer)
  }, [])
  if (!list) return <p className="settings__note">{error ? `Couldn't list them: ${error.message}` : 'Loading…'}</p>
  if (!list.length) return <p className="settings__note">Nobody.</p>
  return (
    <div className="clients settings-card">
      {list.map((c) => (
        <div key={c.id} className="profile-row">
          <div className="setting__label">
            <div>{c.label}</div>
            <div className="settings__note">{KINDS[c.kind] ?? c.kind}{c.via === 'socket' ? '' : ` · ${c.via === 'web' ? 'paired browser' : 'Tailscale'}`} · connected {ago(c.connectedAt)} · active {ago(c.activeAt)}</div>
          </div>
        </div>
      ))}
    </div>
  )
}

export function ConnectedClients({ target }: { target: string; section: SectionInfo }) {
  const connected = isLive(useMachines().find((m) => m.id === target))
  const { value: list, error } = useClients(target, connected)
  const settled = useSettledClients(list, target)
  return <ConnectedClientsCard list={settled} error={error} />
}
