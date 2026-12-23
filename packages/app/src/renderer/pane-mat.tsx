// The mat: the room beside a thread with no pane open, drawn as a cutting mat (Tremolo's empty bench: 14px cells, 70px
// divisions, fine lines at .7, plain rulers) exactly where a pane would open (panes.tsx lays it out as one). On it, one
// suggestion leads: what the thread has of its own to show, as extensions suggest it (`superego.paneSuggestion`, by
// order: its pull request, a dev server's page, its changes); the rest of its pane menu as a quiet row of names; and
// last, a way to ask the agent to show its work there. With nothing of the thread's own to suggest: the mat, the ask,
// and the pane picker's key. Past the last pane, what the panes leave of a wide window is the mat too, bare: they're
// what's being worked on, and what it'd offer is the pane menu's anyway. The ruler's corner hides it for every thread
// (Settings → Workspace brings it back). Quiet: it never competes with the thread.
import { isValidElement, useEffect, useState, type ComponentType } from 'react'
import type { ThreadInfo } from '@superegotools/protocol'
import { CaretRightIcon, SparkleIcon, Tooltip, XIcon } from '@superegotools/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import type { PaneSuggestion } from './extension-api.ts'
import { insertInComposer } from './composer-items.ts'
import { createStore } from './local-state.ts'
import { Contained } from './contained.tsx'
import { useShortcut } from './keys.ts'
import { paneKind } from './lookups.ts'
import { paneMenu, useLayout } from './placement.tsx'
import { drawnIn, useRegistry, useRegistryVersion, type Owned, type Registry, styleScope } from './registry.tsx'

/** What the ask puts in the thread's composer, unsent. */
export const ASK_TEXT = 'Show me your work in a pane.'

type Entry = Registry['paneSuggestions'][number]
type Icon = ComponentType<{ size?: number; 'aria-hidden'?: boolean }>
/** Something the mat offers: a suggestion, or a kind from the pane menu. */
type Offer = { key: string; kind: string; params?: PaneSuggestion['params']; title: string; detail?: PaneSuggestion['detail']; icon?: Icon | undefined }

/** The mat beside `thread`, `width` wide, at `order` in the row (`bare`: past its panes, offering nothing); `onHide` turns it off. */
export function PaneMat({ machine, thread, width, order, bare = false, onHide }: { machine: MachineEntry; thread: ThreadInfo; width: number; order: number; bare?: boolean; onHide(): void }) {
  return (
    <div className="pane-mat" style={{ width, order }} aria-label="Room for a pane" role="region">
      <div className="pane-mat__grid" aria-hidden />
      <div className="pane-mat__ruler pane-mat__ruler--top" aria-hidden><i /></div>
      <div className="pane-mat__ruler pane-mat__ruler--left" aria-hidden><i /></div>
      <div className="pane-mat__corner">
        <Tooltip content="Hide the mat" side="bottom">
          <button type="button" className="pane-mat__hide" aria-label="Hide the mat" onClick={onHide}><XIcon size={10} weight="bold" aria-hidden /></button>
        </Tooltip>
      </div>
      {!bare && <MatOffers machine={machine} thread={thread} />}
    </div>
  )
}

/** What the mat offers beside a thread with no pane open: its lead, the rest of the pane menu, the ask. */
function MatOffers({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const registry = useRegistry()
  // Drawn again as extensions come or go (a profile's UI loading with its own suggestions).
  useRegistryVersion(registry)
  const dispatch = registry.router.dispatch
  const where = { machine: machine.id, thread }
  const { placed } = useLayout(where)
  const keys = useShortcut('pane.pick')
  // Each suggestion as its hook says now (`SuggestionHost`), by its registration.
  const [said, setSaid] = useState<ReadonlyMap<Entry, PaneSuggestion>>(new Map())
  const hosts = drawnIn(registry.paneSuggestions, where)
  const onSuggest = (entry: Entry, suggestion: PaneSuggestion | undefined) => setSaid((all) => {
    if (all.get(entry) === suggestion) return all
    const next = new Map(all)
    if (suggestion) next.set(entry, suggestion)
    else next.delete(entry)
    return next
  })
  // In order (the registry keeps them so); only those of kinds this thread can open.
  const suggested: Offer[] = hosts.flatMap((entry, i) => {
    const s = said.get(entry)
    const kind = s && paneKind(registry, s.kind, where)
    return s && kind ? [{ key: `s${i}`, kind: s.kind, title: s.title, ...(s.params ? { params: s.params } : {}), ...(s.detail !== undefined ? { detail: s.detail } : {}), icon: s.icon ?? kind.icon }] : []
  })
  const taken = new Set(suggested.map((s) => s.kind))
  const menu: Offer[] = paneMenu(registry, placed, where).filter((m) => !taken.has(m.kind)).map((m) => ({ key: `k:${m.kind}`, kind: m.kind, title: m.title, icon: m.icon }))
  const [lead, ...others] = suggested
  const rest = [...others, ...menu]

  // What the mat was asked that failed, said on it under what it offers (and logged).
  const [failed, setFailed] = useState<string>()
  const tried = (what: string, done: Promise<unknown>) => {
    setFailed(undefined)
    done.catch((error: unknown) => {
      console.error(`The mat: ${what} failed:`, error)
      setFailed(`Couldn't ${what}: ${error instanceof Error ? error.message : String(error)}`)
    })
  }
  const open = (offer: Offer) =>
    tried(`open ${offer.title}`, dispatch('pane.open', { thread: thread.id, kind: offer.kind, ...(offer.params ? { params: offer.params } : {}) }, { machine: machine.id, source: 'mat' }))
  const ask = () => insertInComposer({ machine: machine.id, thread: thread.id }, ASK_TEXT)
  const pick = () => tried('open the pane picker', dispatch('pane.pick', {}, { source: 'mat' }))

  return (
    <>
      {hosts.map((entry) => (
        <Contained key={hostKey(entry)} name={entry.owner.extension} scope={styleScope(entry.owner)}>
          <SuggestionHost entry={entry} machine={machine} thread={thread} onSuggest={onSuggest} />
        </Contained>
      ))}
      <div className={`pane-mat__on ${lead ? '' : 'is-bare'}`}>
        {lead && (
          <button type="button" className="pane-mat__lead" onClick={() => open(lead)}>
            <span className="pane-mat__glyph">{lead.icon && <lead.icon size={16} aria-hidden />}</span>
            <span className="pane-mat__text">
              <span className="pane-mat__title">{lead.title}</span>
              {lead.detail !== undefined && <span className="pane-mat__detail">{lead.detail}</span>}
            </span>
            <CaretRightIcon className="pane-mat__go" size={13} aria-hidden />
          </button>
        )}
        {lead && rest.length > 0 && (
          <div className="pane-mat__rest">
            {rest.map((offer) => (
              <button key={offer.key} type="button" className="pane-mat__name" onClick={() => open(offer)}>
                {offer.icon && <offer.icon size={13} aria-hidden />}{offer.title}
              </button>
            ))}
          </div>
        )}
        <button type="button" className="pane-mat__ask" onClick={ask}><SparkleIcon size={14} aria-hidden />Ask the agent to show its work here</button>
        {!lead && (
          <button type="button" className="pane-mat__pick" onClick={pick}>Open a pane{keys && <kbd>{keys}</kbd>}</button>
        )}
        {failed && <p className="pane-mat__failed superego-selectable" role="alert">{failed}</p>}
      </div>
    </>
  )
}

/** A registration's key among its siblings, steady while it's registered. */
const keys = new WeakMap<object, string>()
let next = 0
const hostKey = (entry: Owned<object>) => {
  let key = keys.get(entry)
  if (!key) keys.set(entry, key = `${entry.owner.profile ?? ''}/${entry.owner.extension}/${++next}`)
  return key
}

/** Draws one suggestion's hook for the thread, telling the mat what it says as it changes. */
function SuggestionHost({ entry, machine, thread, onSuggest }: { entry: Entry; machine: MachineEntry; thread: ThreadInfo; onSuggest(entry: Entry, suggestion: PaneSuggestion | undefined): void }) {
  const suggestion = entry.use({ machine, thread })
  // Told again only once it says something else: a hook may well make a new one each time it's drawn.
  const said = signature(suggestion)
  useEffect(() => { onSuggest(entry, suggestion) }, [entry, said])
  useEffect(() => () => onSuggest(entry, undefined), [entry])
  return null
}

/** What a suggestion says, as text: the same for two that draw alike (its detail's elements by type and props). */
export function signature(suggestion: PaneSuggestion | undefined): string {
  if (!suggestion) return ''
  const { kind, params, title, detail, icon } = suggestion
  return JSON.stringify([kind, params ?? null, title, nodeText(detail), icon ? iconId(icon) : 0])
}
/** Components told apart by a number each, as they're met. */
const components = new WeakMap<object, number>()
let met = 0
const iconId = (component: object) => { let id = components.get(component); if (!id) components.set(component, id = ++met); return id }
function nodeText(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number' || typeof node === 'bigint') return String(node)
  if (Array.isArray(node)) return node.map(nodeText).join('\u0001')
  if (isValidElement(node)) {
    const { children, ...props } = (node.props ?? {}) as Record<string, unknown>
    // An element's own tag, a component (told apart by a number), or React's own (a fragment: a symbol).
    const type = typeof node.type === 'string' ? node.type : typeof node.type === 'symbol' ? String(node.type) : iconId(node.type as object)
    const plain = Object.entries(props).filter(([, v]) => v === null || ['string', 'number', 'boolean'].includes(typeof v)).sort(([a], [b]) => a.localeCompare(b))
    return `<${type} ${JSON.stringify(plain)}>${nodeText(children)}</>`
  }
  return '?'
}

/** What's said once the mat is hidden from its corner, until it goes: for the window, whichever thread shows. */
export const matNotice = createStore<{ failed?: string } | undefined>('pane.matHidden', undefined)

/**
 * Said once the mat is hidden from its corner, over the thread's foot for a few seconds: "Mat hidden · Undo" (or why
 * hiding it failed).
 */
export function MatHidden({ failed, onUndo, onDone }: { failed: string | undefined; onUndo(): void; onDone(): void }) {
  useEffect(() => {
    const timer = setTimeout(onDone, failed ? 10_000 : 6_000)
    return () => clearTimeout(timer)
  }, [failed])
  return (
    <div className="pane-mat-notice" role="status">
      {failed
        ? <span className="superego-selectable">{failed}</span>
        : <>Mat hidden<button type="button" onClick={onUndo}>Undo</button></>}
    </div>
  )
}
