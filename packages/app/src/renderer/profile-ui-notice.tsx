// Over the composer of a thread on another machine whose profile, or an extension installed there, has UI not allowed in
// this window: one quiet notice to allow them all or not, and what they are (their files, each to read as it would run,
// in a pane); and, in a pane whose kind nothing here has, the same to allow (MissingPane). Put off ("Not now"), it's
// remembered on this computer (a browser's: by the daemon serving it, web-ui-allow.ts) for those sources, and the
// thread's header says so instead, a click from asking again.
// See profile-ui.ts.
import { Fragment, useState, type ReactNode } from 'react'
import { Button, Callout, FileTextIcon, WarningIcon } from '@superegotools/ui'
import { isLive, nounOf } from './machine-state.ts'
import type { MachineEntry } from '../shared/bridge.ts'
import type { PaneProps, UiApi } from './extension-api.ts'
import type { ThreadInfo } from '@superegotools/protocol'
import { Diagnose } from './diagnose.tsx'
import { Markdown } from './Markdown.tsx'
import { usePaneScroll } from './pane-scroll.ts'
import { declineUi, dismissRevokedUi, reopenUi, usePendingUis, useProfileSource, useRevokedUi, refreshProfileUi, useUnloadedUis, type PendingUi, type UnloadedUi } from './profile-ui.ts'
import { paneMismatch } from './lookups.ts'
import { profileScope, projectOfProfile, useRegistry } from './registry.tsx'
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

/** Whose machine it is, to start a sentence with: a thread's own by what it is (its name is the thread's title). */
const nameOf = (machine: MachineEntry) => { const noun = nounOf(machine); return noun === machine.label ? noun : `${noun[0]!.toUpperCase()}${noun.slice(1)}` }
/** Whose a UI is, as a sentence names it: a machine's profile, or an extension installed there. */
const whose = (label: string, pending: PendingUi) => <>{label}’s {pending.profile.extension ? 'extension' : 'profile'} <b>{pending.profile.name}</b></>

/** "a", "a and b", "a, b and c". */
const listed = (items: ReactNode[]) => items.map((item, i) => (
  <Fragment key={i}>{i === 0 ? '' : i === items.length - 1 ? ' and ' : ', '}{item}</Fragment>
))

/** What's waiting, as a sentence names it: a machine's profile and its extensions, by name. */
const waiting = (label: string, pending: PendingUi[]) => {
  const named = (noun: string, list: PendingUi[]) => list.length
    ? [<>{noun}{list.length > 1 ? 's' : ''} {listed(list.map((p) => <b>{p.profile.name}</b>))}</>]
    : []
  return <>{label}’s {listed([...named('profile', pending.filter((p) => !p.profile.extension)), ...named('extension', pending.filter((p) => p.profile.extension))])}</>
}

/** Over the composer: one notice for every UI waiting that bears on the thread (its profile's, the machine's installed extensions'). */
function ProfileUiNotice({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const pending = usePendingUis(machine.id, thread).filter((p) => !p.declined)
  const dispatch = useRegistry().router.dispatch
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string>()
  if (!pending.length || thread.archived) return null
  const files = pending.flatMap((p) => p.files.map((file) => ({ ...file, ui: p })))
  const total = files.reduce((sum, file) => sum + file.size, 0)
  // Each said in turn; one that fails is said, the others go ahead.
  const say = async (id: 'profile.allowUi' | 'profile.declineUi', done?: (p: PendingUi) => void) => {
    setError(undefined)
    const failed: string[] = []
    for (const p of pending) {
      try {
        await sayUi(dispatch, id, p)
        done?.(p)
      } catch (e) {
        console.error(`${id} ${p.profile.name}:`, e)
        failed.push(pending.length > 1 ? `${p.profile.name}: ${(e as Error).message}` : (e as Error).message)
      }
    }
    if (failed.length) setError(failed.join('; '))
  }
  const show = (p: PendingUi, path: string) => void dispatch('pane.open', {
    thread: thread.id, kind: 'profile-source', params: { dir: p.profile.dir, name: p.profile.name, path },
  }, { machine: machine.id, source: 'profile-ui' })
  const one = pending.length === 1
  return (
    <Callout className="profile-ui-notice" role="status" tone="warn" icon={WarningIcon} actions={
      <>
        <Button variant="primary" onClick={() => void say('profile.allowUi')}>Allow</Button>
        <Button onClick={() => void say('profile.declineUi', declineUi)}>Not now</Button>
        <Button variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
          {files.length === 1 ? '1 file' : `${files.length} files`}, {sizeOf(total)}
        </Button>
      </>
    }>
      <div className="profile-ui-notice__message">{waiting(nameOf(machine), pending)} {one ? 'has' : 'have'} UI code. Allow {one ? 'it' : 'them'} to run in this window? {one ? 'It' : 'They'} would have the window’s full access, to every machine.</div>
      {open && (
        <ul className="profile-ui-notice__files">
          {files.map((file) => (
            <li key={`${file.ui.profile.dir}/${file.path}`}>
              {!one && <>{file.ui.profile.name}: </>}
              <button type="button" className="profile-ui-notice__file" onClick={() => show(file.ui, file.path)}>{file.path}</button> <span>{sizeOf(file.size)}</span>
            </li>
          ))}
        </ul>
      )}
      {error && <div className="setting__error">{error}</div>}
    </Callout>
  )
}

/** The daemon's permission to run a project is separate from this window's consent to remote UI. */
function PaneIssue({ issue, thread, machine, kind }: { kind: string; issue: UnloadedUi; thread: ThreadInfo; machine: MachineEntry }) {
  const registry = useRegistry()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const { profile, problems, approvalHash } = issue
  const failed = registry.setupFailures.get(profileScope(machine.id, profile))?.errors ?? []
  const update = failed.some(f => f.update)
  const retry = async () => {
    setBusy(true)
    setError(undefined)
    try {
      if (approvalHash) {
        const cwd = projectOfProfile(machine.id, profile)?.root ?? thread.cwd
        await registry.router.dispatch('profile.allow', { cwd, name: profile.name, expectedDir: profile.dir, expectedHash: approvalHash }, { machine: machine.id, source: 'profile-ui' })
      }
      await refreshProfileUi(registry, machine.id, profile)
    } catch (e) {
      console.error(`Allowing ${profile.name}:`, e)
      setError((e as Error).message)
      if (approvalHash) await refreshProfileUi(registry, machine.id, profile)
    } finally { setBusy(false) }
  }
  return (
    <div className="pane-issue" role="alert">
      <div className="superego-selectable">
        {approvalHash ? <>Allow the <b>{profile.name}</b> profile to run project code on {machine.label}?<div>{profile.dir}</div></>
          : <><b>{profile.name}</b>{problems.map((problem, i) => <div key={i}>{problem}</div>)}</>}
        {error && <div className="setting__error">{error}</div>}
      </div>
      {(!update || approvalHash) && <Button disabled={busy || !isLive(machine)} onClick={() => void retry()}>{approvalHash ? 'Allow profile' : 'Retry'}</Button>}
      {!approvalHash && <Diagnose machine={machine} thread={thread} kind={kind} update={update} extension={failed[0]?.extension} problem={[...problems, ...failed.map(f => f.stack)].join('\n')} />}
    </div>
  )
}

/** A failed replacement can leave the previous component mounted. Keep the error next to it. */
export function PaneLoadError({ scope, machine, thread, kind }: Pick<PaneProps, 'machine' | 'thread'> & { scope: string; kind: string }) {
  const issue = useUnloadedUis().get(scope)
  return issue ? <PaneIssue kind={kind} issue={issue} thread={thread} machine={machine} /> : null
}

/**
 * A pane whose kind nothing here draws. Where its machine runs its extension at another major (`paneMismatch`), it says
 * both versions and which side to update. Where UI waiting to be allowed bears on the thread (its profile's, the
 * machine's installed extensions'), the kind may be one of theirs: said, with each to allow right there.
 */
export function MissingPane({ machine, thread, kind }: { machine: MachineEntry; thread: ThreadInfo; kind: string }) {
  const pending = usePendingUis(machine.id, thread)
  const registry = useRegistry()
  const dispatch = registry.router.dispatch
  const issues = [...useUnloadedUis().values()].filter((issue) => issue.machine === machine.id && (issue.profile.extension || issue.profile.dir === thread.profile?.dir))
  for (const failure of registry.setupFailures.values()) {
    if (failure.machine === machine.id && failure.profile.extension) {
      issues.push({ machine: machine.id, profile: failure.profile, problems: failure.errors.map(f => f.message) })
    }
  }
  if (thread.profile) {
    const problems = registry.profileProblems[profileScope(machine.id, thread.profile)]
    if (problems?.length) issues.push({ machine: machine.id, profile: thread.profile, problems })
  }
  const [error, setError] = useState<string>()
  const mismatch = paneMismatch(registry, kind, { machine: machine.id, thread })
  if (mismatch) {
    const { name, title, versions, update } = mismatch
    const versionsApart = `${machine.label} runs ${title} ${versions.machine}, this window ${versions.window}.`
    return (
      <div className="pane-empty missing-pane" role="status">
        <div className="superego-selectable">
          {versionsApart} {update === 'window' ? 'Update this window to use this pane.'
            : `${machine.remote ? `Update ${registry.app.name} on ${machine.label}` : `Restart ${registry.app.name}’s daemon`} to use this pane. This ends any shells running there.`}
        </div>
        <Diagnose machine={machine} thread={thread} kind={kind} extension={name} update={update === 'window'} problem={versionsApart} />
      </div>
    )
  }
  // Where it was left is kept by its machine (pane-resume.tsx) for when what draws it is here: nothing of it is lost.
  if (!pending.length && !issues.length) return <div className="pane-empty missing-pane">
    <div>No pane of kind “{kind}” here{thread.profile ? '' : ' (a profile may add it)'}. Where it was left is kept for when it’s back.</div>
    <Diagnose machine={machine} thread={thread} kind={kind} problem="No UI registered for this pane in this window" />
  </div>
  const allow = (p: PendingUi) => {
    setError(undefined)
    void sayUi(dispatch, 'profile.allowUi', p).catch((e: Error) => {
      console.error(`profile.allowUi ${p.profile.name}:`, e)
      setError(e.message)
    })
  }
  return (
    <div className="pane-empty missing-pane">
      {issues.map((issue, i) => <PaneIssue kind={kind} key={`${issue.profile.dir}:${i}`} issue={issue} machine={machine} thread={thread} />)}
      {!!pending.length && <div>No pane of kind “{kind}” here yet. It may come from UI waiting to be allowed:</div>}
      {pending.map((p) => (
        <div key={p.profile.dir} className="missing-pane__ui">
          <span>{whose(nameOf(machine), p)}</span>
          <Button variant="primary" onClick={() => allow(p)}>Allow</Button>
        </div>
      ))}
      {!!pending.length && <div className="settings__note">Allowed, it runs with this window’s full access, to every machine.</div>}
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
    <button type="button" className="header__chip profile-ui-marker" title={`${nameOf(machine)}’s ${names} ${declined.length === 1 ? 'has' : 'have'} UI code, not allowed to run here`}
      onClick={() => { for (const p of declined) reopenUi(p, true) }}>
      UI not allowed
    </button>
  )
}

/** A file of a profile's UI, read-only, as the window received it: the code that would run (types stripped). */
function SourcePane({ machine, pane }: PaneProps) {
  const { dir = '', path = '' } = (pane.params ?? {}) as { dir?: string; path?: string }
  const code = useProfileSource(machine.id, dir, path)
  const scroll = usePaneScroll<HTMLDivElement>({ sub: path })
  if (code === undefined) return <div className="pane-empty">{path} isn’t loaded in this window.</div>
  const fence = '`'.repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map((m) => m[0].length + 1)))
  return (
    <div className="profile-source" ref={scroll}>
      <div className="settings__note">{path}, as {machine.label} serves it to run in this window. Read-only.</div>
      <Markdown text={`${fence}js\n${code}\n${fence}`} />
    </div>
  )
}
