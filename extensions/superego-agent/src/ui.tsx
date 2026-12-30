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
  call, Chip, defineAction, defineUiExtension, factsOf, FolderField, has, HomeBriefing, mentionRef, ModelPicker, recentFolders, useAllProjects, useApp, useComposer, useComposerClaim,
  useDispatch, useMachines, useMethod, useSelection, useStartThread, useThreads, useValue, type HomeAsk, type SlotProps, type Store, type ViewProps,
} from '@superegotools/app/ui'
import { obj, opt, str } from '@earendil-works/pi-schema'
import { agentName, type AgentKindMenu, type ModelCatalog, type ThreadInfo } from '@superegotools/protocol'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { BroomIcon, Button, IconButton, PlugsConnectedIcon, SegmentedControl, Select, SuperegoMark } from '@superegotools/ui'
import { keyLabel, type MachineEntry } from '@superegotools/app/ui'
import './styles.css'
import { about, ASK, CLEAR, homeAvailability, MODELS, OPEN, outsideBlocks, pickVendorModel, type HomeAvailability } from './shared.ts'
import { BriefingButton } from './briefing.tsx'

const EMPTY_PARAMS = {}

const isAgent = (thread: ThreadInfo | undefined) => thread !== undefined && factsOf<true>(thread, about) === true
/** The machines whose agent the window can open now. */
const withAgent = (machines: MachineEntry[]) => machines.filter((m) => m.state === 'connected' && has(m, `ext:${about.name}`))
/** Where it opens without a machine named: the one last chosen while it has one, else this computer, else any. */
const agentMachine = (machines: MachineEntry[], chosen: string) => {
  const ones = withAgent(machines)
  return (ones.find((m) => m.id === chosen) ?? ones.find((m) => m.id === 'local') ?? ones[0])?.id
}

type HomeCheck =
  | { status: 'loading' }
  | { status: 'error'; error: Error }
  | { status: 'ready'; availability: HomeAvailability; catalog: ModelCatalog }

const LOADING_CHECK: HomeCheck = { status: 'loading' }

/**
 * Shared fail-closed availability tracker for Home (`AgentHome` and `Modes`).
 * Never serves stale cached responses across machine/model changes, failures, or retries, and drops out-of-order answers.
 */
class HomeAvailabilityTracker {
  #key: string | undefined
  #seq = 0
  #state: HomeCheck = LOADING_CHECK
  #listeners = new Set<() => void>()
  #holders = new Map<string, number>()

  snapshot(key: string | undefined): HomeCheck {
    if (!key || this.#key !== key) return LOADING_CHECK
    return this.#state
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  retain(key: string, machineId: string, chosenModel: string | undefined): () => void {
    this.#holders.set(key, (this.#holders.get(key) ?? 0) + 1)
    if (this.#key !== key) this.#fetch(key, machineId, chosenModel)
    return () => {
      const next = (this.#holders.get(key) ?? 1) - 1
      if (next > 0) {
        this.#holders.set(key, next)
        return
      }
      this.#holders.delete(key)
      if (this.#key === key) {
        this.#key = undefined
        this.#seq++
        this.#state = LOADING_CHECK
      }
    }
  }

  /** Check again, unless what's shown has moved on (which checked it itself). */
  retry(key: string, machineId: string, chosenModel: string | undefined) {
    if (this.#key === key) this.#fetch(key, machineId, chosenModel)
  }

  #fetch(key: string, machineId: string, chosenModel: string | undefined) {
    this.#key = key
    const seq = ++this.#seq
    this.#state = LOADING_CHECK
    this.#notify()
    void call<ModelCatalog>(machineId, 'agent.models', EMPTY_PARAMS).then(
      (catalog) => {
        if (this.#seq !== seq || this.#key !== key) return
        this.#state = { status: 'ready', catalog, availability: homeAvailability(catalog, chosenModel) }
        this.#notify()
      },
      (error: unknown) => {
        if (this.#seq !== seq || this.#key !== key) return
        console.error(`Checking ${machineId}'s available agents for Home failed`, error)
        this.#state = { status: 'error', error: error instanceof Error ? error : new Error(String(error)) }
        this.#notify()
      },
    )
  }

  #notify() {
    for (const listener of this.#listeners) listener()
  }
}

/** Whether Home on `machine` can run natively, or only installed external agents are available (fail-closed until known). */
function useHomeAvailability(tracker: HomeAvailabilityTracker, machine: MachineEntry, thread: ThreadInfo | undefined) {
  const enabled = isAgent(thread) && machine.state === 'connected'
  const chosenModel = thread?.chosen?.model
  // Checked again as the machine's Model or the Superego agent's own changes, here or anywhere; first once they're heard.
  const models = useValue<string>(enabled ? machine : undefined, MODELS)
  const key = enabled && thread && models !== undefined ? `${machine.id}\0${thread.id}\0${chosenModel ?? ''}\0${models ?? ''}` : undefined
  const check = useSyncExternalStore(tracker.subscribe, () => tracker.snapshot(key))
  useEffect(() => {
    if (!key) return
    return tracker.retain(key, machine.id, chosenModel)
  }, [tracker, key, machine.id, chosenModel])
  const retry = useMemo(
    () => () => { if (key) tracker.retry(key, machine.id, chosenModel) },
    [tracker, key, machine.id, chosenModel],
  )
  return { check, retry }
}

/** Choose "an" before a vowel-starting agent title ("Antigravity"), "a" otherwise ("Claude Agent"). */
const articleFor = (title: string) => /^[aeiou]/i.test(title.trim()) ? 'an' : 'a'

export default defineUiExtension({
  ...about,
  setup(superego) {
    const chosen = superego.store<string>('machine', 'local', { persist: true })
    // Whether first-run setup shows its word on the agent.
    const welcoming = superego.store<boolean>('welcoming', false)
    superego.view('superego-agent.machine', { title: 'Machine', context: 'thread', fits: ['header'], default: 'header', component: MachineSwitch })
    superego.view('superego-agent.clear', { title: 'Clear', icon: BroomIcon, context: 'thread', fits: ['header'], default: 'header', component: ClearButton })
    superego.slot('welcome', (props) => <Welcome {...props} welcoming={welcoming} />)
    // A Home row or a diagnostic request, for this machine and conversation only.
    const asked = superego.store<AskDraft>('asked', null)
    const mode = superego.store<Mode>('mode', 'ask')
    const vendorAgent = superego.store<string | null>('vendor-agent', null, { persist: true })
    const tracker = new HomeAvailabilityTracker()
    superego.slot('thread.lead', (props: SlotProps['thread.lead']) => <AgentHome {...props} asked={asked} tracker={tracker} />)
    superego.slot('composer.above', (props: SlotProps['composer.above']) => <Modes {...props} asked={asked} mode={mode} vendorAgent={vendorAgent} tracker={tracker} />, { order: 10 })
    superego.composer.sentWith({
      read: (blocks) => { const at = outsideBlocks(blocks); return at.length ? { items: [true], blocks: at } : undefined },
      component: OutsideChip,
    })
    // Offered (⌘0, ⌘K, the sidebar's row) while a machine the window reaches has the agent on.
    superego.action(defineAction({
      id: OPEN, title: `Open ${agentName(superego.app)}`, keys: 'mod+0',
      params: obj({ machine: opt(str()), draft: opt(str()) }), secret: ['draft'],
      when: (c) => withAgent(c.machines).length > 0,
      run: async ({ machine, draft }, c) => {
        const at = machine ?? agentMachine(c.machines, chosen.get())
        if (!at) throw new Error(`No machine the window reaches has ${agentName(superego.app)} on`)
        const thread = await c.dispatch(ASK, {}, { machine: at, source: about.name }) as ThreadInfo
        // Only a choice is remembered: one gone for now is opened again once it's back.
        if (machine) chosen.set(machine)
        if (draft) {
          const catalog = await call<ModelCatalog>(at, 'agent.models', EMPTY_PARAMS)
          if (homeAvailability(catalog, thread.chosen?.model).kind !== 'native') throw new Error('Ask Superego needs a native model')
          asked.set({ machine: at, thread: thread.id, text: draft })
        }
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
  const models = useMethod<ModelCatalog>(machine.id, 'agent.models', EMPTY_PARAMS, { enabled: shown })
  const vendorOnly = models.data ? homeAvailability(models.data).kind === 'vendor-only' : false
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
      {vendorOnly ? (
        <p>
          <strong>Home</strong> shows what needs your attention and starts threads on your installed agent.
          {' '}It lives at the foot of the sidebar.
        </p>
      ) : (
        <p>
          Tell <strong>{name}</strong> what you want — a tool, a pane, a board — and it builds it for you.
          {' '}It lives at the foot of the sidebar.
        </p>
      )}
      <Button onClick={() => void dispatch(OPEN, { machine: machine.id }, { source: 'setup' }).catch((error) => console.error(error))}>{vendorOnly ? 'Open Home' : `Open ${name}`}</Button>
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
type AskDraft = { machine: string; thread: string; text: string } | null
type Mode = 'ask' | 'new'

/** At the head of its conversation: Home's briefing while it's empty, its strip once you're talking. */
function AgentHome({ machine, thread, empty, asked, tracker }: SlotProps['thread.lead'] & { asked: Store<AskDraft>; tracker: HomeAvailabilityTracker }) {
  const machines = useMachines()
  const { check } = useHomeAvailability(tracker, machine, thread)
  const ask = useMemo<HomeAsk>(() => ({
    ask: (text) => { if (thread) asked.set({ machine: machine.id, thread: thread.id, text }) },
    ref: (on, id) => mentionRef('thread', on === machine.id ? id : `${on}/${id}`),
  }), [machine.id, thread?.id])
  if (!isAgent(thread)) return null
  const canAsk = check.status === 'ready' && check.availability.kind === 'native'
  return <HomeBriefing machines={machines} compact={empty !== true} ask={canAsk ? ask : undefined} />
}

/** Picks the model to ask Superego on, from Home. */
function AskOn({ catalog, onAskOn }: { catalog: ModelCatalog; onAskOn(model: string): void }) {
  const name = agentName(useApp())
  return <ModelPicker chip side="top" label={`Model for Ask ${name}`} placeholder={`Ask ${name} on…`} catalog={catalog} value={null} onChange={(model) => { if (model) onAskOn(model) }} />
}

/** Where Home isn't native: the model it was given, if any, which is gone then. The conversation's own comes before the setting's. */
function GoneModel({ thread, catalog }: { thread: ThreadInfo; catalog: ModelCatalog }) {
  const name = agentName(useApp())
  const own = thread.chosen?.model
  if (!own && !catalog.superegoAgent) return null
  return (
    <div className="superego-agent-vendor__status superego-selectable" role="status">
      {own ? `This conversation's model, ${own},` : `${name}'s model, ${catalog.superegoAgent},`} isn't available here.
    </div>
  )
}

/**
 * Over Home's composer when Home cannot run natively (subscription-only or vendor-agent default without an explicit
 * native model on Home): starts an ordinary visible thread on the user's selected installed agent and chosen folder,
 * preserving unsent drafts and never sending automatically or falling back to an unrelated provider. Where the machine has
 * native models (and a Superego that keeps one for its agent), one picked here is the Superego agent's from then on, and
 * Home its own again; one it was given that's gone is named, never replaced by another unasked.
 */
function VendorStart({
  machine, thread, availability, catalog, vendorAgent, failed, onAskOn, onRefetch,
}: {
  machine: MachineEntry
  thread: ThreadInfo
  availability: Extract<HomeAvailability, { kind: 'vendor-only' }>
  catalog: ModelCatalog
  vendorAgent: Store<string | null>
  failed: string | undefined
  onAskOn(model: string): void
  onRefetch(): void
}) {
  const dispatch = useDispatch()
  const { select } = useSelection()
  const machineThreads = useThreads(machine.id) ?? []
  const machineProjects = useAllProjects()[machine.id] ?? []
  const remembered = vendorAgent.use()
  const [starting, setStarting] = useState(false)
  const canAskOn = availability.reason === 'vendor-default' && has(machine, 'superego-agent-model')

  // Pick the remembered agent if still installed, else the machine's default vendor agent, else the first signed-in one.
  const selectedAgent: AgentKindMenu = useMemo(() => {
    const byRemembered = remembered ? availability.agents.find((a) => a.kind === remembered) : undefined
    if (byRemembered) return byRemembered
    if (availability.defaultAgent) return availability.defaultAgent
    return availability.agents.find((a) => !a.unavailable) ?? availability.agents[0]!
  }, [remembered, availability.agents, availability.defaultAgent])

  const selectedModel = pickVendorModel(selectedAgent, availability.defaultModel)
  const folders = useMemo(() => {
    const recent = recentFolders(machineThreads)
    const projectRoots = machineProjects.flatMap((p) => p.paths)
    return [...new Set([...recent, ...projectRoots])]
  }, [machineThreads, machineProjects])

  const touched = useRef(false)
  const [folder, setFolder] = useState(() => folders[0] ?? '')
  useEffect(() => {
    touched.current = false
    setFolder(folders[0] ?? '')
  }, [machine.id])
  useEffect(() => {
    if (!touched.current && !folder && folders[0]) setFolder(folders[0])
  }, [folders, folder])

  const unavailable = selectedAgent.unavailable ?? (!selectedModel ? `${selectedAgent.title} has no models available` : undefined)
  const submit = async (text: string) => {
    if (unavailable || !selectedModel) throw new Error(unavailable ?? `${selectedAgent.title} is unavailable`)
    setStarting(true)
    try {
      const cwd = folder.trim() || undefined
      const created = await dispatch('thread.start', {
        ...(cwd ? { cwd } : {}),
        model: selectedModel,
        prompt: text,
      }, { machine: machine.id, source: 'home' }) as ThreadInfo
      select({ machine: machine.id, thread: created.id })
    } catch (error) {
      console.error(`Starting a ${selectedAgent.title} thread from Home failed`, error)
      throw error
    } finally {
      setStarting(false)
    }
  }

  useComposerClaim({
    placeholder: unavailable ? unavailable : `Start ${articleFor(selectedAgent.title)} ${selectedAgent.title} thread…`,
    label: 'Start thread',
    disabled: Boolean(unavailable) || starting,
    submit,
  })

  return (
    <div className="superego-agent-vendor">
      <div className="superego-agent-vendor__controls">
        {availability.agents.length > 1 ? (
          <Select aria-label="Agent" className="superego-agent-vendor__agent" value={selectedAgent.kind}
            options={availability.agents.map((a) => ({ value: a.kind, label: a.unavailable ? `${a.title} (signed out)` : a.title }))}
            onChange={(next) => { if (next) vendorAgent.set(next) }} />
        ) : (
          <span className="superego-agent-vendor__agent-label">{selectedAgent.title}</span>
        )}
        <FolderField value={folder} onChange={(next) => { touched.current = true; setFolder(next) }} folders={folders} />
        {canAskOn && (
          <AskOn catalog={catalog} onAskOn={onAskOn} />
        )}
      </div>
      {canAskOn && <GoneModel thread={thread} catalog={catalog} />}
      {failed && <span className="superego-agent-modes__failed superego-selectable" role="alert">{failed}</span>}
      {unavailable && (
        <div className="superego-agent-vendor__status" role="status">
          <span className="superego-selectable">{unavailable.endsWith('.') ? unavailable : `${unavailable}.`}</span>
          <Button variant="ghost" onClick={() => onRefetch()}>Check again</Button>
        </div>
      )}
    </div>
  )
}

/**
 * Fail-closed composer claim over Home while available agents are loading or failed to load:
 * blocks all sends (including keyboard) while preserving the user's unsent draft.
 */
function UnavailableHome({ error, onRetry }: { error?: Error; onRetry(): void }) {
  useComposerClaim({
    placeholder: error ? "Couldn't check available agents" : 'Checking available agents…',
    label: 'Send',
    disabled: true,
    submit: async () => {},
  })
  if (error) {
    return (
      <div className="superego-agent-status superego-agent-status--error" role="alert">
        <span className="superego-selectable">Couldn't check available agents: {error.message}</span>
        <Button variant="ghost" onClick={onRetry}>Try again</Button>
      </div>
    )
  }
  return (
    <div className="superego-agent-status" role="status">
      <span>Checking available agents…</span>
    </div>
  )
}

/**
 * Over its composer: Ask Superego or New thread. New thread claims the composer, starting a thread with what's sent where
 * Home starts them; ⌘⏎ does that from Ask Superego too, while the agent isn't busy (busy, it's the composer's
 * follow-up). Takes in what a Home row asked. Fails closed while `agent.models` is loading or errored; when Home cannot
 * run natively and an external agent is installed, shows `VendorStart` instead.
 */
function Modes({ machine, thread, asked, mode, vendorAgent, tracker }: SlotProps['composer.above'] & { asked: Store<AskDraft>; mode: Store<Mode>; vendorAgent: Store<string | null>; tracker: HomeAvailabilityTracker }) {
  const agent = isAgent(thread)
  const { check, retry } = useHomeAvailability(tracker, machine, thread)
  const dispatch = useDispatch()
  const name = agentName(useApp())
  // Kept here: Home checks again (and `VendorStart` goes) while a model is being set.
  const [failed, setFailed] = useState<{ machine: string; text: string }>()
  const catalog = check.status === 'ready' ? check.catalog : undefined
  const native = check.status === 'ready' && check.availability.kind === 'native'
  useEffect(() => { if (native) setFailed(undefined) }, [native])
  if (!agent) return null
  const askOn = async (model: string) => {
    setFailed(undefined)
    const at = { machine: machine.id, source: 'home' }
    try {
      await dispatch('settings.set', { key: 'agent.superego', value: model }, at)
      // One of the conversation's own would go on coming before it.
      if (thread.chosen?.model) await dispatch('thread.setModel', { thread: thread.id, model: null }, at)
      // A change is heard (`MODELS`, the thread) and checked then; one saved already, and back since, isn't.
      else if (catalog?.superegoAgent === model) retry()
    } catch (error) {
      console.error(`Setting ${name}'s model failed`, error)
      setFailed({ machine: machine.id, text: `Couldn't set ${name}'s model: ${error instanceof Error ? error.message : String(error)}` })
    }
  }
  if (check.status === 'loading') return <UnavailableHome onRetry={retry} />
  if (check.status === 'error') return <UnavailableHome error={check.error} onRetry={retry} />
  const couldNot = failed?.machine === machine.id ? failed.text : undefined
  if (check.availability.kind === 'vendor-only') {
    return (
      <VendorStart machine={machine} thread={thread} availability={check.availability} catalog={check.catalog} vendorAgent={vendorAgent}
        failed={couldNot} onAskOn={(model) => void askOn(model)} onRefetch={retry} />
    )
  }
  const gone = check.availability.kind === 'model-gone' ? { catalog: check.catalog, failed: couldNot, onAskOn: (model: string) => void askOn(model) } : undefined
  return <NativeModes machine={machine} thread={thread} asked={asked} mode={mode} gone={gone} />
}

/** `gone`: the agent's model is gone, so there's no asking it until another's picked; threads of their own still start. */
function NativeModes({
  machine, thread, asked, mode, gone,
}: SlotProps['composer.above'] & { asked: Store<AskDraft>; mode: Store<Mode>; gone: { catalog: ModelCatalog; failed: string | undefined; onAskOn(model: string): void } | undefined }) {
  const app = useApp()
  const machines = useMachines()
  const composer = useComposer()
  const starting = useStartThread(machines)
  const [failed, setFailed] = useState<string>()
  const chosen = mode.use()
  const waiting = asked.use()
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
  useComposerClaim(chosen === 'new' ? {
    placeholder: starting.ready ? 'What should a new thread work on?' : 'No machine is connected to start a thread on',
    label: 'Start thread',
    submit: start,
  } : gone ? { placeholder: `Pick a model to ask ${name} on`, label: 'Send', disabled: true, submit: async () => {} } : undefined)
  // A row's ask, in the composer to send (Ask Superego).
  useEffect(() => {
    if (waiting?.machine !== machine.id || waiting.thread !== thread?.id) return
    mode.set('ask')
    composer.fill(composer.text ? `${composer.text}\n\n${waiting.text}` : waiting.text)
    asked.set(null)
  }, [waiting, machine.id, thread?.id])
  // ⌘⏎ from Ask Superego: a thread of its own, with what's typed.
  useEffect(() => {
    if (chosen !== 'ask') return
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
  }, [chosen, thread.status.state, starting.ready, starting.where])
  return (
    <div className="superego-agent-modes">
      <SegmentedControl<Mode> label="What the composer does" value={chosen} onChange={(next) => mode.set(next)}
        options={[{ value: 'ask', label: `Ask ${name}` }, { value: 'new', label: 'New thread' }]} />
      <span className="superego-agent-modes__hint">{chosen === 'ask' ? `${keyLabel('mod+enter')} starts a new thread instead` : starting.where ? `in ${starting.where}` : ''}</span>
      {gone
        ? <><AskOn catalog={gone.catalog} onAskOn={gone.onAskOn} /><GoneModel thread={thread} catalog={gone.catalog} /></>
        : <BriefingButton machine={machine} onFailed={setFailed} />}
      {(gone?.failed ?? failed) && <span className="superego-agent-modes__failed superego-selectable" role="alert">{gone?.failed ?? failed}</span>}
    </div>
  )
}
