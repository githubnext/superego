// Settings → Agents & Profiles.
import type { ProfileRef, SectionInfo } from '@superegotools/protocol'
import { useHeardValue } from '../client.ts'
import { DevelopmentButton, developmentStatus, useLocalDesktop } from '../profile-development.tsx'
import { PROFILE_DEVELOPMENT, PROFILES_ALLOWED, type ProfileDevelopment, shipsWithApp } from '@superegotools/protocol'
import { useUnloadedUis } from '../profile-ui.ts'
import { profileScope, useApp, useRegistry, useRegistryVersion } from '../registry.tsx'

type ProfileRow = {
  name: string; scope: ProfileRef['scope']; dir: string; source?: string; allowed: boolean; hash?: string
  description?: string; model?: string; extends?: string; extensions?: number; ui?: number; without?: string[]; problems?: string[]; error?: string
}

/** A profile source in a few words: a git one by its owner/repo (and ref), a folder as installed. */
const sourceLabel = (source: string) => source.replace(/^git:[^/]+\//, '')

/**
 * Settings → Agents & Profiles: each one, whose it is, and what it changes about the agent; what's wrong with it, the
 * machine's word and the window's (its UI: what it refused or didn't load or start, `Registry.profileProblems`).
 */
export function Profiles({ target, section }: { target: string; section: SectionInfo }) {
  const profiles = (section.data ?? []) as ProfileRow[]
  const app = useApp().name
  const registry = useRegistry()
  useRegistryVersion(registry)
  const local = useLocalDesktop(target)
  const active = useHeardValue<ProfileDevelopment>(local, PROFILE_DEVELOPMENT)
  const approvals = useHeardValue<{ dir: string; hash: string }[]>(local, PROFILES_ALLOWED)
  const canDevelop = local && active === null && registry.router.all(target).some(a => a.id === 'profile.develop')
  const unloaded = useUnloadedUis()
  const windowProblems = (dir: string) => {
    const scope = profileScope(target, { dir })
    const failed = unloaded.get(scope)
    return [...failed && !failed.profile.extension ? failed.problems : [], ...registry.profileProblems[scope] ?? []]
  }
  if (!profiles.length) return <p className="settings__note">None yet.</p>
  return (
    <div className="profiles settings-card">
      {profiles.map((profile) => {
        // A project's lives in <project>/.superego/profiles/<name>.
        const project = profile.scope === 'project' ? profile.dir.split('/').at(-4) : undefined
        const session = project && active?.dir === profile.dir ? active : undefined
        const approval = canDevelop && project && profile.allowed && profile.hash && approvals?.find(a => a.dir === profile.dir && a.hash === profile.hash)
        const changes = [
          session && developmentStatus(session),
          profile.model,
          profile.extends && `extends ${profile.extends.replace(/^user:/, 'your ').replace(/^app:/, `${app}'s `)}`,
          profile.extensions ? `${profile.extensions} extension${profile.extensions > 1 ? 's' : ''}` : undefined,
          profile.ui ? 'its own UI' : undefined,
          profile.without?.length ? `without ${profile.without.join(', ')}` : undefined,
        ].filter(Boolean)
        return (
          <div key={profile.dir} className="profile-row">
            <div className="setting__label">
              <div>
                {profile.name} <span className="profile-row__scope" title={profile.source}>{project ?? (shipsWithApp(profile) ? `${app}'s` : profile.source ? `yours · ${sourceLabel(profile.source)}` : 'yours')}</span>
              </div>
              {profile.description && <div className="settings__note">{profile.description}</div>}
              {changes.length > 0 && <div className="settings__note">{changes.join(' · ')}</div>}
              {[...profile.problems ?? [], ...windowProblems(profile.dir)].map((problem) => <div key={problem} className="setting__error superego-selectable">{problem}</div>)}
              {profile.error && <div className="setting__error">{profile.error}</div>}
            </div>
            {session && <DevelopmentButton key={session.expiresAt} dir={session.dir} hash={session.hash} start={false} />}
            {approval && <DevelopmentButton dir={approval.dir} hash={approval.hash} start />}
            {!profile.allowed && <span className="settings__note" title={`superego profile allow ${profile.name}, in ${project}`}>Not allowed yet</span>}
          </div>
        )
      })}
    </div>
  )
}
