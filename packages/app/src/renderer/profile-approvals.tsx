// What a thread's agent asks the user to allow (`superego profile allow` in its shell): a project's profile, its folder
// and every file allowing it covers, each to read as it was when asked. The window's own card, at the transcript's end
// beside the extensions' asks but not one of them: no extension is handed its answer (`useThreadAsks`), and the
// composer's keys don't give it. A click here is the user's consent.
import { useEffect, useRef, useState } from 'react'
import { PROFILE_APPROVAL_ANSWER, PROFILE_APPROVAL_FILE, PROFILE_APPROVALS, type ProfileApproval, type ProfileApprovalFile, type ThreadInfo } from '@superegotools/protocol'
import { Button, Glyph } from '@superegotools/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import { useMethod, useValue } from './client.ts'
import { Markdown } from './Markdown.tsx'
import { useRegistry } from './registry.tsx'

export function ProfileApprovals({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const asks = useValue<ProfileApproval[]>(machine, PROFILE_APPROVALS, { scope: thread.id }) ?? []
  // Kept here: a request that couldn't be allowed is gone, and its card with it.
  const [error, setError] = useState<string>()
  // Until something new is asked: it's about the one before.
  const seen = useRef(new Set<string>())
  useEffect(() => {
    const fresh = asks.filter((ask) => !seen.current.has(ask.id))
    for (const { id } of fresh) seen.current.add(id)
    if (fresh.length) setError(undefined)
  }, [asks])
  if (!asks.length && !error) return null
  return (
    <div className="asks">
      {asks.map((ask) => <Approval key={ask.id} ask={ask} machine={machine} said={setError} />)}
      {error && <div className="ask__error superego-selectable" role="alert">{error}</div>}
    </div>
  )
}

function Approval({ ask, machine, said }: { ask: ProfileApproval; machine: MachineEntry; said(error: string | undefined): void }) {
  const { dispatch } = useRegistry().router
  const [busy, setBusy] = useState(false)
  const answer = async (allow: boolean) => {
    setBusy(true)
    said(undefined)
    try {
      await dispatch(PROFILE_APPROVAL_ANSWER, { id: ask.id, allow }, { machine: machine.id, source: 'profile-approval' })
    } catch (error) {
      console.error(`Answering whether ${ask.name} may run:`, error)
      said((error as Error).message)
      setBusy(false)
    }
  }
  return (
    <section className="ask" data-ask={ask.id} data-tone="permission" role="group" aria-label="Permission">
      <div className="ask__label"><Glyph shape="permission" />Permission</div>
      <div className="ask__question superego-selectable">Allow the {ask.name} profile to run this project’s code{machine.remote ? ` on ${machine.label}` : ''}?</div>
      <code className="profile-approval__dir superego-selectable">{ask.dir}</code>
      <div className="profile-approval__files">
        {ask.files.map((path, index) => <File key={index} machine={machine} ask={ask.id} path={path} index={index} />)}
      </div>
      <div className="ask-actions">
        <Button variant="primary" disabled={busy} onClick={() => void answer(true)}>Allow</Button>
        <Button disabled={busy} onClick={() => void answer(false)}>Don’t allow</Button>
      </div>
    </section>
  )
}

function File({ machine, ask, path, index }: { machine: MachineEntry; ask: string; path: string; index: number }) {
  const [open, setOpen] = useState(false)
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{path}</summary>
      {open && <Source machine={machine} ask={ask} path={path} index={index} />}
    </details>
  )
}

/** Characters that hide, or reorder what's around them: written out, so code reads as it runs. */
const HIDDEN = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g

function Source({ machine, ask, path, index }: { machine: MachineEntry; ask: string; path: string; index: number }) {
  const { data, error } = useMethod<ProfileApprovalFile>(machine.id, PROFILE_APPROVAL_FILE, { id: ask, index })
  if (error) return <div className="ask__error superego-selectable" role="alert">{error.message}</div>
  if (!data) return <div className="settings__note">Loading…</div>
  if ('binary' in data) return <div className="settings__note">Not text.</div>
  const code = data.text.replace(/\n$/, '').replace(HIDDEN, (c) => `[U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}]`)
  const fence = '`'.repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map((m) => m[0].length + 1)))
  // Only what's highlighted: a language drawn otherwise (a diagram's) would show something else than the file.
  const language = /\.([cm]?[jt]sx?|json|css)$/.exec(path)?.[1] ?? ''
  return (
    <>
      <Markdown text={`${fence}${language}\n${code}\n${fence}`} />
      {data.cut && <div className="settings__note">Only the start of the file is shown.</div>}
    </>
  )
}
