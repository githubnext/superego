// Settings → Remote & Access → Storage: what its data folder holds (`storage.usage`, measured when the page opens and on
// Refresh, never with the settings), and the cleanups: archived and orphaned threads' media, leftover worktrees (one
// with uncommitted changes only once confirmed), the database compacted. Each says what it freed, or what failed.
// The rows are there from the start, their numbers filled in as they're measured, and kept while measured again.
import { useState, type ReactNode } from 'react'
import { isKept, type SectionInfo, type ThreadInfo } from '@superegotools/protocol'
import { Button } from '@superegotools/ui'
import { useHome } from '../away.tsx'
import { isLive } from '../machine-state.ts'
import { useMethod, type MethodState } from '../client.ts'
import { useRegistry } from '../registry.tsx'
import { useMachines } from '../state.tsx'
import { ago } from '../web-access.tsx'

type Tally = { bytes: number; count: number }
type Media = Tally & { files: number; archived: Tally; orphaned: Tally; prunable: Tally }
type Leftover = { path: string; bytes: number; thread?: string; changes: number | null; error?: string }
export type StorageUsage = {
  dataDir: string; measuredAt: number; days: number
  database: { bytes: number; threads: number; archived: number; compactable: boolean }
  attachments: Media; canvas: Media
  worktrees: Tally & { active: Tally; leftover: Leftover[] }
}
type Problem = { path: string; message: string }
/** What a cleanup said: freed this much, or failed, by row. */
type Outcome = { text: string; errors?: Problem[] }

/** Bytes as people read them: 0 B, 812 KB, 4.2 MB, 1.3 GB (powers of 1024, as `du -h`). */
export function bytes(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = n / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++ }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const changesOf = (tree: Leftover) => tree.changes === null ? "changes can't be told" : tree.changes === 0 ? 'clean' : `${plural(tree.changes, 'uncommitted change')}`

export function Storage({ target }: { target: string; section: SectionInfo }) {
  const connected = isLive(useMachines().find((m) => m.id === target))
  const usage = useMethod<StorageUsage>(target, 'storage.usage', {}, { enabled: connected })
  const { dispatch } = useRegistry().router
  const run = (id: string, params: Record<string, unknown>) => dispatch(id, params, { machine: target, source: 'settings' })
  return <>
    <StorageCard usage={usage} connected={connected} run={run} />
    {target === 'local' && <KeptThreads run={run} />}
  </>
}

/**
 * The conversations kept here of threads whose machine went with them (`isKept`), each to be deleted for good: they're
 * archived threads like any, but nothing else has them.
 */
function KeptThreads({ run }: { run(id: string, params: Record<string, unknown>): Promise<unknown> }) {
  const home = useHome('away')
  const { data, error, refetch } = useMethod<ThreadInfo[]>('local', 'thread.list', { archived: true }, { enabled: Boolean(home) })
  const [confirming, setConfirming] = useState<string>()
  const [busy, setBusy] = useState<string>()
  const [failed, setFailed] = useState<Record<string, string>>({})
  const kept = (data ?? []).filter((t) => isKept(t.id))
  if (!home || (!kept.length && !error)) return null
  const forget = async (thread: ThreadInfo) => {
    setBusy(thread.id)
    setConfirming(undefined)
    setFailed(({ [thread.id]: _was, ...rest }) => rest)
    try { await run('thread.forget', { thread: thread.id }) } catch (e) {
      console.error(`Deleting the kept conversation ${thread.id} failed`, e)
      setFailed((was) => ({ ...was, [thread.id]: (e as Error).message }))
    }
    setBusy(undefined)
    refetch()
  }
  return (
    <div className="settings-card storage__kept">
      <Row title="Conversations of deleted machines" detail={error ? `Couldn't list them: ${error.message}` : plural(kept.length, 'thread')} warn={Boolean(error)} />
      {kept.map((thread) => (
        <Row key={thread.id} nested title={<span className="superego-selectable">{thread.title}</span>} detail={[thread.project.name, thread.copy?.ended?.title].filter(Boolean).join(' · ')}
          outcome={failed[thread.id] ? { text: '', errors: [{ path: '', message: failed[thread.id]! }] } : undefined}>
          {confirming === thread.id
            ? <Confirm label="Delete" danger onCancel={() => setConfirming(undefined)} onConfirm={() => void forget(thread)} />
            : <Button disabled={busy !== undefined} onClick={() => setConfirming(thread.id)}>{busy === thread.id ? 'Deleting…' : 'Delete'}</Button>}
        </Row>
      ))}
    </div>
  )
}

/** The card, given the measure (`storage.usage`'s, as useMethod has it) and what runs a cleanup on its machine. */
export function StorageCard({ usage, connected, run: dispatch }: {
  usage: MethodState<StorageUsage>; connected: boolean; run(id: string, params: Record<string, unknown>): Promise<unknown>
}) {
  const [running, setRunning] = useState<string>()
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({})
  const [confirming, setConfirming] = useState<string>()
  const data = usage.data
  const measuring = usage.loading

  /** Run a cleanup, say how it went under its row (`key`), and measure again. */
  const run = async (key: string, id: string, params: Record<string, unknown>, said: (answer: never) => Outcome) => {
    setRunning(key)
    setConfirming(undefined)
    setOutcomes((o) => { const { [key]: _was, ...rest } = o; return rest })
    try {
      const answer = await dispatch(id, params)
      const outcome = said(answer as never)
      for (const error of outcome.errors ?? []) console.error(`${id}: ${error.path}: ${error.message}`)
      setOutcomes((o) => ({ ...o, [key]: outcome }))
    } catch (error) {
      console.error(`${id} failed:`, error)
      setOutcomes((o) => ({ ...o, [key]: { text: '', errors: [{ path: '', message: (error as Error).message }] } }))
    } finally {
      setRunning(undefined)
      usage.refetch()
    }
  }
  const busy = Boolean(running) || !connected
  const value = (text: (d: StorageUsage) => string) => data ? text(data) : usage.error ? '—' : 'Measuring…'
  const media = (m: Media) => `${bytes(m.bytes)} · ${plural(m.count, 'thread')}${m.archived.count ? ` · ${bytes(m.archived.bytes)} archived` : ''}${m.orphaned.count ? ` · ${bytes(m.orphaned.bytes)} of no thread` : ''}`
  const prunable = data ? data.attachments.prunable.bytes + data.canvas.prunable.bytes : 0
  const leftover = data?.worktrees.leftover ?? []
  const clean = leftover.filter((t) => t.changes === 0)
  const relative = (path: string) => data && path.startsWith(`${data.dataDir}/`) ? path.slice(data.dataDir.length + 1) : path

  return (
    <div className="storage">
      <div className="storage__head">
        <span className="settings__note">
          {usage.error ? <span className="setting__error">Couldn't measure it: {usage.error.message}</span>
            : data ? <>Measured {ago(data.measuredAt)}{measuring ? ' · measuring again…' : ''}</> : 'Measuring…'}
        </span>
        <Button disabled={measuring || busy} onClick={() => usage.refetch()}>Refresh</Button>
      </div>
      <div className="settings-card">
        <Row title="Database" detail={value((d) => `${bytes(d.database.bytes)} · ${plural(d.database.threads, 'thread')}, ${d.database.archived} archived`)}
          note="Compacting gives back the space of what was deleted. Threads wait while it runs." outcome={outcomes.database}>
          <Button disabled={busy || !data?.database.compactable} onClick={() => void run('database', 'storage.compact', {}, (a: { bytes: number }) => ({ text: `Freed ${bytes(a.bytes)}.` }))}>
            {running === 'database' ? 'Compacting…' : 'Compact'}
          </Button>
        </Row>
        <Row title="Attachments" detail={value((d) => media(d.attachments))} />
        <Row title="Canvas images" detail={value((d) => media(d.canvas))} />
        <Row title="Archived threads' files"
          detail={value((d) => prunable ? `${bytes(prunable)} of threads archived over ${d.days} days ago, or deleted` : `Nothing of threads archived over ${d.days} days ago, or deleted`)}
          note="Their attachments and canvas images. The threads and their transcripts stay." outcome={outcomes.media}>
          {confirming === 'media'
            ? <Confirm label="Remove" onCancel={() => setConfirming(undefined)} onConfirm={() => void run('media', 'storage.pruneMedia', { days: data!.days },
                (a: { removed: { attachments: number; canvas: number }; bytes: number; errors: Problem[] }) => ({ text: `Freed ${bytes(a.bytes)}.`, errors: a.errors }))} />
            : <Button disabled={busy || !prunable} onClick={() => setConfirming('media')}>{running === 'media' ? 'Removing…' : 'Remove'}</Button>}
        </Row>
        <Row title="Worktrees"
          detail={value((d) => `${bytes(d.worktrees.bytes)} · ${d.worktrees.active.count} in use${leftover.length ? ` · ${leftover.length} left by archived or deleted threads` : ''}`)}
          note={leftover.length ? 'Their branches stay: an archived thread unarchived gets its worktree back from its last commit.' : undefined}
          outcome={outcomes.worktrees}>
          {confirming === 'worktrees'
            ? <Confirm label="Remove" onCancel={() => setConfirming(undefined)} onConfirm={() => void run('worktrees', 'storage.removeWorktrees', { paths: clean.map((t) => t.path) }, worktreesSaid)} />
            : <Button disabled={busy || !clean.length} onClick={() => setConfirming('worktrees')}>
                {running === 'worktrees' ? 'Removing…' : clean.length ? `Remove ${clean.length} clean` : 'Remove clean'}
              </Button>}
        </Row>
        {leftover.map((tree) => {
          const key = `tree:${tree.path}`
          const dirty = tree.changes !== 0
          return (
            <Row key={tree.path} nested title={<span className="storage__path superego-selectable" title={tree.path}>{relative(tree.path)}</span>}
              detail={`${bytes(tree.bytes)} · ${tree.thread ? `archived thread ${tree.thread}` : 'no thread'} · ${changesOf(tree)}`}
              warn={dirty} outcome={outcomes[key]}>
              {confirming === key
                ? <Confirm label={dirty ? 'Remove with its changes' : 'Remove'} danger={dirty} onCancel={() => setConfirming(undefined)}
                    onConfirm={() => void run(key, 'storage.removeWorktrees', { paths: [tree.path], ...(dirty ? { dirty: true } : {}) }, worktreesSaid)} />
                : <Button disabled={busy} onClick={() => setConfirming(key)}>{running === key ? 'Removing…' : 'Remove'}</Button>}
            </Row>
          )
        })}
      </div>
    </div>
  )
}

const worktreesSaid = (a: { removed: number; bytes: number; skipped: { path: string }[]; errors: Problem[] }): Outcome => ({
  text: `Removed ${plural(a.removed, 'worktree')}, freed ${bytes(a.bytes)}.${a.skipped.length ? ` Kept ${a.skipped.length} with uncommitted changes.` : ''}`,
  errors: a.errors,
})

function Row({ title, detail, note, warn, nested, outcome, children }: {
  title: ReactNode; detail: string; note?: string | undefined; warn?: boolean; nested?: boolean; outcome?: Outcome | undefined; children?: ReactNode
}) {
  return (
    <div className={`setting storage__row ${nested ? 'storage__row--nested' : ''}`}>
      <div className="setting__label">
        <div>{title}</div>
        <div className={warn ? 'storage__warn' : 'settings__note'}>{detail}</div>
        {note && <div className="settings__note">{note}</div>}
        {outcome?.text && <div className="storage__done">{outcome.text}</div>}
        {outcome?.errors?.map((e, i) => <div key={i} className="setting__error superego-selectable">{e.path ? `${e.path}: ` : ''}{e.message}</div>)}
      </div>
      {children && <div className="setting__control storage__actions">{children}</div>}
    </div>
  )
}

function Confirm({ label, danger, onConfirm, onCancel }: { label: string; danger?: boolean; onConfirm(): void; onCancel(): void }) {
  return (
    <>
      <Button onClick={onCancel}>Cancel</Button>
      <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm}>{label}</Button>
    </>
  )
}
