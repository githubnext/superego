// Over the composer of a thread on another machine whose profile, or an extension installed there, has UI not allowed in
// this window: one quiet notice each to allow it or not, and what it is (its files, each to read as it would run, in a
// pane); and, in a pane whose kind nothing here has, the same to allow (MissingPane). Put off ("Not now"), it's
// remembered on this computer for those sources, and the thread's header says so instead, a click from asking again.
// See profile-ui.ts.
import { useState } from 'react'
import { Button, FileTextIcon } from '@superego/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import type { PaneProps, UiApi } from './extension-api.ts'
import type { ThreadInfo } from '@superego/protocol'
import { Markdown } from './Markdown.tsx'
import { declineUi, dismissRevokedUi, reopenUi, usePendingUis, useProfileSource, useRevokedUi, type PendingUi } from './profile-ui.ts'
import { useRegistry } from './registry.tsx'
import { APP } from '../shared/app-settings.ts'

/** A size in bytes, as people say it. */
export const sizeOf = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

export function registerProfileUi(core: UiApi) {
  core.slot('composer.above', ProfileUiNotice, { order: 50 })
  core.slot('header.chips', ProfileUiMarker)
  core.pane('profile-source', {
    title: (pane) => (pane.params as { path?: string } | undefined)?.path?.split('/').at(-1) ?? 'Profile UI', icon: FileTextIcon, file: true, component: SourcePane,
  })
}

type Dispatch = ReturnType<typeof useRegistry>['router']['dispatch']

/** Allow a UI waiting to be (`profile.allowUi`), or put it off (`profile.declineUi`): the app keeps either, for its sources. */
const sayUi = (dispatch: Dispatch, id: 'profile.allowUi' | 'profile.declineUi', pending: PendingUi) => {
  const { machine, profile, hash, files } = pending
  return dispatch(id, { machine, profile, hash, files }, { machine: APP, source: 'profile-ui' })
}

/** Whose a UI is, as a sentence names it: a machine's profile, or an extension installed there. */
const whose = (label: string, pending: PendingUi) => <>{label}’s {pending.profile.extension ? 'extension' : 'profile'} <b>{pending.profile.name}</b></>

/** Over the composer: one notice per UI waiting that bears on the thread (its profile's, the machine's installed extensions'). */
function ProfileUiNotice({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const pending = usePendingUis(machine.id, thread).filter((p) => !p.declined)
  // A browser runs no other machine's profile UI: it has no say of this computer's to ask for (see web-bridge.ts).
  if (!pending.length || thread.archived || window.superego.web) return null
  return pending.map((p) => <PendingUiNotice key={p.profile.dir} machine={machine} thread={thread} pending={p} />)
}

function PendingUiNotice({ machine, thread, pending }: { machine: MachineEntry; thread: ThreadInfo; pending: PendingUi }) {
  const dispatch = useRegistry().router.dispatch
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string>()
  const total = pending.files.reduce((sum, file) => sum + file.size, 0)
  const say = (id: 'profile.allowUi' | 'profile.declineUi') => {
    setError(undefined)
    return sayUi(dispatch, id, pending).catch((e: Error) => { setError(e.message); throw e })
  }
  const notNow = () => void say('profile.declineUi').then(() => declineUi(pending), () => {})
  const show = (path: string) => void dispatch('pane.open', {
    thread: thread.id, kind: 'profile-source', params: { dir: pending.profile.dir, name: pending.profile.name, path },
  }, { machine: machine.id, source: 'profile-ui' })
  return (
    <div className="profile-ui-notice" role="status">
      <div>{whose(machine.label, pending)} has UI code. Allow it to run in this window? It would have the window’s full access, to every machine.</div>
      {open && (
        <ul className="profile-ui-notice__files">
          {pending.files.map((file) => (
            <li key={file.path}><button type="button" className="profile-ui-notice__file" onClick={() => show(file.path)}>{file.path}</button> <span>{sizeOf(file.size)}</span></li>
          ))}
        </ul>
      )}
      <div className="profile-ui-notice__actions">
        <Button variant="primary" onClick={() => void say('profile.allowUi').catch(() => {})}>Allow</Button>
        <Button onClick={notNow}>Not now</Button>
        <Button variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
          {pending.files.length === 1 ? '1 file' : `${pending.files.length} files`}, {sizeOf(total)}
        </Button>
      </div>
      {error && <div className="setting__error">{error}</div>}
    </div>
  )
}

/**
 * A pane whose kind nothing here registers. Where UI waiting to be allowed bears on the thread (its profile's, the
 * machine's installed extensions'), the kind may be one of theirs: said, with each to allow right there.
 */
export function MissingPane({ machine, thread, kind }: { machine: MachineEntry; thread: ThreadInfo; kind: string }) {
  const pending = usePendingUis(machine.id, thread)
  const dispatch = useRegistry().router.dispatch
  const [error, setError] = useState<string>()
  if (!pending.length || window.superego.web) return <div className="pane-empty">No pane of kind “{kind}” here{thread.profile ? '' : ' (a profile may add it)'}.</div>
  const allow = (p: PendingUi) => {
    setError(undefined)
    void sayUi(dispatch, 'profile.allowUi', p).catch((e: Error) => setError(e.message))
  }
  return (
    <div className="pane-empty missing-pane">
      <div>No pane of kind “{kind}” here yet. It may come from UI waiting to be allowed:</div>
      {pending.map((p) => (
        <div key={p.profile.dir} className="missing-pane__ui">
          <span>{whose(machine.label, p)}</span>
          <Button variant="primary" onClick={() => allow(p)}>Allow</Button>
        </div>
      ))}
      <div className="settings__note">Allowed, it runs with this window’s full access, to every machine.</div>
      {error && <div className="setting__error">{error}</div>}
    </div>
  )
}

/**
 * A remote profile's UI revoked after it ran here: its views and actions are gone, but its code may have left
 * something going (a timer, a listener, a request), and only a fresh window is sure to stop it. Offers that reload, in
 * the window (at the sidebar's foot), and, `machine`, in that machine's row in Settings.
 */
export function RevokedUiNotice({ machine }: { machine?: string }) {
  const revoked = useRevokedUi().filter((r) => !machine || r.machine === machine)
  if (!revoked.length) return null
  const names = revoked.length === 1 ? `the ${revoked[0]!.profile.name} profile’s` : `the ${revoked.map((r) => r.profile.name).join(', ')} profiles’`
  return (
    <div className={machine ? 'settings__note machine-row__revoked' : 'service-notice revoked-ui-notice'} role="status" aria-live="polite">
      <div className={machine ? undefined : 'service-notice__label'}>
        Revoked {names} UI. Reload the window to make sure none of its code keeps running.
      </div>
      <div className={machine ? undefined : 'service-notice__actions'}>
        <Button variant="primary" onClick={() => location.reload()}>Reload</Button>
        {!machine && <Button onClick={() => dismissRevokedUi(revoked)}>Later</Button>}
      </div>
    </div>
  )
}

/** Put off for now: a quiet word among the header's chips, that asks again (the notice) when clicked. */
function ProfileUiMarker({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const declined = usePendingUis(machine.id, thread).filter((p) => p.declined)
  if (!declined.length || thread.archived) return null
  const names = declined.map((p) => `${p.profile.extension ? 'extension' : 'profile'} ${p.profile.name}`).join(', ')
  return (
    <button type="button" className="header__chip profile-ui-marker" title={`${machine.label}’s ${names} has UI code, not allowed to run here`}
      onClick={() => { for (const p of declined) reopenUi(p, true) }}>
      UI not allowed
    </button>
  )
}

/** A file of a profile's UI, read-only, as the window received it: the code that would run (types stripped). */
function SourcePane({ machine, pane }: PaneProps) {
  const { dir = '', path = '' } = (pane.params ?? {}) as { dir?: string; path?: string }
  const code = useProfileSource(machine.id, dir, path)
  if (code === undefined) return <div className="pane-empty">{path} isn’t loaded in this window.</div>
  const fence = '`'.repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map((m) => m[0].length + 1)))
  return (
    <div className="profile-source">
      <div className="settings__note">{path}, as {machine.label} serves it to run in this window. Read-only.</div>
      <Markdown text={`${fence}js\n${code}\n${fence}`} />
    </div>
  )
}
