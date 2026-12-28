// git, UI half: Changes, a pane beside the thread (from its pane menu, ⌘⇧D, or the agent's pane_open "diff") with what
// changed in its folder, file by file, refreshed as the thread moves on. Its header picks what they're measured from
// (uncommitted, staged, since the branch left main, since its upstream), kept in the pane's params. Its tab in the strip
// says how much: its core files' +N −N, the tests, lockfiles and generated files counted apart (in its tooltip). Drawn by
// the kit's `DiffFilesView` (loaded with @pierre/diffs only once shown): the files are listed whole, the tests, lockfiles
// and generated files after the rest, each file's patch fetched only as it's scrolled to; those, and large diffs, folded
// until asked for. Files git doesn't track yet are rows among them, marked, read (and counted) only as they're scrolled
// to. Each file opens beside from its row. Its header's Folders lists them by folder, to go to one.
// Its header's @ (and `@changes:` in the composer) puts the changes in a message, by their base: `@changes:staged`.
// With the `diff.intents` setting on, its header toggles By file ↔ By intent (kept in its params): the changes' whole
// diff grouped by the thread's model, drawn as the setting says (cards, or an outline beside it), once the user says to
// group them.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  call, coreFirst, defineAction, defineUiExtension, DiffFiles, DiffFilesView, DiffFoldersToggle, DiffSizeStat, diffSize, DiffWrapToggle, describeSize, foldedApart, fileKind, has, IntentDiff, IntentToggle, PaneAction, PaneHeader, PaneItem, PaneMessage, PaneNote, preloadMethod, useDiffFolders, useDispatch, useMethod, usePaneMention, useRegistry,
  useIntents, useIntentsMode, useTabNote, type DiffView, type MachineEntry, type PaneProps, type PaneSuggestion, type ThreadInfo,
} from '@superegotools/app/ui'
import { ArrowClockwiseIcon, CaretDownIcon, FileTextIcon, GitBranchIcon, GitDiffIcon, Menu } from '@superegotools/ui'
import './styles.css'
import {
  about, baseLabel, BASES, BASES_OF, CHANGES, changesLabel, DIFF, INTENTS, MENTION, PATCHES, type Base, type BaseChoice, type ChangedFile, type Changes, type ChangesParams, type Patches,
  type PatchesParams,
} from './shared.ts'

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.pane(CHANGES, {
      title: 'Changes', icon: GitDiffIcon, component: ChangesPane, menu: true,
      // Opened from the menu, it measures from the folder's default base: the params it asks with then.
      preload: ({ machine, thread }) => void preloadMethod(machine.id, DIFF, { thread: thread.id }),
    })
    // On the mat beside a thread with no pane open, its changes (after its pull request and a dev server).
    superego.paneSuggestion(useChangesSuggestion, { order: 30 })
    superego.action(defineAction({
      id: 'git.changes', title: 'Show changes', keys: 'mod+shift+d',
      when: (c) => Boolean(c.selection),
      run: async (_p, c) => { if (c.selection) await c.dispatch('pane.open', { thread: c.selection.thread, kind: CHANGES }, { machine: c.selection.machine, source: 'git' }) },
    }))
    // `@changes:` offers the bases the thread's folder has; a sent one opens Changes from it.
    superego.composer.mention({
      kind: MENTION, title: 'Changes', icon: GitDiffIcon,
      async list({ machine, thread }) {
        if (!thread || !has(machine, `ext:${about.name}`)) return []
        const bases = await call<BaseChoice[]>(machine.id, BASES_OF, { thread: thread.id })
        return bases.map((b) => ({ id: b.base, label: changesLabel(b), detail: 'Changes' }))
      },
    })
    superego.link({
      match: `${MENTION}:`,
      open(href, { machine, thread }) {
        const base = decodeURIComponent(href.slice(MENTION.length + 1)) as Base
        if (!BASES.includes(base)) return 'Not a base of changes'
        if (!machine || !thread) return 'Open it from its thread'
        return superego.dispatch('pane.open', { thread: thread.id, kind: CHANGES, params: { base } satisfies ChangesParams }, { machine }).then(() => undefined, (error: Error) => error.message)
      },
      target: (href) => `Changes: ${decodeURIComponent(href.slice(MENTION.length + 1))}`,
    })
  },
})

/**
 * The thread's changes on the mat, from its folder's own base: "3 files +25 −5". Asked only while the mat shows (this
 * hook is drawn then), again as the thread moves on; none while there are none. What failed is said in their place.
 */
function useChangesSuggestion({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }): PaneSuggestion | undefined {
  const { data, error } = useMethod<Changes>(machine.id, DIFF, { thread: thread.id }, { enabled: has(machine, `ext:${about.name}`), refresh: `${thread.activeAt}/${thread.status.state}` })
  useEffect(() => { if (error) console.error(`git: counting ${thread.id}'s changes:`, error) }, [error])
  if (error) return { kind: CHANGES, title: 'Changes', detail: `Couldn't count them: ${error.message}`, icon: GitDiffIcon }
  if (!data?.repo || !data.files.length) return undefined
  const files = `${data.files.length.toLocaleString()} file${data.files.length === 1 ? '' : 's'}`
  return {
    kind: CHANGES, title: 'Changes', icon: GitDiffIcon,
    detail: data.additions || data.deletions ? <>{files} <DiffSizeStat size={diffSize(data.files)} /></> : files,
  }
}

/** A file as the pane lists it: one of git's diff, or one git doesn't track yet, its lines counted as it's read. */
type Row = ChangedFile & { untracked?: boolean; uncounted?: boolean }

/** How many files' patches are asked for at once. */
const CHUNK = 8
/** Each look at a folder's changes: with a file's path, what its diff is cached by. */
let looks = 0

/** The folder's changes by git, from the base the pane keeps, refreshed as the thread moves on. */
function ChangesPane({ machine, thread, pane }: PaneProps) {
  const registry = useRegistry()
  const dispatch = useDispatch()
  const params = (pane.params ?? {}) as ChangesParams
  const { base } = params
  const refresh = `${thread.activeAt}/${thread.status.state}`
  const { data: changes, error, refetch } = useMethod<Changes>(machine.id, DIFF, { thread: thread.id, ...(base ? { base } : {}) }, { refresh })
  // By intent where the setting offers it (and the machine's git can), once the user chooses it.
  const mode = useIntentsMode()
  const offered = mode !== 'off' && has(machine, 'ext:git@^2.1')
  const view: DiffView = offered && params.view === 'intents' ? 'intents' : 'files'
  const intents = useIntents(machine.id, INTENTS, { thread: thread.id, ...(base ? { base } : {}) }, { enabled: view === 'intents' && Boolean(changes?.repo), refresh: [refresh, thread.model] })
  const folders = useDiffFolders()
  // What the patches are asked of: the list last given, its base and the commit it's against.
  const of = useRef<{ base: Base; ref: string } | undefined>(undefined)
  const shown = changes?.repo ? changes.base : undefined
  // A list for each base shown: looked at afresh as the thread moves on, each file keeping its place and patch.
  const files = useMemo(() => new DiffFiles<Row>(async (_from, chunk) => {
    if (!of.current) return undefined
    const params: PatchesParams = { thread: thread.id, ...of.current, files: chunk.map((f) => ({ path: f.path, ...(f.previous ? { previous: f.previous } : {}), ...(f.untracked ? { untracked: true } : {}) })) }
    return (await call<Patches>(machine.id, PATCHES, params)).patches
  }, { chunk: CHUNK, missing: "git didn't give its diff", fold: foldedApart }), [machine.id, thread.id, shown]) // eslint-disable-line react-hooks/exhaustive-deps
  // The files git doesn't track yet, among the rest; under them, by name, where the machine's git can't read them.
  const inline = has(machine, 'ext:git@^2.6')
  const untracked = changes?.repo ? changes.untracked : []
  const rows = useMemo((): Row[] => {
    if (!changes?.repo) return []
    const generated = new Set(changes.generated)
    return [...changes.files, ...(inline ? changes.untracked : []).map((path): Row => ({
      path, change: 'added', additions: 0, deletions: 0, untracked: true, uncounted: true, ...(generated.has(path) ? { generated: true } : {}),
    }))]
  }, [changes, inline])
  useLayoutEffect(() => {
    if (!changes?.repo) return
    of.current = { base: changes.base, ref: changes.ref }
    // Its source first, then docs and config; its tests, lockfiles and generated files after those, folded.
    files.set(coreFirst(rows), `${changes.ref}:${++looks}`)
  }, [changes, rows, files])

  const size = useMemo(() => diffSize(changes?.repo ? changes.files : []), [changes])
  const sized = changes?.repo && (changes.additions > 0 || changes.deletions > 0)
  useTabNote(sized ? <DiffSizeStat size={size} /> : null, `${size.core.additions}/${size.core.deletions}/${describeSize(size) ?? ''}`)
  const choice = changes?.repo ? changes.bases.find((b) => b.base === changes.base) : undefined
  usePaneMention(choice ? { kind: MENTION, id: choice.base, title: changesLabel(choice) } : undefined)
  // What a button here asked that failed (a file's pane, another base, Wrap lines), said under the header.
  const [failed, setFailed] = useState<string>()
  const act = useCallback((action: string, params: Record<string, unknown>, what: string) => {
    setFailed(undefined)
    dispatch(action, params, { machine: machine.id, source: 'git' }).catch((e: unknown) => {
      console.error(`git: ${what} failed:`, e)
      setFailed(`Couldn't ${what}: ${e instanceof Error ? e.message : String(e)}`)
    })
  }, [dispatch, machine.id])
  const open = useCallback((path: string) => {
    const kind = fileKind(registry, { machine: machine.id, thread }, path)
    if (kind) act('pane.open', { thread: thread.id, kind, params: { path } }, `open ${path}`)
  }, [registry, machine.id, thread, act])
  const extra = useCallback((file: Row) => file.change === 'removed' && !file.onDisk ? null : <>
    {(file.untracked || file.onDisk) && <span className="git-badge">{file.untracked ? 'Untracked' : 'Still on disk'}</span>}
    <button type="button" className="git-open" title={`Open ${file.path}`} aria-label={`Open ${file.path}`} onClick={(e) => { e.stopPropagation(); open(file.path) }}><FileTextIcon size={13} aria-hidden /></button>
  </>, [open])
  const footer = useMemo(() => untracked.length && !inline ? (
    <div className="git-untracked">New, not tracked yet: {untracked.map((path) => (
      <button key={path} type="button" className="git-untracked__file" onClick={() => open(path)}>{path}</button>
    ))}</div>
  ) : undefined, [untracked, inline, open])

  if (error) return <PaneMessage>{error.message}</PaneMessage>
  if (!changes) return <PaneMessage>Loading…</PaneMessage>
  if (!changes.repo) return <PaneMessage>{thread.cwd} isn't a git repository.</PaneMessage>
  const count = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`
  const update = (next: ChangesParams, what: string) => act('pane.update', { thread: thread.id, pane: pane.id, params: { ...params, ...next } satisfies ChangesParams }, what)
  const pick = (next: Base) => update({ base: next }, 'change what the changes are from')
  const show = (next: DiffView) => update({ view: next }, 'change how the changes show')
  const byIntent = view === 'intents' && mode !== 'off' && changes.files.length > 0
  const list = rows.length
    ? <DiffFilesView<Row> key={changes.base} files={files} extra={extra} footer={footer} scrollKey={changes.base} folders={byIntent ? undefined : folders} />
    : footer ?? <PaneMessage>No changes.</PaneMessage>
  return (
    <div className="git-changes">
      <PaneHeader>
        <BasePicker bases={changes.bases} base={changes.base} onPick={pick} />
        {offered && <IntentToggle value={view} onChange={show} />}
        <PaneNote>
          {(changes.files.length > 0 || !untracked.length) && count(changes.files.length, 'file')}{sized && <> · <DiffSizeStat size={size} /></>}
          {untracked.length > 0 && `${changes.files.length ? ' · ' : ''}${untracked.length.toLocaleString()} untracked`}
        </PaneNote>
        {rows.length > 0 && !byIntent && <DiffFoldersToggle folders={folders} />}
        <PaneAction label="Refresh" icon={ArrowClockwiseIcon} shrink onClick={refetch} />
        {rows.length > 0 && <DiffWrapToggle onError={setFailed} />}
      </PaneHeader>
      {failed && <div className="git-failed superego-selectable" role="alert">{failed}</div>}
      {byIntent && untracked.length > 0 && <div className="git-left-out">{count(untracked.length, 'untracked file')} left out: not grouped or sent to a model.</div>}
      {byIntent
        ? <IntentDiff machine={machine.id} direction={mode} data={intents.data} error={intents.error} loading={intents.loading} grouping={intents.grouping} moved={intents.moved} model={thread.model} onGroup={intents.group}>{list}</IntentDiff>
        : list}
    </div>
  )
}

/**
 * In the header: the base the changes are measured from, a menu of the ones the folder offers. Short of room, it goes
 * after Refresh, its choices in the header's ···.
 */
function BasePicker({ bases, base, onPick }: { bases: BaseChoice[]; base: Base; onPick(base: Base): void }) {
  const choices = (
    <Menu.RadioGroup value={base} onValueChange={onPick}>
      {bases.map((b) => <Menu.RadioItem key={b.base} value={b.base} closeOnClick>{baseLabel(b)}</Menu.RadioItem>)}
    </Menu.RadioGroup>
  )
  return (
    <PaneItem label="Changes from" icon={GitBranchIcon} priority={60} menu={<><Menu.GroupLabel>Changes from</Menu.GroupLabel>{choices}</>}>
      <Menu.Root>
        <Menu.Trigger className="pane-header__button git-base" aria-label="Changes from">
          {baseLabel(bases.find((b) => b.base === base)!)}<CaretDownIcon size={10} weight="bold" aria-hidden />
        </Menu.Trigger>
        <Menu.Popup>{choices}</Menu.Popup>
      </Menu.Root>
    </PaneItem>
  )
}
