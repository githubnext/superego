// Settings → App & CLI → Site permissions: what each site in a Browser pane was allowed or not, as the user answered in its pane (and
// those the agent may always use: "Agent use", naming the machine whose threads it's for where that isn't this
// computer; and the apps a site opens links in without asking), and a way to forget it, so the site (or the agent) asks again.
import { useState } from 'react'
import type { SectionInfo } from '@superegotools/protocol'
import { Button } from '@superegotools/ui'
import { APP } from '../shared/app-settings.ts'
import type { SiteAnswer, SitePermission, SitePermissions as Answers } from '../shared/bridge.ts'
import { permissionName, siteName, thisComputer } from '../shared/site-permissions.ts'
import { useRegistry } from './registry.tsx'

/** A site the agent may use in every thread of a machine (`label`: the machine's name, where it isn't this computer). */
type AgentSite = { machine: string; site: string; label?: string }
/** A site that opens `scheme` links without asking, in its app (named, where the system says). */
type SiteApp = { origin: string; scheme: string; app?: string }

export function SitePermissions({ section }: { target: string; section: SectionInfo }) {
  const dispatch = useRegistry().router.dispatch
  const [error, setError] = useState<string>()
  const { sites = {}, agent = [], apps = [], problem } = (section.data ?? {}) as { sites?: Answers; agent?: AgentSite[]; apps?: SiteApp[]; problem?: string }
  const computer = thisComputer(navigator.platform)
  const origins = Object.keys(sites)
  const rows = [
    ...origins.map((origin) => ({ key: origin, name: siteName(origin), title: origin, agent: undefined, app: undefined })),
    ...agent.map((grant) => ({ key: `${grant.machine}\n${grant.site}`, name: grant.site, title: grant.site, agent: grant, app: undefined })),
    ...apps.map((opens) => ({ key: `${opens.origin}\n${opens.scheme}`, name: siteName(opens.origin), title: `${opens.origin}: ${opens.scheme} links`, agent: undefined, app: opens })),
  ].sort((a, b) => a.name.localeCompare(b.name) || order(a) - order(b))
  const run = (what: string, action: string, params: Record<string, string>) => {
    setError(undefined)
    void dispatch(action, params, { machine: APP, source: 'settings' }).catch((e: Error) => {
      console.error(`Forgetting ${what}:`, e)
      setError(e.message)
    })
  }
  /** A site's permissions first, then the apps it opens, then the agent's use of it. */
  function order(row: { agent?: AgentSite; app?: SiteApp }) { return row.agent ? 2 : row.app ? 1 : 0 }
  /** "Camera, Notifications" for the ones answered `answer`. */
  const named = (answers: Answers[string], answer: SiteAnswer) =>
    (Object.entries(answers) as [SitePermission, SiteAnswer][]).filter(([, a]) => a === answer).map(([kind]) => permissionName(kind, computer)).join(', ')
  return (
    <>
      {problem && <p className="setting__error">{problem}</p>}
      {error && <p className="setting__error">{error}</p>}
      {!rows.length && <p className="settings__note">Sites you allow or block in a Browser pane, those you let open an app without asking, and those you always let the agent use, show here.</p>}
      {rows.length > 0 && (
        <div className="settings-card">
          {rows.map((row) => {
            const answers = row.agent || row.app ? undefined : sites[row.key]!
            const allowed = row.agent ? `Agent use${row.agent.label ? `, in ${row.agent.label}'s threads` : ''}`
              : row.app ? `Opening ${row.app.app ?? `${row.app.scheme} links`} without asking`
              : named(answers!, 'granted')
            const blocked = answers ? named(answers, 'denied') : ''
            return (
              <div className="setting site-permission" key={row.key}>
                <div className="setting__label">
                  <div title={row.title}>{row.name}</div>
                  <div className="settings__note">{[allowed && `Allowed: ${allowed}`, blocked && `Blocked: ${blocked}`].filter(Boolean).join(' · ')}</div>
                </div>
                <div className="setting__control">
                  <Button onClick={() => row.agent ? run(`the agent's use of ${row.name}`, 'app.sites.forgetAgent', { machine: row.agent.machine, site: row.agent.site })
                    : row.app ? run(`${row.app.origin} opening ${row.app.scheme} links`, 'app.sites.forgetApp', { origin: row.app.origin, scheme: row.app.scheme })
                    : run(row.key, 'app.sites.forget', { origin: row.key })}>Remove</Button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}
