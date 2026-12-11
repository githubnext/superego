// Which extensions read which providers' API keys (an extension's `providerKeys`), and the user's say on each: a line
// for each, with Allow or Revoke. Drawn on an extension's row in Settings → Extensions & MCP (the keys it reads) and on a
// provider's row in Settings → Models & Providers (the extensions that read its key). A bundled one reads without asking: said,
// with nothing to press.
import { useState } from 'react'
import { Button } from '@superegotools/ui'
import { useRegistry } from '../registry.tsx'

/** One extension and one provider's key: `granted` the user's say (unset, not asked yet), `always` a bundled one's. */
export type KeyGrant = { extension: string; title: string; provider: string; name: string; granted?: boolean; always?: boolean }

/** What a grant is, said from the extension's row (`of: 'extension'`) or the provider's. */
function said(grant: KeyGrant, of: 'extension' | 'provider') {
  const allowed = grant.always || grant.granted === true
  if (of === 'extension') return allowed ? `Reads your ${grant.name} API key` : grant.granted === false ? `Not allowed your ${grant.name} API key` : `Asks for your ${grant.name} API key`
  return allowed ? `Read by ${grant.title}` : grant.granted === false ? `${grant.title} isn't allowed it` : `${grant.title} asks for it`
}

export function KeyGrants({ machine, grants, of }: { machine: string; grants: KeyGrant[]; of: 'extension' | 'provider' }) {
  const dispatch = useRegistry().router.dispatch
  const [error, setError] = useState<string>()
  if (!grants.length) return null
  const answer = (grant: KeyGrant, granted: boolean) => {
    setError(undefined)
    dispatch('extensions.grantKey', { extension: grant.extension, provider: grant.provider, granted }, { machine, source: 'settings' }).catch((failed: Error) => {
      console.error(`${granted ? 'Allowing' : 'Revoking'} ${grant.extension}'s ${grant.provider} key failed`, failed)
      setError(failed.message)
    })
  }
  return (
    <div className="key-grants">
      {grants.map((grant) => (
        <div key={`${grant.extension}/${grant.provider}`} className={`key-grant ${grant.always || grant.granted ? 'is-granted' : ''}`} data-grant={`${grant.extension}/${grant.provider}`}>
          <span className="key-grant__what">{said(grant, of)}</span>
          {!grant.always && (grant.granted
            ? <Button variant="ghost" onClick={() => answer(grant, false)}>Revoke</Button>
            : <Button variant="ghost" onClick={() => answer(grant, true)}>Allow</Button>)}
        </div>
      ))}
      {error && <div className="setting__error">{error}</div>}
    </div>
  )
}
