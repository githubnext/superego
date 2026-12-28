// How a thread is to start: its profile, model and thinking, as New thread (NewThread.tsx) and a draft (thread-draft.tsx)
// pick them. `useStartHow` asks the machine for its models, the folder's profiles, and the daemon's own `thread.resolve`
// prediction for the current picks (falling back only on older daemons without `thread.resolve`). A picked profile keeps
// to the kinds of agent it runs on (`ProfileInfo.agents`): their models alone are offered, and one picked stays picked
// where the next profile runs on it too. Unavailable combinations surface clearly without misleading fallback.
import { useEffect, useRef, useState } from 'react'
import {
  NATIVE_AGENT,
  nearestThinking,
  shipsWithApp,
  PROJECTS,
  type AgentKindMenu,
  type Json,
  type ModelCatalog,
  type ProfileDefault,
  type ProfileInfo,
  type ProviderAuthInfo,
  type ThreadResolution,
  type ThreadResolveParams,
} from '@superegotools/protocol'
import { CaretDownIcon, Menu } from '@superegotools/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import { has, machine as client, useSettings, useValue } from './client.ts'
import { isLive } from './machine-state.ts'
import { ModelPicker, withFavourites } from './model-picker.tsx'
import type { Picked } from './places.ts'
import { NO_PROFILE, profileOf, profileParams, ProfileMenu } from './profile-pick.tsx'
import { useApp, useRegistry } from './registry.tsx'

/** The picks: a profile by name, none (`NO_PROFILE`) or null for the folder's default; a model and thinking, or null for the machine's. */
export type StartHow = { profile: string | null; model: string | null; thinking: string | null }

/** A place that says nothing of its models: only the default, until it's up. */
const NO_CATALOG: ModelCatalog = { models: [], default: { thinking: null } }

export const NO_PICKS: StartHow = { profile: null, model: null, thinking: null }

/** What a profile's threads may run on, as its machine says. An older daemon names one kind alone, and its Lead runs on these. */
function agentsOf(p: ProfileInfo | undefined): readonly string[] | undefined {
  if (p?.agents) return p.agents
  if (p?.agent) return [p.agent]
  return p && shipsWithApp(p) && p.name === 'lead' ? [NATIVE_AGENT, 'claude-agent', 'antigravity-agent'] : undefined
}

/** Why a thread couldn't start on the machine asked, its profile fine: not signed in there, or not allowed yet. */
const NOT_HERE = new Set(['model_unavailable', 'no_model', 'profile_not_allowed'])

type Failure = { kind?: string; message: string; hint?: string }

type ClaudeStatus = { installed?: boolean; loggedIn?: boolean; how?: string; source?: string; plan?: string }

/** Format a Claude plan identifier as a readable label ("max" -> "Claude Max plan"). */
function formatPlan(plan: string): string {
  const lower = plan.toLowerCase()
  if (lower.startsWith('claude')) return plan
  return `Claude ${plan[0]!.toUpperCase()}${plan.slice(1)} plan`
}

/** Find a model entry in `catalog` across native providers and external agent kinds. */
export function findCatalogModel(catalog: ModelCatalog | undefined, value: string | undefined): {
  entry: { value: string; label: string; group?: string; thinking: string[] }
  agent: AgentKindMenu | undefined
} | undefined {
  if (!value || !catalog) return undefined
  const native = catalog.models.find((m) => m.value === value)
  if (native) return { entry: native, agent: undefined }
  for (const agent of catalog.agents ?? []) {
    const found = agent.models.find((m) => m.value === value)
    if (found) return { entry: found, agent }
  }
  return undefined
}

/**
 * Derive a short, factual billing or sign-in source for a resolved runtime and model when known.
 * Returns undefined when no source can be stated factually.
 */
export function billingSourceOf({
  resolution,
  catalog,
  providers,
  claudeStatus,
}: {
  resolution: ThreadResolution | undefined
  catalog: ModelCatalog | undefined
  providers: readonly ProviderAuthInfo[]
  claudeStatus?: ClaudeStatus | null | undefined
}): string | undefined {
  if (!resolution?.available) return undefined
  if (resolution.agent === 'claude-agent') {
    if (claudeStatus?.installed && claudeStatus.loggedIn) {
      if (claudeStatus.source) {
        return claudeStatus.how && claudeStatus.how !== 'api_key'
          ? `${claudeStatus.source} (${claudeStatus.how})`
          : `API key (${claudeStatus.source})`
      }
      if (claudeStatus.plan) {
        const plan = formatPlan(claudeStatus.plan)
        return claudeStatus.how ? `${claudeStatus.how} (${plan})` : plan
      }
      if (claudeStatus.how === 'api_key') return 'API key'
      if (claudeStatus.how) return claudeStatus.how
    }
    return 'Claude Code sign-in'
  }
  if (resolution.agent === 'antigravity-agent') return 'Antigravity CLI sign-in'
  if (resolution.agent) {
    return catalog?.agents?.find((a) => a.kind === resolution.agent)?.description
  }
  if (!resolution.model) return undefined
  const providerId = resolution.model.split('/')[0]
  const info = providers.find((p) => p.id === providerId)
  if (info?.custom) return info.custom.baseUrl.replace(/^https?:\/\//, '').replace(/\/v1$/, '')
  if (info?.auth) {
    if (info.auth.type === 'oauth') return `${info.name} account`
    if (info.auth.source === 'no key') return info.name
    if (info.auth.source && info.env?.includes(info.auth.source)) return `${info.name} API key (${info.auth.source})`
    return `${info.name} API key`
  }
  return findCatalogModel(catalog, resolution.model)?.entry.group
}

/**
 * What `how` means on `machine`, in `cwd`, and picking each: `setHow` keeps the picks. Uses the daemon's `thread.resolve`
 * as the single source of truth for effective runner, profile, model, thinking, and availability, falling back only when
 * connected to an older daemon without `thread.resolve`. `place`: started there, from this machine's `cwd`; the models are
 * the ones there'll be, as it says, and there's nothing to resolve them against until it's up, but what the profile runs
 * on is this machine's to say. A machine at rest says its models from its copy, and the rest once it's up.
 */
export function useStartHow({ machine, cwd, how, setHow, source, conversation = false, place, onError, onModels, onProfiles }: {
  machine: MachineEntry | undefined; cwd: string; how: StartHow; setHow(update: (was: StartHow) => StartHow): void; source: string
  conversation?: boolean
  place?: Picked | undefined
  onError(message: string): void
  onModels?(catalog: ModelCatalog, machine: string): void
  onProfiles?(found: ProfileInfo[], said: ProfileDefault | null, agentProfiles: string[]): void
}) {
  const dispatch = useRegistry().router.dispatch
  const [fetched, setCatalog] = useState<ModelCatalog | Failure>()
  const up = isLive(machine)
  // A place's: what it says there'll be, none known of it only the default's to pick.
  const catalog = !place ? fetched : place.description ? place.description.models?.catalog ?? NO_CATALOG : place.error && NO_CATALOG
  const [profiles, setProfiles] = useState<ProfileInfo[] | Failure>()
  /** What it starts with unless another's picked (profile.default): null where the machine can't say. */
  const [fallback, setFallback] = useState<ProfileDefault | null>()
  /** Latest daemon `thread.resolve` answer, keyed by the exact inputs it resolved for. */
  const [resolved, setResolved] = useState<{ key: string; value: ThreadResolution }>()
  /** True when the connected daemon returned `not_found` for `thread.resolve` (older daemon). */
  const [resolveUnsupported, setResolveUnsupported] = useState(false)
  const [resolveError, setResolveError] = useState<Failure>()
  const [nonce, setNonce] = useState(0)
  const lastMachine = useRef<string | undefined>(undefined)
  const start = `${machine?.id ?? ''} ${place?.id ?? ''}`
  const heard = useRef({ onModels, onProfiles })
  heard.current = { onModels, onProfiles }

  // Reset per-machine state immediately when switching machines.
  useEffect(() => {
    if (lastMachine.current === start) return
    lastMachine.current = start
    setCatalog(undefined)
    setProfiles(undefined)
    setFallback(undefined)
    setResolved(undefined)
    setResolveUnsupported(false)
    setResolveError(undefined)
  }, [start])

  // Each machine has its own models and default.
  useEffect(() => {
    if (!machine || place) return
    let live = true
    client(machine.id).call('agent.models', {}).then((c) => {
      if (!live) return
      setCatalog(c)
      heard.current.onModels?.(c, machine.id)
    }, (e: Error) => {
      console.error(`Listing ${machine.id}'s models failed`, e)
      if (live) setCatalog({ message: e.message })
    })
    return () => { live = false }
  }, [start, up, nonce])

  const models = catalog && 'models' in catalog ? catalog : undefined
  /** The profiles other kinds' models start with (Claude Agent's `claude`), for the effect below. */
  const agentProfiles = useRef<string[]>([])
  agentProfiles.current = models?.agents?.map((a) => a.profile) ?? []

  // The profiles a thread in this folder could start with, and the one it starts with unless another's picked: at once,
  // then as the folder changes (a moment after the last key), and as a project's default is picked anywhere.
  const profilesAsked = useRef(false)
  const projects = useValue<Json>(machine, PROJECTS)
  const projectsKey = JSON.stringify(projects ?? null)
  useEffect(() => {
    if (!machine || !up) return
    let live = true
    const wait = profilesAsked.current ? 250 : 0
    profilesAsked.current = true
    const at = cwd.trim() ? { cwd: cwd.trim() } : {}
    const timer = setTimeout(() => {
      const says = has(machine, 'default-profile')
        ? dispatch('profile.default', at, { machine: machine.id, source }).then((d) => d as ProfileDefault, (e: Error) => {
          console.error(`Asking for the default profile in ${cwd || 'the home folder'} failed`, e)
          return null
        })
        : Promise.resolve(null)
      Promise.all([dispatch('profile.list', at, { machine: machine.id, source }), says])
        .then(([list, said]) => {
          if (!live) return
          const found = list as ProfileInfo[]
          setProfiles(found)
          setFallback(said)
          heard.current.onProfiles?.(found, said, agentProfiles.current)
        }, (e: Error) => {
          console.error(`Listing the profiles for ${cwd || 'the home folder'} failed`, e)
          if (live) setProfiles({ message: e.message })
        })
    }, wait)
    return () => { live = false; clearTimeout(timer) }
  }, [start, up, cwd, projectsKey])

  const { profile, model, thinking } = how
  const trimmedCwd = cwd.trim()
  const at = trimmedCwd ? { cwd: trimmedCwd } : {}
  /** The profile a thread at a place would run, for this machine to say what it runs on: not with the place's models, which may not be here. */
  const placeProfile = place && profileOf(profile, fallback)
  const resolveParams: ThreadResolveParams = place ? { ...at, ...profileParams(placeProfile ?? null) } : {
    ...at,
    ...profileParams(profile),
    ...(model ? { model } : {}),
    ...(thinking ? { thinking } : {}),
    ...(conversation ? { conversation: true } : {}),
  }
  const resolveKey = JSON.stringify([machine?.id ?? null, resolveParams])
  /** Nothing to ask how it'd start: worked out here from its models and profiles, as with an older daemon. */
  const unresolved = resolveUnsupported || Boolean(place) || (machine !== undefined && !up)
  const asks = up && !resolveUnsupported && (!place || Boolean(placeProfile))
  const resolveSeq = useRef(0)
  const lastResolveCwd = useRef(trimmedCwd)

  // Ask the daemon's `thread.resolve` to predict the effective profile, runner, model, thinking, and availability.
  // Debounce only when the folder path itself is being edited; pick changes resolve immediately.
  useEffect(() => {
    if (!machine || !asks) return setResolveError(undefined)
    let live = true
    const cwdChanged = lastResolveCwd.current !== trimmedCwd
    lastResolveCwd.current = trimmedCwd
    const wait = cwdChanged ? 250 : 0
    const seq = ++resolveSeq.current
    const timer = setTimeout(() => {
      dispatch('thread.resolve', resolveParams, { machine: machine.id, source }).then(
        (answer) => {
          if (!live || seq !== resolveSeq.current) return
          const value = answer as ThreadResolution
          // Whether it could start here says nothing of a place, but a profile that didn't load does.
          const failed = place && !value.agents && value.unavailable && !NOT_HERE.has(value.unavailable.kind) ? value.unavailable : undefined
          if (failed) console.error(`Asking what the ${placeProfile} profile runs on failed`, failed)
          setResolveError(failed)
          setResolved({ key: resolveKey, value })
        },
        (error: Error & { kind?: string }) => {
          if (!live || seq !== resolveSeq.current) return
          if (error.kind === 'not_found') {
            setResolveUnsupported(true)
            setResolved(undefined)
            setResolveError(undefined)
            return
          }
          console.error(`Resolving thread runtime on ${machine.id} failed`, error)
          setResolved(undefined)
          setResolveError({ ...(error.kind ? { kind: error.kind } : {}), message: error.message })
        },
      )
    }, wait)
    return () => { live = false; clearTimeout(timer) }
  }, [start, resolveKey, asks, nonce, catalog, projectsKey])

  // Only expose a resolution that matches the current inputs so stale results never leak across rapid changes.
  const answer = asks && resolved?.key === resolveKey ? resolved.value : undefined
  const resolution = place ? undefined : answer
  const resolving = Boolean(machine && !unresolved && !resolution && !resolveError)
  const unavailable = resolution && !resolution.available ? resolution.unavailable : undefined
  /** True when the daemon resolved the current picks as unable to start (excluding project profile consent). */
  const blocked = Boolean(unavailable && unavailable.kind !== 'profile_not_allowed')

  const settings = useSettings(machine?.id ?? '', up && !place)
  const providers = (settings?.sections.find((s) => s.id === 'providers')?.data ?? []) as ProviderAuthInfo[]
  const claudeStatus = useValue<ClaudeStatus | null>(
    machine && resolution?.agent === 'claude-agent' ? machine : undefined,
    'claude-agent.claude',
  )

  const modelsFailed = catalog && !('models' in catalog) ? catalog : undefined
  const profilesFailed = profiles && !Array.isArray(profiles) ? profiles : undefined
  const agentOf = (value: string | null) => value ? models?.agents?.find((a) => a.models.some((m) => m.value === value)) : undefined
  const kindOf = (value: string | null) => agentOf(value)?.kind ?? NATIVE_AGENT
  const found = Array.isArray(profiles) ? profiles : undefined

  // Older-daemon fallback (also a place's, and a machine's at rest: `unresolved`).
  const legacyDefaultKind = unresolved ? agentOf(models?.default.model ?? null) : undefined
  const legacyRuns = unresolved ? profileOf(profile, fallback) : undefined
  const legacyAgentModel = unresolved ? (agentOf(model) ?? (model === null && !legacyRuns ? legacyDefaultKind : undefined)) : undefined

  // Include a pending vendor kind profile (not yet created on disk) so ProfileSelect/ProfileMenu can display it.
  const pendingProfile = resolution?.profile && !found?.some((p) => p.name === resolution.profile!.name)
    ? { name: resolution.profile.name, scope: resolution.profile.scope, dir: '', allowed: true, ...(resolution.agent ? { agent: resolution.agent } : {}) }
    : unresolved && legacyAgentModel && !found?.some((p) => p.name === legacyAgentModel.profile)
      ? { name: legacyAgentModel.profile, scope: 'user' as const, dir: '', allowed: true, agent: legacyAgentModel.kind }
      : undefined
  const profileList = found && pendingProfile ? [...found, pendingProfile] : found

  /** The profile shown as picked: the vendor kind's profile when `thread.resolve` (or legacy fallback) assigned it. */
  const shownProfile = resolution
    ? ((profile === null || profile === NO_PROFILE) && resolution.profileFrom === 'kind' && resolution.profile ? resolution.profile.name : profile)
    : unresolved
      ? (!legacyRuns && legacyAgentModel ? legacyAgentModel.profile : profile)
      : profile

  const pickedName = resolution?.profile?.name ?? profileOf(shownProfile, fallback)
  const picked = profileList?.find((p) => p.name === pickedName)
  /** Whether the resolved profile is an implicit vendor-kind profile rather than an explicit or folder pin. */
  const implicitKindProfile = resolution
    ? resolution.profileFrom === 'kind'
    : Boolean(unresolved && !legacyRuns && legacyAgentModel)
  /** What an explicitly or folder-pinned profile runs on, where it's known. */
  const pickedAgents = implicitKindProfile ? undefined : answer?.agents ?? agentsOf(picked)
  /** Whether the resolved profile runs on several kinds of agent rather than one. */
  const isFlexible = resolution
    ? Boolean(resolution.flexibleRole)
    : Boolean(pickedAgents && pickedAgents.length > 1)
  /** The external agent kind the profile is locked to. */
  const pickedKind = pickedAgents?.length === 1 && pickedAgents[0] !== NATIVE_AGENT ? pickedAgents[0] : undefined
  /** With only the folder's default for a profile, another kind's model starts on that kind's own instead: all are offered. */
  const byDefault = profile === null && (resolution ? resolution.profileFrom !== 'conversation' : !conversation)
  const modelsFrom = !pickedAgents || (byDefault && !pickedKind) ? 'all' as const : { only: pickedAgents }

  // A profile picked before what it runs on was known kept the picked model: once it's known, only if it fits.
  const unsettled = useRef(false)
  useEffect(() => {
    if (!models || !pickedAgents || !unsettled.current) return
    unsettled.current = false
    if (!pickedAgents.includes(kindOf(model))) setHow((was) => ({ ...was, model: null, thinking: null }))
  })

  // Effective model, thinking levels, and default labels from `thread.resolve` (or legacy fallback on older daemons).
  const machineDefaultFound = findCatalogModel(models, models?.default.model)
  const defaultFits = !pickedAgents || pickedAgents.includes(machineDefaultFound?.agent?.kind ?? NATIVE_AGENT)
  const effectiveModelValue = resolution
    ? (resolution.available ? resolution.model : undefined)
    : unresolved
      ? (model ?? (defaultFits ? models?.default.model : undefined))
      : (model ?? undefined)
  const effectiveFound = findCatalogModel(models, effectiveModelValue)
  const effectiveModelLabel = effectiveFound?.entry.label ?? effectiveModelValue

  const levels = resolution
    ? (resolution.available ? (effectiveFound?.entry.thinking ?? []) : [])
    : unresolved
      ? (legacyAgentModel
          ? (legacyAgentModel.models.find((m) => m.value === (model ?? models?.default.model))?.thinking ?? [])
          : pickedKind
            ? []
            : (models?.models.find((m) => m.value === (model ?? models?.default.model))?.thinking ?? []))
      : (effectiveFound?.entry.thinking ?? [])

  const defaultName = resolution
    ? (model === null
        ? (resolution.available ? effectiveModelLabel : undefined)
        : (defaultFits ? machineDefaultFound?.entry.label : undefined))
    : unresolved
      ? (machineDefaultFound && (pickedKind ? machineDefaultFound.agent?.kind === pickedKind : !legacyDefaultKind || (model === null && !legacyRuns))
          ? machineDefaultFound.entry.label
          : undefined)
      : undefined
  const defaultLabel = defaultName ? `Default · ${defaultName}` : 'Default'

  const defaultThinking = resolution && thinking === null
    ? resolution.thinking
    : (models?.default.thinking && levels.length ? nearestThinking(models.default.thinking, levels) : undefined)
  const thinkingLabel = !models
    ? (catalog ? 'Unavailable' : 'Loading…')
    : !levels.length
      ? 'Not offered'
      : defaultThinking
        ? `Default · ${defaultThinking}`
        : 'Default'

  const billingSource = place ? effectiveFound?.agent?.description ?? effectiveFound?.entry.group : billingSourceOf({ resolution, catalog: models, providers, claudeStatus })
  /** What will run it at a place, which nothing resolves: the kind its model is of, else the profile's, else this app's own. */
  const app = useApp()
  const placeRunner = place && models ? (effectiveFound?.agent ?? models.agents?.find((a) => a.kind === pickedKind))?.title ?? `${app.name}'s own agent` : undefined

  return {
    how,
    models,
    modelsFailed,
    modelsAsked: Boolean(catalog),
    profiles: profileList,
    profilesFailed,
    profilesAsked: Boolean(profiles),
    fallback,
    resolution,
    resolving,
    resolveError,
    unavailable,
    blocked,
    flexibleRole: isFlexible,
    effectiveModelLabel,
    billingSource,
    placeRunner,
    /** A line under a provider's name in the menu, by its group, as a place says. */
    abouts: place?.description?.models?.about,
    /** At a place that can't say its models before it's up. */
    unknown: Boolean(place && (place.description ? !place.description.models : place.error)),
    shownProfile,
    picked,
    modelsFrom,
    levels,
    defaultLabel,
    defaultName,
    defaultThinking,
    thinkingLabel,
    /** Re-fetch models and re-run `thread.resolve` (for example after a stale-catalog rejection). */
    refresh() {
      setNonce((n) => n + 1)
    },
    /** Pick a model: preserve flexible and explicit profiles; only legacy daemons without `thread.resolve` need an explicit kind profile. */
    pickModel(value: string | null) {
      const kind = agentOf(value)
      unsettled.current = false
      setHow((was) => {
        const keepProfile = !resolveUnsupported || !kind || isFlexible || pickedKind === kind.kind || (was.profile !== null && was.profile !== NO_PROFILE)
        return { ...was, model: value, thinking: null, ...(!keepProfile ? { profile: kind.profile } : {}) }
      })
    },
    /** Pick a profile: the picked model stays only where the profile runs on its kind of agent, if need be once that's known. */
    pickProfile(name: string | null) {
      const named = profileOf(name, fallback)
      const agents = !models ? undefined : named ? agentsOf(profileList?.find((p) => p.name === named)) : [NATIVE_AGENT]
      unsettled.current = !agents
      setHow((was) => {
        const compatible = !was.model || !agents || agents.includes(kindOf(was.model))
        return { ...was, profile: name, ...(!compatible ? { model: null, thinking: null } : {}) }
      })
    },
    pickThinking: (value: string | null) => setHow((was) => ({ ...was, thinking: value })),
    /** Star or unstar models: `next`, the favourites, shown at once and kept on the machine. */
    star(next: string[]) {
      if (!machine || !models) return
      setCatalog(withFavourites(models, next))
      void dispatch('settings.set', { key: 'agent.favourites', value: next }, { machine: machine.id, source })
        .then(() => client(machine.id).call('agent.models', {}))
        .then(setCatalog, (e: Error) => { console.error('Starring a model failed', e); setCatalog(models); onError(`Couldn't star it: ${e.message}`) })
    },
    /** `thread.start`'s params for the picks: the thinking only where the model offers it. */
    params: { ...profileParams(profile), ...model ? { model } : {}, ...thinking && levels.length ? { thinking } : {} } as Record<string, Json>,
  }
}

export type StartHowState = ReturnType<typeof useStartHow>

/**
 * Quiet summary of what the daemon resolved for the current picks: actual runner (and preserved role when applicable),
 * effective model, and known billing or sign-in source. `stacked`, beside a model picker that names the model already:
 * the runner over the source, a line each, without the model.
 */
export function StartSummary({ start, className = '', stacked = false }: { start: StartHowState; className?: string; stacked?: boolean }) {
  const { resolution, effectiveModelLabel, billingSource } = start
  if (start.placeRunner) return <Summary parts={(stacked ? [start.placeRunner, billingSource] : [start.placeRunner, effectiveModelLabel, billingSource])} runner="superego" className={className} stacked={stacked} />
  if (!resolution?.available) return null
  const roleName = resolution.profile?.name === 'lead' && resolution.flexibleRole ? 'Lead' : resolution.profile?.name
  const showRole = Boolean(
    roleName && (
      resolution.flexibleRole
      || (resolution.agent && resolution.profileFrom === 'explicit' && roleName !== resolution.agent && !resolution.agent.startsWith(roleName))
    ),
  )
  const runner = showRole ? `${roleName} on ${resolution.agentTitle}` : resolution.agentTitle
  const source = billingSource && billingSource !== runner ? billingSource : undefined
  return <Summary parts={stacked ? [runner, source] : [runner, effectiveModelLabel, source]} runner={resolution.agent ?? 'superego'} className={className} stacked={stacked} />
}

function Summary({ parts: all, runner, className, stacked }: { parts: (string | undefined)[]; runner: string; className: string; stacked: boolean }) {
  const parts = all.filter(Boolean)
  if (!parts.length) return null
  return (
    <p className={`start-summary ${stacked ? 'start-summary--stacked' : ''} ${className}`.trim()} data-runner={runner}>
      {stacked ? parts.map((part) => <span key={part} className="start-summary__line">{part}</span>) : parts.join(' · ')}
    </p>
  )
}

/** The model picked, by its name in the catalogue it was picked from (`Made.model`). */
export function pickedModel({ models, how: { model } }: StartHowState): { model?: { value: string; label: string } } {
  const label = model && findCatalogModel(models, model)?.entry.label
  return model && label ? { model: { value: model, label } } : {}
}

/** What the model menu of a start has besides its models: stars where a machine keeps them; at a place, what it says of its models. */
export const modelsOf = (start: StartHowState, place: boolean) => place
  ? { ...(start.abouts ? { abouts: start.abouts } : {}), ...(start.unknown ? { note: 'Known once it’s up' } : {}) }
  : { onStar: start.star }

/**
 * The picks as the composer's quiet controls, beside Attach: the profile (what it runs as; none with `profile` false),
 * the model, and the thinking where the model offers it.
 */
export function StartChips({ machine, start, disabled, profile = true, place = false }: { machine: MachineEntry; start: StartHowState; disabled?: boolean; profile?: boolean; place?: boolean }) {
  const { models, levels, how: { model, thinking } } = start
  const nullShown = start.unavailable && !model ? 'Unavailable' : (start.defaultName ?? 'Default model')
  return (
    <>
      {profile && start.profiles && <ProfileMenu profiles={start.profiles} fallback={start.fallback} value={start.shownProfile} onChange={start.pickProfile} disabled={disabled} />}
      <ModelPicker chip label="Model" catalog={models} value={model}
        nullLabel={start.defaultLabel} nullShown={nullShown} placeholder={start.modelsAsked ? 'No models' : 'Loading…'}
        agents={start.modelsFrom} {...machine.id === 'local' ? {} : { where: `on ${machine.label}` }}
        disabled={disabled} onChange={start.pickModel} {...modelsOf(start, place)} />
      {models && levels.length > 0 && (
        <Menu.Root>
          <Menu.Trigger className="superego-button superego-button--ghost dock__action start-chip" aria-label="Thinking" disabled={disabled}>
            {thinking ?? start.defaultThinking ?? 'default'} thinking<CaretDownIcon size={9} aria-hidden />
          </Menu.Trigger>
          <Menu.Popup>
            <Menu.Group>
              <Menu.GroupLabel>Thinking</Menu.GroupLabel>
              <Menu.RadioGroup value={thinking ?? ''} onValueChange={(value: string) => start.pickThinking(value || null)}>
                <Menu.RadioItem value="" closeOnClick hint={start.defaultThinking}>Default</Menu.RadioItem>
                {levels.map((level) => <Menu.RadioItem key={level} value={level} closeOnClick>{level}</Menu.RadioItem>)}
              </Menu.RadioGroup>
            </Menu.Group>
          </Menu.Popup>
        </Menu.Root>
      )}
    </>
  )
}
