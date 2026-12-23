// An extension asking to read a provider's API key (its first `providerKey` call for a provider in its
// `providerKeys`): one notice each, at the sidebar's foot, to allow it or not. The extension waits on the answer; the
// answer is kept (Settings → Extensions & MCP, on its row, changes it). See the daemon's `extensions.grantKey`.
import { useState } from 'react'
import { KEY_ASKS, type KeyAsk } from '@superegotools/protocol'
import { Button } from '@superegotools/ui'
import { isLive } from './machine-state.ts'
import type { MachineEntry } from '../shared/bridge.ts'
import { useValue } from './client.ts'
import { useRegistry } from './registry.tsx'
import { useMachines } from './state.tsx'

export function KeyAskNotice() {
  const machines = useMachines().filter((machine) => isLive(machine))
  return <>{machines.map((machine) => <MachineKeyAsks key={machine.id} machine={machine} />)}</>
}

function MachineKeyAsks({ machine }: { machine: MachineEntry }) {
  const asks = useValue<KeyAsk[]>(machine, KEY_ASKS)
  const dispatch = useRegistry().router.dispatch
  const [error, setError] = useState<{ ask: string; message: string }>()
  if (!Array.isArray(asks) || !asks.length) return null
  const answer = (ask: KeyAsk, granted: boolean) => {
    setError(undefined)
    dispatch('extensions.grantKey', { extension: ask.extension, provider: ask.provider, granted }, { machine: machine.id, source: 'notice' }).catch((failed: Error) => {
      console.error(`Answering ${ask.extension}'s ask for the ${ask.provider} key failed`, failed)
      setError({ ask: `${ask.extension}/${ask.provider}`, message: failed.message })
    })
  }
  return (
    <>
      {asks.map((ask) => {
        const id = `${ask.extension}/${ask.provider}`
        return (
          <div key={id} className="service-notice key-ask-notice" role="status" aria-live="polite" data-ask={id}>
            <div className="service-notice__label">{ask.title} asks for your {ask.name} API key{machine.remote ? ` on ${machine.label}` : ''}</div>
            <div className="service-notice__note">It would call {ask.name} with it, on your account.</div>
            {error?.ask === id && <div className="service-notice__detail">{error.message}</div>}
            <div className="service-notice__actions">
              <Button variant="primary" onClick={() => answer(ask, true)}>Allow</Button>
              <Button onClick={() => answer(ask, false)}>Don’t allow</Button>
            </div>
          </div>
        )
      })}
    </>
  )
}
