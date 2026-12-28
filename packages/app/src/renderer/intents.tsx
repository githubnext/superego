// A diff grouped by intent, for a pane that shows changes (git's Changes, github's pull request's Files): the app
// setting `diff.intents` says whether panes offer it and how it's drawn, and a pane's header toggles By file ↔ By
// intent. Two ways to draw it, to try both:
// - `cards`: a card per group, stacked, each with its title, why in plain words, its files and +N −N; opened, the
//   group's hunks as a diff.
// - `outline`: the groups numbered in a narrow outline beside the whole diff, each hunk marked at its start with its
//   group's number and colour; picking a group shows only its hunks.
// Either way the hunks are drawn by the kit's `DiffFilesView`, as Changes draws a file: each file with just the hunks
// shown (`hunkFiles`), read from the diff the grouping was made of, so the ids the model was shown are the ones drawn.
// The model is asked only when the user says so: By intent first says what grouping does, with a button to group (a
// grouping kept for the diff shows at once, costing nothing). While it's grouped the pane's own diff shows, under a
// quiet line saying so, or why it failed.

import { useCallback, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { hunksOf, OTHER_CHANGES, parseDiff, type DiffHunk, type Intent, type IntentsAnswer } from '@superegotools/protocol'
import { Button, type SegmentedOption } from '@superegotools/ui'
import type { MachineId } from '../shared/bridge.ts'
import { call, useAppSetting, useMethod, useSettings } from './client.ts'
import { DiffStat } from './diff.tsx'
import { DiffFiles, splitDiff, type DiffEntry, type DiffPatch } from './diffs/files.ts'
import { DiffFilesView, type DiffAnnotation } from './diffs/view.tsx'
import { PaneTabs } from './pane-header.tsx'
import { useShell } from './state.tsx'

/** The app setting: whether panes offer changes by intent, and drawn how. */
export const INTENTS_SETTING = 'diff.intents'
export type IntentsMode = 'off' | 'cards' | 'outline'
export const INTENTS_MODES: { value: IntentsMode; label: string; description: string }[] = [
  { value: 'off', label: 'Off', description: 'File by file only.' },
  { value: 'cards', label: 'Cards', description: "Stacked summary cards, expanding into each group's hunks." },
  { value: 'outline', label: 'Outline', description: 'Numbered outline beside the full diff; click a group to filter.' },
]

/** How the changes show in a pane: file by file, or by intent. */
export type DiffView = 'files' | 'intents'
const VIEWS: SegmentedOption<DiffView>[] = [{ value: 'files', label: 'By file' }, { value: 'intents', label: 'By intent' }]

/** The `diff.intents` setting, as it is now (`off` until it's read). */
export function useIntentsMode(): IntentsMode {
  const [mode] = useAppSetting<IntentsMode>(INTENTS_SETTING)
  return mode === 'cards' || mode === 'outline' ? mode : 'off'
}

/**
 * In a pane's header (or the bar over its diffs): By file or By intent. Short of room, it gives way as a header's tabs
 * do, its choices radio rows of the ···.
 */
export const IntentToggle = ({ value, onChange }: { value: DiffView; onChange(view: DiffView): void }) =>
  <PaneTabs label="Show changes" className="intent-toggle" options={VIEWS} value={value} onChange={onChange} priority={50} />

/** A press of Group by intent, for the question it was pressed on: under way until it ends, then what came of it, `at` that state of things. */
type Pressed = { of: string; at?: string; data?: IntentsAnswer; error?: Error }

/**
 * A grouping by intent, looked for with `method` on a machine with `params` (as `useMethod`, again as `refresh`, what the
 * diff and the thread's model are of, or the machine's model settings change): one kept for the diff, or `ungrouped`.
 * Looking never spends anything. `group()`: the user said to, so the model is asked (`group: true`), once for each press;
 * `grouping` until it ends, whatever changes meanwhile. What came of it shows until something changes. `moved`: ungrouped
 * now, though a grouping showed before of another diff (the changes moved on).
 */
export function useIntents(machineId: MachineId, method: string, params: object, { enabled = true, refresh }: { enabled?: boolean; refresh?: unknown } = {}) {
  const now = JSON.stringify([refresh ?? null, ...useModelSettings(machineId, enabled)])
  const look = useMethod<IntentsAnswer>(machineId, method, params, { enabled, refresh: now })
  const of = JSON.stringify([machineId, method, params])
  const [last, setLast] = useState<Pressed>()
  const pressed = last?.of === of ? last : undefined
  const grouping = pressed !== undefined && pressed.at === undefined
  const ended = pressed?.at === now ? pressed : undefined
  const latest = useRef(now)
  latest.current = now
  const group = () => {
    if (grouping) return
    const press: Pressed = { of }
    const end = (came: Pressed) => setLast((was) => was === press ? came : was)
    setLast(press)
    call<IntentsAnswer>(machineId, method, { ...params, group: true }).then((data) => {
      // Of how things were when it was pressed: moved on since, what's kept is looked for again.
      end({ of, at: now, data })
      if (latest.current !== now) look.refetch()
    }, (error: unknown) => {
      console.error(`${method}: grouping failed:`, error)
      end({ of, at: latest.current, error: error instanceof Error ? error : new Error(String(error)) })
    })
  }
  const data = ended?.data ?? look.data
  const shown = useRef<string>(undefined)
  if (data?.state === 'grouped' && data.intents.length) shown.current = data.diff
  const moved = shown.current !== undefined && data?.state === 'ungrouped' && data.diff !== shown.current
  return { data, error: grouping ? undefined : ended ? ended.error : look.error, loading: grouping || look.loading, grouping, moved, group }
}

/** What a machine's model settings come to: the default model, and the Quick model as its menu names it (signed out, it says so). */
function useModelSettings(machineId: MachineId, enabled: boolean) {
  const settings = useSettings(machineId, enabled)
  const quick = settings?.values['agent.quick'] ?? null
  const menu = settings?.sections.flatMap((section) => section.settings).find((setting) => setting.key === 'agent.quick')
  const label = menu?.type === 'choice' ? menu.options.find((option) => option.value === quick)?.label : undefined
  return [settings?.values['agent.model'] ?? null, quick, label ?? null]
}

/** Colours for groups, in order; "Other changes" and those past them in the last. */
const COLORS = ['oklch(0.66 0.15 255)', 'oklch(0.7 0.15 150)', 'oklch(0.72 0.15 60)', 'oklch(0.64 0.17 330)', 'oklch(0.7 0.12 200)', 'oklch(0.65 0.16 25)']
export const intentColor = (index: number, intent?: Intent) => intent?.title === OTHER_CHANGES ? 'var(--superego-faint)' : COLORS[index % COLORS.length]!

// ── The hunks, as the kit draws a diff ──────────────────────────────────────────────────────────────────────────────
/** A file as drawn by intent: listed as the kit lists one, with the hunks shown (counted by them) and their patch. */
export type HunkFile = DiffEntry & { hunks: DiffHunk[]; patch: DiffPatch }

/**
 * `diff`'s files with only the hunks `only` names (by id; none: all of them), in the diff's order: each counted by its
 * hunks shown, its patch theirs (from the first `@@`), a file with none left out. How each changed and its path before
 * a rename are git's head's (`splitDiff`); the hunks and their ids are what the grouping was made of (`hunksOf`).
 */
export function hunkFiles(diff: string, only?: ReadonlySet<string>): HunkFile[] {
  const { files: entries } = splitDiff(diff)
  return parseDiff(diff).flatMap((file, index): HunkFile[] => {
    const hunks = hunksOf(file, index).filter((h) => !only || only.has(h.id))
    const entry = entries[index]
    if (!hunks.length || !entry) return []
    const lines = hunks.flatMap((h) => h.lines)
    const at = lines.findIndex((l) => l.startsWith('@@'))
    return [{
      ...entry, hunks,
      additions: hunks.reduce((n, h) => n + h.added, 0), deletions: hunks.reduce((n, h) => n + h.removed, 0),
      patch: { ...at >= 0 ? { patch: lines.slice(at).join('\n') } : {}, ...entry.previous ? { previous: entry.previous } : {} },
    }]
  })
}

/** A hunk's mark: its group's number, title and colour. */
export type HunkMark = { n: number; title: string; color: string }

/** Where a hunk starts, to mark it: its first line on the new side, or on the old one for a hunk that only removes. */
export function hunkStart(hunk: DiffHunk): { side: 'old' | 'new'; line: number } | undefined {
  const head = hunk.lines.find((l) => l.startsWith('@@'))
  const at = head && /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(head)
  if (!at) return undefined
  return at[4] === '0' ? { side: 'old', line: Math.max(1, Number(at[1])) } : { side: 'new', line: Math.max(1, Number(at[3])) }
}

let hunkLists = 0

/** `files` (`hunkFiles`) drawn by the kit, filling what they're in; `marks`, each hunk's group named where it starts. */
function HunkDiff({ files, marks }: { files: HunkFile[]; marks?: ReadonlyMap<string, HunkMark> | undefined }) {
  const list = useMemo(() => {
    const made = new DiffFiles<HunkFile>(async (_from, chunk) => chunk.map((f) => f.patch), { chunk: 50, atOnce: 1 })
    made.set(files, `intents-${++hunkLists}`)
    return made
  }, [files])
  const annotations = useCallback((file: HunkFile) => file.hunks.flatMap((hunk): DiffAnnotation<HunkMark>[] => {
    const mark = marks?.get(hunk.id)
    const start = mark && hunkStart(hunk)
    return mark && start ? [{ ...start, data: mark }] : []
  }), [marks])
  const renderAnnotation = useCallback((mark: HunkMark) => (
    <span className="intent-mark" style={{ '--intent-color': mark.color } as CSSProperties}><span className="intent-mark__n">{mark.n}</span>{mark.title}</span>
  ), [])
  return marks
    ? <DiffFilesView<HunkFile, HunkMark> files={list} annotations={annotations} renderAnnotation={renderAnnotation} />
    : <DiffFilesView<HunkFile> files={list} />
}

// ── Drawn ───────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Changes by intent, as the pane's setting draws them (`direction`), from `useIntents`' state. Ungrouped: what
 * grouping does, and Group by intent (`onGroup`), naming the model it'd ask (`model`, the thread's, where `machine`'s
 * daemon doesn't say), or why there's none, with the way to its Settings. While it's grouped (`grouping`), or
 * failed to, the pane's own diff as it draws it (`children`), under a line saying so (Retry: `onGroup`).
 */
export function IntentDiff({ machine, direction, data, error, loading, grouping, moved, model, onGroup, children }: {
  machine: MachineId; direction: Exclude<IntentsMode, 'off'>; data: IntentsAnswer | undefined; error: Error | undefined; loading: boolean; grouping: boolean; moved?: boolean
  model?: string | undefined; onGroup(): void; children: ReactNode
}) {
  const working = loading && grouping
  if (error) return <><IntentsLine problem>Couldn't group by intent: {error.message} <button type="button" className="intents-line__act" onClick={onGroup}>Retry</button></IntentsLine>{children}</>
  if (data?.state === 'grouped' && data.intents.length) {
    return (
      <div className="intent-diff">
        {working && <IntentsLine>Grouping by intent…</IntentsLine>}
        {direction === 'cards' ? <IntentCards diff={data.diff} intents={data.intents} /> : <IntentOutline diff={data.diff} intents={data.intents} />}
      </div>
    )
  }
  if (working) return <><IntentsLine>Grouping by intent…</IntentsLine>{children}</>
  if (data?.state === 'ungrouped') return <IntentsIntro machine={machine} moved={moved} model={data.model ?? model} unavailable={data.unavailable} onGroup={onGroup} />
  // Nothing to group (no hunks); or looking for a grouping kept, a moment.
  return data ? <>{children}</> : null
}

/** Before the model is asked: what grouping does, and the button that asks it; with no model to ask, why, and the way to set one. */
function IntentsIntro({ machine, moved, model, unavailable, onGroup }: {
  machine: MachineId; moved?: boolean | undefined; model?: string | undefined; unavailable?: string | undefined; onGroup(): void
}) {
  return (
    <div className="intents-intro">
      <p className="intents-intro__title">{moved ? 'The changes moved on since they were grouped' : 'Read these changes by intent'}</p>
      <p className="intents-intro__text">
        A model reads the diff and sorts its hunks into a few groups by what each part is for, in an order to review
        them. Every line stays as it is.
      </p>
      {unavailable ? (
        <>
          <p className="intents-intro__problem superego-selectable" role="status">{unavailable}.</p>
          <OpenSettings machine={machine} />
        </>
      ) : (
        <>
          <Button variant="primary" className="intents-intro__go" onClick={onGroup}>{moved ? 'Group again' : 'Group by intent'}</Button>
          {model && <p className="intents-intro__model">Runs {model} once on this diff.</p>}
        </>
      )}
    </div>
  )
}

/** To the machine's Models & Providers, where the Quick model is set. */
function OpenSettings({ machine }: { machine: MachineId }) {
  const { openSettings } = useShell()
  return <Button variant="primary" className="intents-intro__go" onClick={() => openSettings(machine)}>Open Settings</Button>
}

/** The quiet line over a diff: what its grouping is doing; a problem's text selectable. */
const IntentsLine = ({ children, problem }: { children: ReactNode; problem?: boolean }) =>
  <div className={`intents-line${problem ? ' intents-line--problem superego-selectable' : ''}`} role="status">{children}</div>

/** A group's hunks: their files (by path) and how much they add and remove. */
function measure(intent: Intent, byId: Map<string, DiffHunk>) {
  const paths: string[] = []
  let added = 0
  let removed = 0
  for (const id of intent.hunks) {
    const hunk = byId.get(id)
    if (!hunk) continue
    if (!paths.includes(hunk.path)) paths.push(hunk.path)
    added += hunk.added
    removed += hunk.removed
  }
  return { paths, added, removed }
}

/** Every hunk of `diff`, by id. */
const hunksById = (diff: string) => new Map(parseDiff(diff).flatMap((file, i) => hunksOf(file, i)).map((h) => [h.id, h]))

/** A file's row and a line's height, as the kit draws them: a card's diff is as tall as its hunks, up to `CARD_MAX`. */
const ROW = 34
const LINE = 18
const CARD_MAX = 560

/** Direction A: a card per group, stacked; the first opened. Opened, its hunks as a diff (drawn only while it's open). */
export function IntentCards({ diff, intents }: { diff: string; intents: Intent[] }) {
  const byId = useMemo(() => hunksById(diff), [diff])
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set([0]))
  const toggle = (i: number, on: boolean) => setOpen((was) => { const next = new Set(was); if (on) next.add(i); else next.delete(i); return next })
  return (
    <div className="intent-cards">
      {intents.map((intent, i) => {
        const { paths, added, removed } = measure(intent, byId)
        const isOpen = open.has(i)
        return (
          <section key={`${i}:${intent.title}`} className="intent-card" data-open={isOpen ? '' : undefined} style={{ '--intent-color': intentColor(i, intent) } as CSSProperties}>
            <button type="button" className="intent-card__head" aria-expanded={isOpen} onClick={() => toggle(i, !isOpen)}>
              <span className="intent-card__n">{i + 1}</span>
              <span className="intent-card__text">
                <span className="intent-card__title">{intent.title}</span>
                {intent.why && <span className="intent-card__why">{intent.why}</span>}
                <span className="intent-card__files">{paths.map((path) => <span key={path} className="intent-chip" title={path}>{path.slice(path.lastIndexOf('/') + 1)}</span>)}</span>
              </span>
              <span className="intent-card__stat"><DiffStat added={added} removed={removed} /></span>
            </button>
            {isOpen && <CardDiff diff={diff} intent={intent} />}
          </section>
        )
      })}
    </div>
  )
}

/** An opened card's hunks: as tall as they are (up to `CARD_MAX`, scrolling past it), drawn by the kit. */
function CardDiff({ diff, intent }: { diff: string; intent: Intent }) {
  const files = useMemo(() => hunkFiles(diff, new Set(intent.hunks)), [diff, intent])
  const lines = files.reduce((n, f) => n + f.hunks.reduce((m, h) => m + h.lines.length, 0), 0)
  return <div className="intent-card__diff" style={{ height: Math.min(CARD_MAX, files.length * ROW + lines * LINE + 24) }}><HunkDiff files={files} /></div>
}

/**
 * Direction B: the groups numbered in an outline beside the whole diff, each hunk marked where it starts with its group's
 * number and colour. Picking a group shows only its hunks; picking it again (or All changes), all of them.
 */
export function IntentOutline({ diff, intents }: { diff: string; intents: Intent[] }) {
  const byId = useMemo(() => hunksById(diff), [diff])
  const marks = useMemo(() => {
    const map = new Map<string, HunkMark>()
    intents.forEach((intent, i) => { for (const id of intent.hunks) map.set(id, { n: i + 1, title: intent.title, color: intentColor(i, intent) }) })
    return map
  }, [intents])
  const [picked, setPicked] = useState<number>()
  const chosen = picked !== undefined ? intents[picked] : undefined
  const files = useMemo(() => hunkFiles(diff, chosen ? new Set(chosen.hunks) : undefined), [diff, chosen])
  return (
    <div className="intent-outline">
      <nav className="intent-outline__list" aria-label="Intents">
        <button type="button" className="intent-outline__item intent-outline__all" aria-pressed={!chosen} onClick={() => setPicked(undefined)}>All changes</button>
        {intents.map((intent, i) => {
          const { added, removed } = measure(intent, byId)
          return (
            <button key={`${i}:${intent.title}`} type="button" className="intent-outline__item" aria-pressed={picked === i} title={intent.why || undefined}
              style={{ '--intent-color': intentColor(i, intent) } as CSSProperties} onClick={() => setPicked(picked === i ? undefined : i)}>
              <span className="intent-outline__n">{i + 1}</span>
              <span className="intent-outline__title">{intent.title}</span>
              <span className="intent-outline__stat"><DiffStat added={added} removed={removed} /></span>
            </button>
          )
        })}
        {chosen?.why && <p className="intent-outline__why superego-selectable">{chosen.why}</p>}
      </nav>
      <div className="intent-outline__diff"><HunkDiff files={files} marks={marks} /></div>
    </div>
  )
}
