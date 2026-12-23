// Where a thread's panes were left (protocol/pane-resume.ts): one checkpoint per open pane, kept with the thread's
// metadata but out of its `ThreadInfo` (writing one tells no window: none moves for it), read by a window as it first
// shows a pane. What's written is checked here: for a pane still open (none closed is brought back) and showing what it
// showed when the place was made (`shows`: not another file since), each window's in its own order (`seq`), and one made
// before the window reconnected only over the version it knew (`base`). A checkpoint
// goes with its pane, and as what the pane shows changes (its params: another file, another base): it's of something
// else then. Its kind's owner missing (its extension off) changes nothing: it's kept for when it's back.
import { PANE_ANCHOR_MAX, RpcError, type Json, type PaneCheckpoint, type PaneCheckpointResult, type PaneCheckpointWrite } from '@superegotools/protocol'
import { clone, type ThreadMeta } from './host.ts'

/** A checkpoint as kept: with the last `seq` of each window that wrote one (the latest few, the one that wrote last last). */
export type KeptCheckpoint = PaneCheckpoint & { seqs: Record<string, number> }

/** How many windows' last writes are remembered per pane: one that wrote before these is a window gone long since. */
const VIEWS_KEPT = 8

/** A pane's params as what it shows: but for those a checkpoint replaces (where it is), keys in order; none as `{}`. */
function showing(params: Json | undefined, replaces: readonly string[]): string {
  const of = (value: Json | undefined): unknown => value && typeof value === 'object'
    ? Array.isArray(value) ? value.map(of) : Object.fromEntries(Object.keys(value).sort().map((k) => [k, of(value[k])]))
    : value ?? null
  // None at all shows what no params do.
  if (params === undefined || params === null) return '{}'
  if (typeof params !== 'object' || Array.isArray(params)) return JSON.stringify(of(params))
  return JSON.stringify(of(Object.fromEntries(Object.entries(params).filter(([name]) => !replaces.includes(name)))))
}

/** The checkpoints of a thread's open panes, by pane id: as a window reads them. */
export function checkpointsOf(meta: Pick<ThreadMeta, 'panes' | 'checkpoints'>): Record<string, PaneCheckpoint> {
  const open = new Set((meta.panes ?? []).map((p) => p.id))
  const out: Record<string, PaneCheckpoint> = {}
  for (const [pane, kept] of Object.entries(meta.checkpoints ?? {})) {
    if (open.has(pane)) out[pane] = clone({ anchor: kept.anchor, version: kept.version, at: kept.at })
  }
  return out
}

/** An anchor's size as kept, or why it can't be: a place is small, never what the pane shows. */
export function checkAnchor(anchor: Json) {
  if (!anchor || typeof anchor !== 'object' || Array.isArray(anchor)) throw new RpcError('invalid_params', "A pane's checkpoint is an object (its owner's anchor, { v, … })")
  const size = Buffer.byteLength(JSON.stringify(anchor))
  if (size > PANE_ANCHOR_MAX) throw new RpcError('invalid_params', `A pane's checkpoint is a place, ${PANE_ANCHOR_MAX} bytes at most: this one is ${size}`)
}

/**
 * Keep `write` in `meta`, if it holds (see the top of this file): what became of it. Kept, the params its kind says a
 * checkpoint replaces (`replaces`: an editor's `line`) are dropped from the pane's: where it was opened at is past.
 */
export function writeCheckpoint(meta: ThreadMeta, write: PaneCheckpointWrite, replaces: readonly string[] = [], now = Date.now()): PaneCheckpointResult {
  const pane = meta.panes?.find((p) => p.id === write.pane)
  if (!pane) return { taken: false, why: 'closed' }
  // Made as it showed something else (another file, another base: its checkpoint dropped since): of a pane gone too.
  if (write.shows !== undefined && showing(write.shows, replaces) !== showing(pane.params, replaces)) return { taken: false, why: 'closed' }
  const kept = meta.checkpoints?.[write.pane]
  if (kept && (kept.seqs[write.view] ?? -Infinity) >= write.seq) return { taken: false, why: 'older' }
  if (write.base !== undefined && kept && kept.version !== write.base) {
    // A plain copy: what the transaction hands over is only valid inside it.
    return { taken: false, why: 'newer', current: clone({ anchor: kept.anchor, version: kept.version, at: kept.at }) }
  }
  // The windows that wrote last kept, this one last: by when they wrote, not their counts (a new page counts from 1).
  const { [write.view]: _was, ...others } = clone(kept?.seqs ?? {})
  const seqs = [...Object.entries(others), [write.view, write.seq] as const].slice(-VIEWS_KEPT)
  const version = (kept?.version ?? 0) + 1
  meta.checkpoints = { ...clone(meta.checkpoints ?? {}), [write.pane]: { anchor: write.anchor, version, at: now, seqs: Object.fromEntries(seqs) } }
  const params = pane.params && typeof pane.params === 'object' && !Array.isArray(pane.params) ? pane.params : undefined
  if (params && replaces.some((name) => name in params)) {
    const rest = clone(Object.fromEntries(Object.entries(params).filter(([name]) => !replaces.includes(name))))
    pane.params = rest
  }
  return { taken: true, version }
}

/** Forget `pane`'s checkpoint (it closed, or shows something else now); every one's, none given. */
export function dropCheckpoint(meta: ThreadMeta, pane?: string) {
  if (!meta.checkpoints) return
  if (pane === undefined) { delete meta.checkpoints; return }
  if (!(pane in meta.checkpoints)) return
  const { [pane]: _gone, ...rest } = clone(meta.checkpoints)
  if (Object.keys(rest).length) meta.checkpoints = rest
  else delete meta.checkpoints
}
