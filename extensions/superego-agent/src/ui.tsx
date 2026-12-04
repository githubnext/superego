// superego-agent, UI half: "Open Superego" (`superego-agent.open`: ⌘0, ⌘K, and the Superego row at the sidebar's foot,
// which the core draws while this action is offered), which opens its thread on the machine last chosen (this computer
// to start with; made the first time); and in its thread's title bar, Clear instead of archiving and, where more than
// one machine has the agent, which one's this is, to switch to another's. Its thread is a hidden one: the window shows
// it while it's selected, as any. A message an outside agent sent it shows a chip saying so. On first-run setup, a word
// on what to ask it for, and where it is. Its page is Home: while its conversation is empty, the briefing (what needs
// you, pull requests, what runs next) leads it; once you're talking, a strip of chips does, each opening its rows. A
// row's button (Fix, Commit…) puts the ask in its composer. The composer asks Superego, or starts a thread of its own
// (New thread, or ⌘⏎ while the agent isn't busy); at its right, Give me a briefing asks it for one (briefing.tsx).
import {
  Chip, defineAction, defineUiExtension, factsOf, has, HomeBriefing, mentionRef, useApp, useComposer, useComposerClaim, useDispatch, useMachines,
  useStartThread, type HomeAsk, type SlotProps, type Store, type ViewProps,
} from '@superego/app/ui'
import { obj, opt, str } from '@earendil-works/pi-schema'
import { agentName, type ThreadInfo } from '@superego/protocol'
import { useEffect, useMemo, useState } from 'react'
import { BroomIcon, Button, IconButton, PlugsConnectedIcon, SegmentedControl, Select, SuperegoMark } from '@superego/ui'
import type { MachineEntry } from '@superego/app/ui'
import './styles.css'
import { about, ASK, CLEAR, OPEN, outsideBlocks } from './shared.ts'
import { BriefingButton } from './briefing.tsx'

const isAgent = (thread: ThreadInfo | undefined) => thread !== undefined && factsOf<true>(thread, about) === true
/** The machines whose agent the window can open now. */
const withAgent = (machines: MachineEntry[]) => machines.filter((m) => m.state === 'connected' && has(m, `ext:${about.name}`))
/** Where it opens without a machine named: the one last chosen while it has one, else this computer, else any. */
const agentMachine = (machines: MachineEntry[], chosen: string) => {
  const ones = withAgent(machines)
  return (ones.find((m) => m.id === chosen) ?? ones.find((m) => m.id === 'local') ?? ones[0])?.id
}

export default defineUiExtension({
  ...about,
  setup(superego) {
    const chosen = superego.store<string>('machine', 'local', { persist: true })
    // Whether first-run setup shows its word on the agent.
    const welcoming = superego.store<boolean>('welcoming', false)
    superego.view('superego-agent.machine', { title: 'Machine', context: 'thread', fits: ['header'], default: 'header', component: MachineSwitch })
    superego.view('superego-agent.clear', { title: 'Clear', icon: BroomIcon, context: 'thread', fits: ['header'], default: 'header', component: ClearButton })
    superego.slot('welcome', (props) => <Welcome {...props} welcoming={welcoming} />)
    // What a row's button asks, waiting for the composer to take it in.
    const asked = superego.store<string | null>('asked', null)
    const mode = superego.store<Mode>('mode', 'ask')
    superego.slot('thread.lead', (props: SlotProps['thread.lead']) => <AgentHome {...props} asked={asked} />)
    superego.slot('composer.above', (props: SlotProps['composer.above']) => <Modes {...props} asked={asked} mode={mode} />, { order: 10 })
    superego.composer.sentWith({
      read: (blocks) => { const at = outsideBlocks(blocks); return at.length ? { items: [true], blocks: at } : undefined },
      component: OutsideChip,
    })
    // Offered (⌘0, ⌘K, the sidebar's row) while a machine the window reaches has the agent on.
    superego.action(defineAction({
      id: OPEN, title: `Open ${agentName(superego.app)}`, keys: 'mod+0',
      params: obj({ machine: opt(str()) }),
      when: (c) => withAgent(c.machines).length > 0,
      run: async ({ machine }, c) => {
        const at = machine ?? agentMachine(c.machines, chosen.get())
        if (!at) throw new Error(`No machine the window reaches has ${agentName(superego.app)} on`)
        const thread = await c.dispatch(ASK, {}, { machine: at, source: about.name }) as ThreadInfo
        // Only a choice is remembered: one gone for now is opened again once it's back.
        if (machine) chosen.set(machine)
        c.select({ machine: at, thread: thread.id })
      },
    }))
  },
})

/** On first-run setup: what to ask the agent for, where it is (the sidebar's foot), and a way in, on that machine. */
function Welcome({ machine, welcoming }: SlotProps['welcome'] & { welcoming: Store<boolean> }) {
  const app = useApp()
  const dispatch = useDispatch()
  const shown = withAgent([machine]).length > 0
  useEffect(() => {
    if (!shown) return
    welcoming.set(true)
    return () => welcoming.set(false)
  }, [shown, welcoming])
  if (!shown) return null
  const name = agentName(app)
  return (
    <section className="superego-agent__welcome" aria-label={name}>
      <span className="superego-agent__welcome-mark" aria-hidden><SuperegoMark size={17} /></span>
      <p>
        Tell <strong>{name}</strong> what you want — a tool, a pane, a board — and it builds it for you.
        {' '}It lives at the foot of the sidebar.
      </p>
      <Button onClick={() => void dispatch(OPEN, { machine: machine.id }, { source: 'setup' }).catch((error) => console.error(error))}>Open {name}</Button>
    </section>
  )
}

/** Whose agent this is, where there's more than one: another picked opens that machine's. */
function MachineSwitch({ machine, thread }: ViewProps<'thread'>) {
  const dispatch = useDispatch()
  const machines = withAgent(useMachines())
  if (!isAgent(thread) || machines.length < 2) return null
  return (
    <Select className="superego-agent__machine" aria-label="Machine" value={machine.id} options={machines.map((m) => ({ value: m.id, label: m.label }))}
      onChange={(id) => { if (id && id !== machine.id) void dispatch(OPEN, { machine: id }, { source: 'header' }).catch((error) => console.error(error)) }} />
  )
}

/** Its thread is kept, not archived: cleared, it starts empty again. */
function ClearButton({ machine, thread }: ViewProps<'thread'>) {
  const dispatch = useDispatch()
  if (!isAgent(thread)) return null
  return (
    <IconButton label="Clear" className="superego-agent__clear" onClick={() => void dispatch(CLEAR, {}, { machine: machine.id, source: 'header' }).catch((error) => console.error(error))}>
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
/** What its composer does with what's typed: asks the agent, or starts a thread of its own. */
type Mode = 'ask' | 'new'

/** At the head of its conversation: Home's briefing while it's empty, its strip once you're talking. */
function AgentHome({ machine, thread, empty, asked }: SlotProps['thread.lead'] & { asked: Store<string | null> }) {
  const machines = useMachines()
  const ask = useMemo<HomeAsk>(() => ({
    ask: (text) => asked.set(text),
    ref: (on, id) => mentionRef('thread', on === machine.id ? id : `${on}/${id}`),
  }), [machine.id])
  if (!isAgent(thread)) return null
  return <HomeBriefing machines={machines} compact={empty !== true} ask={ask} />
}

/**
 * Over its composer: Ask Superego or New thread. New thread claims the composer, starting a thread with what's sent where
 * Home starts them; ⌘⏎ does that from Ask Superego too, while the agent isn't busy (busy, it's the composer's
 * follow-up). Takes in what a Home row asked.
 */
function Modes({ machine, thread, asked, mode }: SlotProps['composer.above'] & { asked: Store<string | null>; mode: Store<Mode> }) {
  const app = useApp()
  const machines = useMachines()
  const composer = useComposer()
  const starting = useStartThread(machines)
  const [failed, setFailed] = useState<string>()
  const chosen = mode.use()
  const waiting = asked.use()
  const agent = isAgent(thread)
  const name = agentName(app)
  const start = async (text: string) => {
    setFailed(undefined)
    try {
      await starting.start(text)
      mode.set('ask')
    } catch (error) {
      console.error(`Starting a thread from ${name} failed`, error)
      setFailed(`Couldn't start the thread: ${(error as Error).message}`)
      throw error
    }
  }
  useComposerClaim(agent && chosen === 'new' ? {
    placeholder: starting.ready ? 'What should a new thread work on?' : 'No machine is connected to start a thread on',
    submit: start,
  } : undefined)
  // A row's ask, in the composer to send (Ask Superego).
  useEffect(() => {
    if (!agent || waiting === null) return
    mode.set('ask')
    composer.fill(waiting)
    asked.set(null)
  }, [agent, waiting])
  // ⌘⏎ from Ask Superego: a thread of its own, with what's typed.
  useEffect(() => {
    if (!agent || chosen !== 'ask') return
    const mac = navigator.platform.startsWith('Mac')
    const onKey = (event: KeyboardEvent) => {
      const box = event.target as HTMLElement
      if (event.key !== 'Enter' || !(mac ? event.metaKey : event.ctrlKey) || event.shiftKey || event.altKey || thread.status.state === 'working') return
      if (!(box instanceof HTMLTextAreaElement) || !box.closest('.dock')?.querySelector('.superego-agent-modes')) return
      const text = box.value.trim()
      if (!text || !starting.ready) return
      event.preventDefault()
      event.stopPropagation()
      void start(text).then(() => composer.fill(''), () => {})
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [agent, chosen, thread.status.state, starting.ready, starting.where])
  if (!agent) return null
  return (
    <div className="superego-agent-modes">
      <SegmentedControl<Mode> label="What the composer does" value={chosen} onChange={(next) => mode.set(next)}
        options={[{ value: 'ask', label: `Ask ${name}` }, { value: 'new', label: 'New thread' }]} />
      <span className="superego-agent-modes__hint">{chosen === 'ask' ? `${navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl+'}⏎ starts a new thread instead` : starting.where ? `in ${starting.where}` : ''}</span>
      <BriefingButton machine={machine} onFailed={setFailed} />
      {failed && <span className="superego-agent-modes__failed superego-selectable" role="alert">{failed}</span>}
    </div>
  )
}
