import { Activity, useEffect, useRef, useState } from 'react'
import { DECK_HISTORY_LIMIT, deckScope, inputsOf, type EndedCard } from '@superegotools/protocol'
import { ArrowRightIcon, ArrowUpIcon, Button, CardsIcon, CaretLeftIcon, CaretRightIcon, ChatCircleIcon, CheckIcon, ClockIcon, FileTextIcon, WarningIcon } from '@superegotools/ui'
import {
  ago, Blocks, call, defineUiExtension, has, runViewAction, useAllCards, useAllProjects, useAllThreads, useMachines, useRegistry, useSelection,
  type DeckCard,
} from '@superegotools/app/ui'
import { about } from './shared.ts'
import './cards.css'

export default defineUiExtension({
  ...about,
  setup(api) {
    api.destination({ id: 'cards', label: 'Cards', icon: <CardsIcon size={15} aria-hidden />, count: Count, component: Page })
  },
})

function Count() { return useAllCards().open.length }

const from = { where: 'in Cards' }
const empty = { Open: 'No open cards.', Later: 'No cards saved for later.', History: 'No finished cards yet.' }
type Tab = keyof typeof empty
type Past = EndedCard & { machine: string; project: string }
type Item = DeckCard | Past
const identity = (item: Item) => JSON.stringify([item.machine, item.project, 'id' in item ? item.id : item.key, item.version, 'endedAt' in item && item.endedAt])
const urgency = (a: DeckCard, b: DeckCard) => Number(!!b.waits) - Number(!!a.waits) || b.at - a.at

// History is per project, with a private scope for each thread outside a project.
// Only fetch snapshots on demand; live thread updates shouldn't restart a request.
function useHistory(active: boolean) {
  const machines = useMachines()
  const projects = useAllProjects()
  const threads = useAllThreads()
  const scopes = active ? machines.filter(m => m.state === 'connected' && has(m, 'deck')).sort((a, b) => a.id.localeCompare(b.id)).flatMap(m => {
    const ids = new Set([...(projects[m.id] ?? []).map(p => p.id), ...(threads[m.id] ?? []).filter(t => !t.hidden).map(deckScope)])
    return [...ids].sort().map(project => ({ machine: m.id, label: m.label, project }))
  }) : []
  const key = JSON.stringify(scopes)
  const [result, setResult] = useState<{ items: Past[]; errors: string[] }>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    setResult(undefined)
    if (!active) return
    let live = true
    void Promise.allSettled(scopes.map(async ({ machine, project }) => {
      const cards = await call<EndedCard[]>(machine, 'deck.history', { project, limit: DECK_HISTORY_LIMIT })
      return cards.map(card => ({ ...card, machine, project }))
    })).then(results => {
      if (!live) return
      const errors = results.flatMap((r, i) => r.status === 'rejected' ? [`${scopes[i]!.label} (${scopes[i]!.project}): ${r.reason}`] : [])
      if (errors.length) console.error('Cards: couldn’t load history', errors)
      const items = results.flatMap(r => r.status === 'fulfilled' ? r.value : []).sort((a, b) => b.endedAt - a.endedAt)
      setResult({ items, errors })
    })
    return () => { live = false }
  }, [active, key, attempt])
  return { result, retry: () => retry(n => n + 1) }
}

function Page() {
  const { open, later } = useAllCards()
  const [tab, setTab] = useState<Tab>('Open')
  const { result, retry } = useHistory(tab === 'History')
  const [cursor, setCursor] = useState<{ id: string; index: number }>()
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => { root.current?.focus({ preventScroll: true }) }, [])
  const items: Item[] = tab === 'History' ? result?.items ?? [] : [...(tab === 'Open' ? open : later)].sort(urgency)
  const found = cursor ? items.findIndex(item => identity(item) === cursor.id) : -1
  const index = found >= 0 ? found : Math.min(cursor?.index ?? 0, items.length - 1)
  const item = items[index]
  const next = items.length > 1 ? items[(index + 1) % items.length] : undefined
  // Keep the current card (and any input) through live reordering. When removed, take its place.
  const id = item && identity(item)
  useEffect(() => { setCursor(id ? { id, index } : undefined) }, [id, index])
  function step(delta: number) {
    const to = (index + delta + items.length) % items.length
    setCursor({ id: identity(items[to]!), index: to })
  }
  useEffect(() => {
    if (!next) return
    function keys(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return
      const target = e.target instanceof Element && e.target !== document.body ? e.target : document.activeElement
      if (target && target !== document.body && (!root.current?.contains(target) || target.closest('input,textarea,select,[contenteditable],.cards-face,[role="slider"]'))) return
      if (document.querySelector('[aria-modal="true"], [role="menu"], dialog[open]') || window.getSelection()?.isCollapsed === false) return
      e.preventDefault()
      step(e.key === 'ArrowRight' ? 1 : -1)
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  })
  // Blocks owns its input state. Retain visited forms and edited replies, with effects
  // disconnected while hidden. A new version or a finished card loses its key.
  const [drafts, setDrafts] = useState<Set<string>>(() => new Set())
  const retained = drafts.size ? [...open, ...later].filter(card => drafts.has(identity(card))) : []
  const visitingForm = item && 'id' in item && (item.form || inputsOf(item.face).length)
  if (retained.length !== drafts.size || (visitingForm && id && !drafts.has(id))) {
    const keys = new Set(retained.map(identity))
    if (visitingForm && id) keys.add(id)
    setDrafts(keys)
  }
  function remember() {
    if (id && !drafts.has(id)) setDrafts(new Set(drafts).add(id))
  }
  const faces = [...(item ? [item] : []), ...retained.filter(card => card !== item)]
  const counts = { Open: open.length, Later: later.length, History: result?.items.length }
  return <div className="cards-page" ref={root} tabIndex={-1}>
    <div className="cards-toolbar">
      <div className="cards-tabs">{(['Open', 'Later', 'History'] as const).map(name =>
        <button key={name} aria-pressed={name === tab} onClick={() => { if (name !== tab) { setTab(name); setCursor(undefined) } }}>
          {name}<span>{counts[name]}</span>
        </button>)}</div>
      {next && <div className="cards-steps">
        <button aria-label="Previous" onClick={() => step(-1)}><CaretLeftIcon size={13} /></button>
        {index + 1} of {items.length}
        <button aria-label="Next" onClick={() => step(1)}><CaretRightIcon size={13} /></button>
      </div>}
    </div>
    {tab === 'History' && !!result?.errors.length && <div role="alert" className="cards-error superego-selectable">
      Couldn’t load history from {result.errors.join('; ')} <Button onClick={retry}>Retry</Button>
    </div>}
    {faces.map(card => <Activity key={identity(card)} mode={card === item ? 'visible' : 'hidden'}>
      <div className="cards-scroll"><Focus card={card} depth={items.length} remember={remember} /></div>
    </Activity>)}
    {!item && <div className="cards-scroll">
      <div className="cards-empty" role="status">
        <CardsIcon size={30} aria-hidden />{tab === 'History' && !result ? 'Loading history…' : tab === 'History' && result?.errors.length ? 'History unavailable.' : empty[tab]}
      </div>
    </div>}
    {next && <button className="cards-next" onClick={() => step(1)}>Next <Kind card={next} /><span>{next.title}</span><ArrowRightIcon size={16} /></button>}
  </div>
}

function Kind({ card }: { card: Item }) {
  const Icon = !card.tone ? CardsIcon : card.tone === 'problem' ? WarningIcon : card.tone === 'proof' ? CheckIcon : card.tone === 'artifact' ? FileTextIcon : ChatCircleIcon
  return <span className="cards-kind" data-tone={card.tone}><Icon size={15} aria-hidden />{card.kind}</span>
}

function Focus({ card, depth, remember }: { card: Item; depth: number; remember(): void }) {
  const { select } = useSelection()
  const registry = useRegistry()
  const machine = useMachines().find(m => m.id === card.machine)
  const thread = useAllThreads()[card.machine]?.find(t => t.id === card.thread)
  const project = useAllProjects()[card.machine]?.find(p => p.id === card.project)?.name ?? thread?.project?.name
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [text, setText] = useState('')
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => tick(n => n + 1), 60_000)
    return () => clearInterval(timer)
  }, [])
  async function run(label: string, action: () => Promise<unknown>) {
    setBusy(true)
    setError(undefined)
    try { await action() } catch (e) {
      console.error(`Cards: ${label}`, e)
      setError(`${label}: ${e instanceof Error ? e.message : String(e)}`)
    } finally { setBusy(false) }
  }
  const live = 'id' in card ? card : undefined
  const past = 'how' in card ? card : undefined
  const at = past?.endedAt ?? card.at
  const answer = past?.answer
  const form = live?.form
  const reply = live?.reply
  const keeps = has(machine, 'deck')
  const title = thread?.title?.trim()
  return <article className="cards-focus" data-depth={Math.min(depth, 3)}>
    <div className="cards-meta"><Kind card={card} /><span title={new Date(at).toLocaleString()}>· {ago(at)}</span>
      {live?.waits && <span>Waiting</span>}
    </div>
    <h2 className="superego-selectable">{card.title}</h2>
    <button className="cards-source" title={machine?.label} onClick={() => select({ machine: card.machine, thread: card.thread })}>
      {[project, title].filter(Boolean).join(' / ') || machine?.label || card.machine} ↗
    </button>
    {!!card.face.length && machine && <div className="cards-face" inert={!!past || busy}>
      <Blocks machine={machine} thread={thread} blocks={card.face}
        host={card.form ? { by: 'agent', ...(form ? { reply: async value => {
          setBusy(true)
          try { return await form.send(value, from) } finally { setBusy(false) }
        } } : {}) }
          : { by: 'extension', extension: card.extension, run: (action, params) => runViewAction(registry, card.machine, card.extension, action, params) }}
        {...(card.form?.submit ? { submitLabel: card.form.submit } : {})}
        {...(past?.form ? { answer: { values: answer?.values ?? {}, ...(answer?.button ? { button: answer.button } : {}), ...(answer?.text ? { text: answer.text } : {}) } } : {})} />
    </div>}
    {past && <div className="cards-outcome superego-selectable">{past.how === 'answered' ? ['Answered', answer?.label || answer?.text].filter(Boolean).join(': ') : past.how === 'done' ? 'Done' : 'Dismissed'}</div>}
    {reply && <form className="cards-reply" onSubmit={e => {
      e.preventDefault()
      if (text.trim() && !busy) void run('Couldn’t send reply', async () => { await reply.send(text.trim(), from); setText('') })
    }}>
      <input disabled={busy} placeholder={reply.placeholder} aria-label="Reply" value={text} onChange={e => { remember(); setText(e.target.value) }} />
      <Button type="submit" aria-label="Send" disabled={busy || !text.trim()}><ArrowUpIcon size={14} /></Button>
    </form>}
    {live && <div className="cards-actions">
      {live.options?.map((option, i) => <Button key={i} disabled={busy || !live.pick} variant={!i && !option.deliberate && live.tone !== 'permission' ? 'primary' : 'default'}
        onClick={() => void run('Couldn’t answer', () => live.pick!(i, from))}>
        {option.label}{option.description && <small>{option.description}</small>}
      </Button>)}
      {live.actions?.map(action => <Button key={action.id} variant={action.primary ? 'primary' : 'default'} disabled={busy}
        onClick={() => void run(`Couldn’t ${action.label}`, () => action.run())}>{action.label}</Button>)}
      {keeps && !live.waits && !live.actions?.some(a => a.ends) && <Button disabled={busy} onClick={() => void run('Couldn’t finish card', () => live.done())}>Done</Button>}
      {keeps && (live.later
        ? <Button disabled={busy} onClick={() => void run('Couldn’t restore card', () => call(live.machine, 'deck.forget', { project: live.project, key: live.id, version: live.version }))}>Restore</Button>
        : <Button variant="ghost" disabled={busy} onClick={() => void run('Couldn’t save card for later', () => live.putOff())}><ClockIcon size={15} />Later</Button>)}
      {keeps && !live.waits && <Button variant="ghost" disabled={busy} onClick={() => void run('Couldn’t dismiss card', () => live.dismiss())}>Dismiss</Button>}
    </div>}
    {error && <div className="cards-error superego-selectable" role="alert">{error}</div>}
  </article>
}
