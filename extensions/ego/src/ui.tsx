// ego, UI half: Ego's button (`ego.button`: at the top of the rail, and at the foot of a phone's drawer) and "Ask Ego"
// in ⌘K, which open its thread on the machine last chosen (this computer to start with; made the first time); and in
// its thread's title bar, Clear instead of archiving and, where more than one machine has an Ego, which one's this is,
// to switch to another's. Its thread is a hidden one: the window shows it while it's selected, as any. A message an
// outside agent sent it shows a chip saying so. On first-run setup, a word on what to ask it for, and where it is.
// Its page is Home: while its conversation is empty, the briefing (what needs you, pull requests, what runs next) leads
// it; once you're talking, a strip of chips does, each opening its rows. A row's button (Fix, Commit…) puts the ask in
// its composer. The composer asks Ego, or starts a thread of its own (New thread, or ⌘⏎ while Ego isn't busy).
import {
  Chip, defineAction, defineUiExtension, factsOf, has, HomeBriefing, mentionRef, RailButton, useApp, useComposer, useComposerClaim, useDispatch, useMachines, useNarrow, useRailShortcut,
  useSelection, useStartThread, type HomeAsk, type SlotProps, type Store, type ViewProps,
} from '@superego/app/ui'
import { obj, opt, str } from '@earendil-works/pi-schema'
import { agentName, type ThreadInfo } from '@superego/protocol'
import { useEffect, useMemo, useState } from 'react'
import { BroomIcon, Button, CircleIcon, IconButton, PlugsConnectedIcon, SegmentedControl, Select } from '@superego/ui'
import type { MachineEntry } from '@superego/app/ui'
import './styles.css'
import { about, ASK, CLEAR, outsideBlocks } from './shared.ts'

/** Open Ego's thread on a machine: the one given (then remembered), else the one last chosen, else this computer. */
const OPEN = 'ego.open'
const isEgo = (thread: ThreadInfo | undefined) => thread !== undefined && factsOf<true>(thread, about) === true
/** The machines whose Ego the window can open now. */
const withEgo = (machines: MachineEntry[]) => machines.filter((m) => m.state === 'connected' && has(m, 'ext:ego'))
/** Where Ego opens without a machine named: the one last chosen while it has one, else this computer, else any. */
const egoMachine = (machines: MachineEntry[], chosen: string) => {
  const ones = withEgo(machines)
  return (ones.find((m) => m.id === chosen) ?? ones.find((m) => m.id === 'local') ?? ones[0])?.id
}

export default defineUiExtension({
  ...about,
  setup(superego) {
    const chosen = superego.store<string>('machine', 'local', { persist: true })
    // Whether first-run setup shows its word on Ego: meanwhile the button in the rail breathes, to be found.
    const welcoming = superego.store<boolean>('welcoming', false)
    // A button, not a sidebar: it shows its thread alone, no sidebar, the Threads section keeping what it showed. First
    // in the rail, its tab ⌘1.
    superego.view('ego.button', {
      title: `Ask ${agentName(superego.app)}`, icon: CircleIcon, context: 'window', fits: ['rail', 'drawer'], default: 'rail', narrow: 'drawer', order: 10, action: OPEN,
      component: (props) => <EgoButton {...props} chosen={chosen.use()} beckon={welcoming.use()} />,
    })
    superego.view('ego.machine', { title: 'Machine', context: 'thread', fits: ['header'], default: 'header', component: MachineSwitch })
    superego.view('ego.clear', { title: 'Clear', icon: BroomIcon, context: 'thread', fits: ['header'], default: 'header', component: ClearButton })
    superego.slot('welcome', (props) => <Welcome {...props} welcoming={welcoming} />)
    // What a row's button asks, waiting for the composer to take it in.
    const asked = superego.store<string | null>('asked', null)
    const mode = superego.store<Mode>('mode', 'ask')
    superego.slot('thread.lead', (props: SlotProps['thread.lead']) => <EgoHome {...props} asked={asked} />)
    superego.slot('composer.above', (props: SlotProps['composer.above']) => <Modes {...props} asked={asked} mode={mode} />, { order: 10 })
    superego.composer.sentWith({
      read: (blocks) => { const at = outsideBlocks(blocks); return at.length ? { items: [true], blocks: at } : undefined },
      component: OutsideChip,
    })
    superego.action(defineAction({
      id: OPEN, title: `Ask ${agentName(superego.app)}`,
      params: obj({ machine: opt(str()) }),
      when: (c) => withEgo(c.machines).length > 0,
      run: async ({ machine }, c) => {
        const at = machine ?? egoMachine(c.machines, chosen.get())
        if (!at) return
        const thread = await c.dispatch(ASK, {}, { machine: at, source: 'ego' }) as ThreadInfo
        // Only a choice is remembered: one gone for now is opened again once it's back.
        if (machine) chosen.set(machine)
        c.select({ machine: at, thread: thread.id })
      },
    }))
  },
})

function EgoButton({ place, chosen, beckon }: ViewProps<'window'> & { chosen: string; beckon: boolean }) {
  const app = useApp()
  const dispatch = useDispatch()
  const machines = useMachines()
  const { thread } = useSelection()
  const keys = useRailShortcut()
  const at = egoMachine(machines, chosen)
  if (!at) return null
  const elsewhere = at !== 'local' && withEgo(machines).length > 1 ? machines.find((m) => m.id === at)?.label : undefined
  const label = `Ask ${agentName(app)}${elsewhere ? ` on ${elsewhere}` : ''}`
  return (
    <RailButton label={label} keys={keys} on={isEgo(thread)} className={`ego__button ${beckon && place === 'rail' ? 'ego__button--beckon' : ''}`}
      onClick={() => void dispatch(OPEN, {}, { source: place }).catch((error) => console.error(error))}>
      <CircleIcon size={18} aria-hidden />
    </RailButton>
  )
}

/** On first-run setup: what to ask Ego for, where its button is (lit up there meanwhile), and a way in, on that machine. */
function Welcome({ machine, welcoming }: SlotProps['welcome'] & { welcoming: Store<boolean> }) {
  const app = useApp()
  const dispatch = useDispatch()
  const narrow = useNarrow()
  const shown = withEgo([machine]).length > 0
  useEffect(() => {
    if (!shown) return
    welcoming.set(true)
    return () => welcoming.set(false)
  }, [shown, welcoming])
  if (!shown) return null
  const name = agentName(app)
  return (
    <section className="ego__welcome" aria-label={name}>
      <span className="ego__welcome-mark" aria-hidden><CircleIcon size={17} /></span>
      <p>
        Tell <strong>{name}</strong> what you want — a tool, a pane, a board — and it builds it for you.
        {' '}It lives {narrow ? 'at the foot of the side menu' : 'at the top of the rail'}.
      </p>
      <Button onClick={() => void dispatch(OPEN, { machine: machine.id }, { source: 'setup' }).catch((error) => console.error(error))}>Open {name}</Button>
    </section>
  )
}

/** Whose Ego this is, where there's more than one: another picked opens that machine's. */
function MachineSwitch({ machine, thread }: ViewProps<'thread'>) {
  const dispatch = useDispatch()
  const machines = withEgo(useMachines())
  if (!isEgo(thread) || machines.length < 2) return null
  return (
    <Select className="ego__machine" aria-label="Machine" value={machine.id} options={machines.map((m) => ({ value: m.id, label: m.label }))}
      onChange={(id) => { if (id && id !== machine.id) void dispatch(OPEN, { machine: id }, { source: 'header' }).catch((error) => console.error(error)) }} />
  )
}

/** Ego is kept, not archived: cleared, it starts empty again. */
function ClearButton({ machine, thread }: ViewProps<'thread'>) {
  const dispatch = useDispatch()
  if (!isEgo(thread)) return null
  return (
    <IconButton label="Clear" className="ego__clear" onClick={() => void dispatch(CLEAR, {}, { machine: machine.id, source: 'header' }).catch((error) => console.error(error))}>
      <BroomIcon size={15} aria-hidden />
    </IconButton>
  )
}

/** Under a message an outside agent sent (`superego mcp`), not the user. */
function OutsideChip() {
  return (
    <Chip title="Sent by an outside agent, over MCP" icon={<PlugsConnectedIcon size={13} aria-hidden />}>Outside agent</Chip>
  )
}

// ── Home ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** What Ego's composer does with what's typed: asks Ego, or starts a thread of its own. */
type Mode = 'ask' | 'new'

/** At the head of Ego's conversation: Home's briefing while it's empty, its strip once you're talking. */
function EgoHome({ machine, thread, empty, asked }: SlotProps['thread.lead'] & { asked: Store<string | null> }) {
  const machines = useMachines()
  const ask = useMemo<HomeAsk>(() => ({
    ask: (text) => asked.set(text),
    ref: (on, id) => mentionRef('thread', on === machine.id ? id : `${on}/${id}`),
  }), [machine.id])
  if (!isEgo(thread)) return null
  return <HomeBriefing machines={machines} compact={empty !== true} ask={ask} />
}

/**
 * Over Ego's composer: Ask Ego or New thread. New thread claims the composer, starting a thread with what's sent where
 * Home starts them; ⌘⏎ does that from Ask Ego too, while Ego isn't busy (busy, it's the composer's follow-up). Takes in
 * what a Home row asked.
 */
function Modes({ machine, thread, asked, mode }: SlotProps['composer.above'] & { asked: Store<string | null>; mode: Store<Mode> }) {
  const app = useApp()
  const machines = useMachines()
  const composer = useComposer()
  const starting = useStartThread(machines)
  const [failed, setFailed] = useState<string>()
  const chosen = mode.use()
  const waiting = asked.use()
  const ego = isEgo(thread)
  const name = agentName(app)
  const start = async (text: string) => {
    setFailed(undefined)
    try {
      await starting.start(text)
      mode.set('ask')
    } catch (error) {
      console.error('Starting a thread from Ego failed', error)
      setFailed(`Couldn't start the thread: ${(error as Error).message}`)
      throw error
    }
  }
  useComposerClaim(ego && chosen === 'new' ? {
    placeholder: starting.ready ? 'What should a new thread work on?' : 'No machine is connected to start a thread on',
    submit: start,
  } : undefined)
  // A row's ask, in the composer to send (Ask Ego).
  useEffect(() => {
    if (!ego || waiting === null) return
    mode.set('ask')
    composer.fill(waiting)
    asked.set(null)
  }, [ego, waiting])
  // ⌘⏎ from Ask Ego: a thread of its own, with what's typed.
  useEffect(() => {
    if (!ego || chosen !== 'ask') return
    const mac = navigator.platform.startsWith('Mac')
    const onKey = (event: KeyboardEvent) => {
      const box = event.target as HTMLElement
      if (event.key !== 'Enter' || !(mac ? event.metaKey : event.ctrlKey) || event.shiftKey || event.altKey || thread.status.state === 'working') return
      if (!(box instanceof HTMLTextAreaElement) || !box.closest('.dock')?.querySelector('.ego-modes')) return
      const text = box.value.trim()
      if (!text || !starting.ready) return
      event.preventDefault()
      event.stopPropagation()
      void start(text).then(() => composer.fill(''), () => {})
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [ego, chosen, thread.status.state, starting.ready, starting.where])
  if (!ego) return null
  return (
    <div className="ego-modes">
      <SegmentedControl<Mode> label="What the composer does" value={chosen} onChange={(next) => mode.set(next)}
        options={[{ value: 'ask', label: `Ask ${name}` }, { value: 'new', label: 'New thread' }]} />
      <span className="ego-modes__hint">{chosen === 'ask' ? `${navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl+'}⏎ starts a new thread instead` : starting.where ? `in ${starting.where}` : ''}</span>
      {failed && <span className="ego-modes__failed superego-selectable" role="alert">{failed}</span>}
    </div>
  )
}
