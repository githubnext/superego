// The thread's profile, in the title bar by its title: a badge of its name, and pointed at (or clicked), a card of what it is.
import { Fragment, useState } from 'react'
import type { ProfileInfo, ThreadInfo } from '@superegotools/protocol'
import { shipsWithApp } from '@superegotools/protocol'
import { IdentificationBadgeIcon, Popover } from '@superegotools/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import { useApp, useRegistry } from './registry.tsx'
import { shortPath } from './short-path.ts'

/**
 * The profile's badge (its name, cut short when long), opening a card: what it's for, where it lives, what it brings (its extensions, and what
 * extensions' keys in it bring: its MCP servers, say), and what's wrong with it (a key nothing reads), as profile.list
 * tells them for the thread's folder once the card first opens.
 */
export function ProfileBadge({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo & { profile: NonNullable<ThreadInfo['profile']> } }) {
  const dispatch = useRegistry().router.dispatch
  const app = useApp().name
  const [info, setInfo] = useState<ProfileInfo>()
  const ref = thread.profile
  const load = (open: boolean) => {
    if (!open) return
    void dispatch('profile.list', { cwd: thread.cwd }, { machine: machine.id, source: 'titlebar' })
      .then((list) => setInfo((list as ProfileInfo[]).find((p) => p.dir === ref.dir)), () => setInfo(undefined))
  }
  return (
    <Popover hover side="bottom" align="center" className="profile-card" onOpenChange={load}
      trigger={<button type="button" className="thread__profile" aria-label={`Profile: ${ref.name}`}><IdentificationBadgeIcon size={12} aria-hidden /><span>{ref.name}</span></button>}>
      <div className="profile-card__name">{ref.name}</div>
      {info?.description && <p className="profile-card__about">{info.description}</p>}
      <dl>
        <dt>{ref.scope === 'project' ? 'Project' : shipsWithApp(ref) ? app : 'User'}</dt><dd className="profile-card__path">{shortPath(ref.dir)}</dd>
        {info?.extensions && <><dt>Extensions</dt><dd>{info.extensions.join(', ')}</dd></>}
        {Object.entries(info?.brings ?? {}).map(([what, items]) => <Fragment key={what}><dt>{what}</dt><dd>{items.join(', ')}</dd></Fragment>)}
        {info?.problems && <><dt>Problems</dt><dd className="profile-card__problems">{info.problems.map((problem) => <div key={problem}>{problem}</div>)}</dd></>}
      </dl>
    </Popover>
  )
}
