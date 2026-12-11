// How a thread is to start: its profile, model and thinking, as New thread (NewThread.tsx) and a draft (thread-draft.tsx)
// pick them. `useStartHow` asks the machine for its models and the folder's profiles (and the profile it starts with
// unless another's picked), and says what each pick means together: another kind of agent's model (Claude Agent's)
// picks the profile that runs on it, a profile of such a kind offers that kind's models alone, and the thinking offered
// is the model's. The picks are the caller's to keep. `StartChips`: the three as the composer's quiet controls, under a
// draft's composer.
import { useEffect, useRef, useState } from 'react'
import { nearestThinking, PROJECTS, type Json, type ModelCatalog, type ProfileDefault, type ProfileInfo } from '@superegotools/protocol'
import { CaretDownIcon, Menu } from '@superegotools/ui'
import type { MachineEntry } from '../shared/bridge.ts'
import { has, machine as client, useValue } from './client.ts'
import { ModelPicker, withFavourites } from './model-picker.tsx'
import { profileOf, profileParams, ProfileMenu } from './profile-pick.tsx'
import { useRegistry } from './registry.tsx'

/** The picks: a profile by name, none (`NO_PROFILE`) or null for the folder's default; a model and thinking, or null for the machine's. */
export type StartHow = { profile: string | null; model: string | null; thinking: string | null }

export const NO_PICKS: StartHow = { profile: null, model: null, thinking: null }

type Failure = { kind?: string; message: string }

/**
 * What `how` means on `machine`, in `cwd`, and picking each: `setHow` keeps the picks. As they're listed, `onModels`
 * hears the machine's models and `onProfiles` the folder's profiles, with the default and the profiles other kinds'
 * models start with: what the caller picks from them (New thread, what it was asked to start with).
 */
export function useStartHow({ machine, cwd, how, setHow, source, onError, onModels, onProfiles }: {
  machine: MachineEntry | undefined; cwd: string; how: StartHow; setHow(update: (was: StartHow) => StartHow): void; source: string
  onError(message: string): void
  onModels?(catalog: ModelCatalog, machine: string): void
  onProfiles?(found: ProfileInfo[], said: ProfileDefault | null, agentProfiles: string[]): void
}) {
  const dispatch = useRegistry().router.dispatch
  const [catalog, setCatalog] = useState<ModelCatalog | Failure>()
  const [profiles, setProfiles] = useState<ProfileInfo[] | Failure>()
  /** What it starts with unless another's picked (profile.default): null where the machine can't say. */
  const [fallback, setFallback] = useState<ProfileDefault | null>()
  const heard = useRef({ onModels, onProfiles })
  heard.current = { onModels, onProfiles }

  // Each machine has its own models and default.
  useEffect(() => {
    setCatalog(undefined)
    if (!machine) return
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
  }, [machine?.id])

  const models = catalog && 'models' in catalog ? catalog : undefined
  /** The profiles other kinds' models start with (Claude Agent's `claude`), for the effect below. */
  const agentProfiles = useRef<string[]>([])
  agentProfiles.current = models?.agents?.map((a) => a.profile) ?? []

  // The profiles a thread in this folder could start with, and the one it starts with unless another's picked: at once,
  // then as the folder changes (a moment after the last key), and as a project's default is picked anywhere.
  const profilesAsked = useRef(false)
  const projects = useValue<Json>(machine, PROJECTS)
  useEffect(() => {
    if (!machine) return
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
  }, [machine?.id, cwd, JSON.stringify(projects ?? null)])

  const { profile, model, thinking } = how
  const modelsFailed = catalog && !('models' in catalog) ? catalog : undefined
  /** The kind of agent a model is another's (Claude Agent's), with its group. */
  const agentOf = (value: string | null) => value ? models?.agents?.find((a) => a.models.some((m) => m.value === value)) : undefined
  // The machine's default may be another kind's model (Claude Code, picked in setup): with neither a model nor a profile
  // picked, the thread starts on it, with that kind's profile.
  const defaultKind = agentOf(models?.default.model ?? null)
  // The profile it runs: picked, or the default's (none: unknown, on a machine that can't say, as no profile).
  const runs = profileOf(profile, fallback)
  const agentModel = agentOf(model) ?? (model === null && !runs ? defaultKind : undefined)
  const found = Array.isArray(profiles) ? profiles : undefined
  // The profile another kind's model starts with, listed before it's made (starting makes it).
  const profileList = found && agentModel && !found.some((p) => p.name === agentModel.profile)
    ? [...found, { name: agentModel.profile, scope: 'user' as const, dir: '', allowed: true, agent: agentModel.kind }]
    : found
  const profilesFailed = profiles && !Array.isArray(profiles) ? profiles : undefined
  /** The profile shown as picked: another kind's model's, where it picks it. */
  const shownProfile = !runs && agentModel ? agentModel.profile : profile
  const picked = profileList?.find((p) => p.name === profileOf(shownProfile, fallback))
  /** The kind of agent the profile picked runs on, when it's another's: its models alone are offered. */
  const pickedKind = picked?.agent

  const chosen = agentModel ? agentModel.models.find((m) => m.value === (model ?? models?.default.model)) : pickedKind ? undefined : models?.models.find((m) => m.value === (model ?? models.default.model))
  const levels = chosen?.thinking ?? []
  const defaultModel = models && [...models.models, ...defaultKind?.models ?? []].find((m) => m.value === models.default.model)
  /** The model it starts on unless another's picked, where that's one of those offered. */
  const defaultName = defaultModel && (pickedKind ? defaultKind?.kind === pickedKind : !defaultKind) ? defaultModel.label : undefined
  const defaultLabel = defaultName ? `Default · ${defaultName}` : 'Default'
  /** The thinking it starts with unless another's picked: the machine's, at the nearest level the model has. */
  const defaultThinking = models?.default.thinking ? nearestThinking(models.default.thinking, levels) : undefined
  const thinkingLabel = !models ? (catalog ? 'Unavailable' : 'Loading…') : !levels.length ? 'Not offered' : defaultThinking ? `Default · ${defaultThinking}` : 'Default'

  return {
    how, models, modelsFailed, modelsAsked: Boolean(catalog), profiles: profileList, profilesFailed, profilesAsked: Boolean(profiles), fallback,
    shownProfile, picked, pickedKind, levels, defaultLabel, defaultName, defaultThinking, thinkingLabel,
    /** Pick a model; another kind's picks a profile of that kind, unless one is picked. */
    pickModel(value: string | null) {
      const kind = agentOf(value)
      setHow((was) => ({ ...was, model: value, thinking: null, ...kind && pickedKind !== kind.kind ? { profile: kind.profile } : {} }))
    },
    /** Pick a profile; one on another kind than the model's leaves the model to it. */
    pickProfile(name: string | null) {
      const kind = profileList?.find((p) => p.name === profileOf(name, fallback))?.agent
      setHow((was) => ({ ...was, profile: name, ...was.model && agentOf(was.model)?.kind !== kind ? { model: null, thinking: null } : {} }))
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
 * The picks as the composer's quiet controls, beside Attach: the profile (what it runs as; none with `profile` false),
 * the model, and the thinking where the model offers it.
 */
export function StartChips({ machine, start, disabled, profile = true }: { machine: MachineEntry; start: StartHowState; disabled?: boolean; profile?: boolean }) {
  const { models, levels, how: { model, thinking } } = start
  return (
    <>
      {profile && start.profiles && <ProfileMenu profiles={start.profiles} fallback={start.fallback} value={start.shownProfile} onChange={start.pickProfile} disabled={disabled} />}
      <ModelPicker chip label="Model" catalog={models} value={model}
        nullLabel={start.defaultLabel} nullShown={start.defaultName ?? 'Default model'} placeholder={start.modelsAsked ? 'No models' : 'Loading…'}
        agents={start.pickedKind ? { only: start.pickedKind } : 'all'} {...machine.id === 'local' ? {} : { where: `on ${machine.label}` }}
        disabled={disabled} onChange={start.pickModel} onStar={start.star} />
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
