// Daemon role/runtime resolution: the single source of truth shared by `thread.start` and `thread.resolve` (draft and
// project conversation predictions). Reads each profile's declared `agent` runtime set (inherited through `extends`),
// keeping pinned and custom profiles, hidden extension threads, and permission boundaries intact without silent
// provider fallback.
import { stat } from 'node:fs/promises'
import { hostname } from 'node:os'
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai/models'
import { nearestThinking, RpcError, type ProfileDefault, type Project, type ThreadResolution } from '@superegotools/protocol'
import type { AgentSettings } from './agent-settings.ts'
import type { ExtensionHost } from './extension-host.ts'
import type { ThreadMeta } from './host.ts'
import {
  checkProfileModel, findDefault, findProfile, isFlexibleProfile, listProfiles, NATIVE_AGENT, pinnedProfileAgent,
  type LoadedProfile, type ProfileRef, type UserRoot,
} from './profiles.ts'

export type RuntimeResolutionInput = {
  dir: string
  profile?: string
  noProfile?: boolean
  model?: string
  thinking?: string
  without?: readonly string[]
  hidden?: boolean
  fork?: boolean
  forcedProfile?: ProfileRef
  /** When true and no explicit profile/noProfile is given, use the project's `conversationProfile` if set. */
  conversation?: boolean
}

export type RuntimeResolutionDeps = {
  roots(): UserRoot[]
  extensions: Pick<ExtensionHost, 'known' | 'kindModel' | 'kindOffer' | 'kindUnavailable' | 'kindProfile' | 'runnerOf' | 'kindTitle' | 'agentOf'>
  agent: Pick<AgentSettings, 'kindDefault' | 'kindThinking' | 'catalog'>
  profiles: {
    defaultFor(dir: string): Promise<ProfileDefault>
    profileOf(ref: ProfileRef): Promise<LoadedProfile>
  }
  projects: {
    of(dir: string): Promise<Project | undefined>
  }
}

export type ResolvedThreadRuntime = {
  without: string[]
  ref: ProfileRef | undefined
  loaded: LoadedProfile | undefined
  pendingKindProfile: { name: string; scope: 'user' } | undefined
  profileFrom: ThreadResolution['profileFrom']
  kind: string | undefined
  ownModel: string | undefined
  modelKind: string | undefined
  kindDefault: { model: string; unavailable?: string } | undefined
  flexibleRole: boolean
}

/** Extract the external agent kind prefix from a `<kind>/<model>` value. */
const kindPrefix = (model: string) => model.slice(0, model.indexOf('/'))

/** Resolve a kind's own profile: creating it on start, or returning a pending placeholder for read-only predictions. */
async function resolveKindProfile(
  own: { name: string; make(): Promise<unknown> },
  dir: string,
  roots: UserRoot[],
  createKindProfile: boolean,
): Promise<{ ref?: ProfileRef; pending?: { name: string; scope: 'user' } }> {
  if (createKindProfile) {
    await own.make()
    return { ref: findProfile(dir, roots, own.name) }
  }
  const existing = listProfiles(dir, roots).find((p) => p.name === own.name)
  return existing ? { ref: existing } : { pending: { name: own.name, scope: 'user' } }
}

type OfferProber = (kind: string) => ReturnType<RuntimeResolutionDeps['extensions']['kindOffer']>

/** Validate and deduplicate the optional extensions a thread goes without for its life. */
function validateWithout(
  raw: readonly string[] | undefined,
  extensions: Pick<RuntimeResolutionDeps['extensions'], 'known'>,
): string[] {
  const without = [...new Set(raw ?? [])].sort()
  for (const name of without) {
    const about = extensions.known(name)
    if (!about) throw new RpcError('invalid', `without: ${name} isn't an extension here`)
    if (about.required) throw new RpcError('invalid', `without: ${name} is required, and can't be done without`)
  }
  return without
}

/** Check an explicit external-agent `<kind>/<model>` upfront in one probe; returns its kind if offered. */
async function probeExplicitModelKind(
  given: string | undefined,
  hidden: boolean | undefined,
  offerOf: OfferProber,
  extensions: Pick<RuntimeResolutionDeps['extensions'], 'kindModel' | 'kindTitle'>,
): Promise<string | undefined> {
  if (!given || !extensions.kindModel(given)) return undefined
  const prefix = kindPrefix(given)
  const offer = await offerOf(prefix)
  const unavailable = offer ? (offer.menu ? offer.menu.unavailable : offer.unavailable) : undefined
  if (unavailable) {
    if (hidden) throw new RpcError('invalid', `An extension's own thread can't run on ${extensions.kindTitle(prefix)}`)
    throw new RpcError('model_unavailable', unavailable, { hint: 'Pick another model with Set up models.' })
  }
  if (!offer?.menu?.models.some((m) => m.value === given)) return undefined
  if (hidden) throw new RpcError('invalid', `An extension's own thread can't run on ${extensions.kindTitle(prefix)}`)
  return prefix
}

/**
 * Resolve the candidate profile: explicit (or project conversation), else the folder's default (except for hidden
 * threads or threads started on another kind's model with no profile named).
 */
async function resolveProfileRef(
  {
    dir,
    named: initialNamed,
    noProfile,
    hidden,
    forcedProfile,
    conversation,
    givenKind,
    roots,
    createKindProfile,
  }: {
    dir: string
    named: string | undefined
    noProfile: boolean | undefined
    hidden: boolean | undefined
    forcedProfile: ProfileRef | undefined
    conversation: boolean | undefined
    givenKind: string | undefined
    roots: UserRoot[]
    createKindProfile: boolean
  },
  deps: Pick<RuntimeResolutionDeps, 'extensions' | 'profiles' | 'projects'>,
): Promise<{
  named: string | undefined
  ref: ProfileRef | undefined
  pendingKindProfile: { name: string; scope: 'user' } | undefined
  profileFrom: ThreadResolution['profileFrom']
}> {
  let named = initialNamed
  let fromConversation = false
  if (conversation && !named && !noProfile && !hidden && !forcedProfile) {
    const project = await deps.projects.of(dir)
    if (project?.conversationProfile) {
      named = project.conversationProfile
      fromConversation = true
    }
  }

  if (hidden) return { named, ref: undefined, pendingKindProfile: undefined, profileFrom: 'none' }
  if (forcedProfile) return { named, ref: forcedProfile, pendingKindProfile: undefined, profileFrom: 'explicit' }
  if (named) {
    const own = givenKind ? deps.extensions.kindProfile(givenKind) : undefined
    if (own && named === own.name) {
      const resolved = await resolveKindProfile(own, dir, roots, createKindProfile)
      return { named, ref: resolved.ref, pendingKindProfile: resolved.pending, profileFrom: fromConversation ? 'conversation' : 'explicit' }
    }
    return { named, ref: findProfile(dir, roots, named), pendingKindProfile: undefined, profileFrom: fromConversation ? 'conversation' : 'explicit' }
  }
  if (!noProfile && !givenKind) {
    const def = await deps.profiles.defaultFor(dir)
    const ref = findDefault(dir, roots, { ...(def.profile ? { name: def.profile } : {}), from: def.from })
    return { named, ref, pendingKindProfile: undefined, profileFrom: ref ? def.from : 'none' }
  }
  return { named, ref: undefined, pendingKindProfile: undefined, profileFrom: 'none' }
}

function formatRuntimeHint(
  allowed: readonly string[],
  extensions: Pick<RuntimeResolutionDeps['extensions'], 'kindTitle'>,
): string {
  const labels = allowed.map((item) => (item === NATIVE_AGENT ? 'a Superego model' : extensions.kindTitle(item)))
  if (labels.length === 1) return `Pick ${labels[0]}.`
  if (labels.length === 2) return `Pick ${labels[0]} or ${labels[1]}.`
  return `Pick ${labels.slice(0, -1).join(', ')}, or ${labels.at(-1)}.`
}

/**
 * Determine and validate a thread's agent kind for its whole life: pinned profile's `agent`, else for a multi-runtime
 * profile a compatible runtime from its declared `agent` set, else a pending kind profile or profile-free vendor start
 * (`noProfile: true`), else native.
 */
async function resolveAgentKind(
  {
    ref,
    loaded,
    allowed,
    pendingKindProfile,
    noProfile,
    fork,
    without,
    ownModel,
    modelKind,
    profileModelKind,
    kindDefault,
    offerOf,
  }: {
    ref: ProfileRef | undefined
    loaded: LoadedProfile | undefined
    allowed: readonly string[]
    pendingKindProfile: { name: string; scope: 'user' } | undefined
    noProfile: boolean | undefined
    fork: boolean | undefined
    without: readonly string[]
    ownModel: string | undefined
    modelKind: string | undefined
    profileModelKind: string | undefined
    kindDefault: { model: string; unavailable?: string } | undefined
    offerOf: OfferProber
  },
  extensions: Pick<RuntimeResolutionDeps['extensions'], 'runnerOf' | 'kindTitle'>,
): Promise<string | undefined> {
  const pinnedKind = pinnedProfileAgent(loaded?.spec)
  let kind: string | undefined
  if (pinnedKind) {
    kind = pinnedKind
  } else if (loaded && allowed.length > 1) {
    if (loaded.spec.model) {
      kind = profileModelKind
    } else {
      const target = modelKind ?? NATIVE_AGENT
      if (!allowed.includes(target)) {
        throw new RpcError('invalid', `The ${ref!.name} profile can't run on ${extensions.kindTitle(modelKind)}`, {
          hint: formatRuntimeHint(allowed, extensions),
        })
      }
      kind = modelKind
    }
  } else if (pendingKindProfile && modelKind) {
    kind = modelKind
  } else if (noProfile && !ref && modelKind) {
    kind = modelKind
  }

  const effectiveWithout = new Set([...without, ...(loaded?.spec.without ?? [])])
  if (kind && !extensions.runnerOf(kind, effectiveWithout)) {
    const who = ref?.name ?? pendingKindProfile?.name
    throw new RpcError('invalid', `${who ? `Profile ${who}` : 'This thread'} runs on ${kind}, which isn't here`, {
      hint: `Turn on the extension that has ${kind} in Settings.`,
    })
  }
  if (kind && fork) {
    throw new RpcError('invalid', ref
      ? `Profile ${ref.name} runs on ${extensions.kindTitle(kind)} now: this thread can't be forked with it`
      : `This thread runs on ${extensions.kindTitle(kind)}: it can't be forked`)
  }
  if (ownModel && modelKind !== kind) {
    const runsOn = ref
      ? `The ${ref.name} profile runs on ${extensions.kindTitle(kind)}`
      : `Without a profile, a thread runs on ${extensions.kindTitle(kind)}`
    throw new RpcError('invalid', `${runsOn}, not ${extensions.kindTitle(modelKind)}: ${ownModel} isn't one of its models`, {
      hint: modelKind ? `Pick a profile that runs on ${extensions.kindTitle(modelKind)}, or none.` : 'Pick one of its models, or another profile.',
    })
  }
  // Check menu health for the resolved external kind (e.g. a pinned vendor profile started with Default / no explicit
  // model). Reuses any probe already done for `given`, skips if `kindDefault` already verified this kind, and respects
  // extensions registered without a menu. Never falls back to native Superego.
  if (kind && !(kindDefault && modelKind === kind)) {
    const offer = await offerOf(kind)
    const unavailable = offer ? (offer.menu ? offer.menu.unavailable : offer.unavailable) : `${extensions.kindTitle(kind)} isn't on here`
    if (unavailable) throw new RpcError('model_unavailable', unavailable, { hint: 'Pick another model with Set up models.' })
  }
  return kind
}

/**
 * Resolve a new thread's profile, runtime kind, and model. Throws `RpcError` when the inputs are invalid, a profile is
 * missing or not allowed, or the selected/default vendor agent is unavailable — never silently falling back to another
 * provider. Set `createKindProfile: false` for read-only predictions (`thread.resolve`).
 */
export async function resolveThreadRuntime(
  input: RuntimeResolutionInput,
  deps: RuntimeResolutionDeps,
  { createKindProfile = true }: { createKindProfile?: boolean } = {},
): Promise<ResolvedThreadRuntime> {
  const { dir, model: given, noProfile, hidden, fork, forcedProfile, conversation } = input
  if (!(await stat(dir).then((s) => s.isDirectory(), () => false))) {
    throw new RpcError('invalid', `No folder ${dir} on ${hostname()}`)
  }
  const initialNamed = input.profile?.trim() || undefined
  if (initialNamed && noProfile) throw new RpcError('invalid', 'A profile, or noProfile: not both')

  const without = validateWithout(input.without, deps.extensions)
  const roots = deps.roots()
  // Memoize per-kind menu probes within this resolution so each kind is probed at most once.
  const probed = new Map<string, ReturnType<RuntimeResolutionDeps['extensions']['kindOffer']>>()
  const offerOf: OfferProber = (k) => {
    let p = probed.get(k)
    if (!p) probed.set(k, p = deps.extensions.kindOffer(k))
    return p
  }
  const givenKind = await probeExplicitModelKind(given, hidden, offerOf, deps.extensions)
  const candidate = await resolveProfileRef(
    { dir, named: initialNamed, noProfile, hidden, forcedProfile, conversation, givenKind, roots, createKindProfile },
    deps,
  )
  let { ref, pendingKindProfile, profileFrom } = candidate
  let loaded = ref ? await deps.profiles.profileOf(ref) : undefined
  const modelCheck = checkProfileModel(loaded?.spec, deps.extensions.kindModel, deps.extensions.kindTitle)
  if (modelCheck.conflict) {
    throw new RpcError('invalid', `The ${ref!.name} profile's model ${modelCheck.conflict}`, {
      hint: formatRuntimeHint(modelCheck.allowed, deps.extensions),
    })
  }
  let profileModelKind: string | undefined
  if (loaded?.spec.model && modelCheck.kind) {
    if (given) {
      profileModelKind = modelCheck.kind
    } else {
      const offered = await probeExplicitModelKind(loaded.spec.model, hidden, offerOf, deps.extensions)
      if (!offered) throw new RpcError('invalid', `${deps.extensions.kindTitle(modelCheck.kind)} doesn't offer ${loaded.spec.model} here`)
      profileModelKind = offered
    }
  }
  const flexibleRole = isFlexibleProfile(loaded)

  // With no explicit model, consult the machine's external agent default when starting without a profile OR with a
  // multi-runtime flexible profile. Refused while that kind can't run here, never falling back to another provider.
  const kindDefault = !given && !hidden && !fork && ((!ref && !candidate.named) || flexibleRole)
    ? await deps.agent.kindDefault()
    : undefined
  if (kindDefault?.unavailable) {
    throw new RpcError('model_unavailable', kindDefault.unavailable, { hint: 'Pick another model with Set up models.' })
  }

  const ownModel = given ?? (profileModelKind ? loaded?.spec.model : undefined) ?? kindDefault?.model
  // When `kindDefault` resolved a model without `unavailable`, `agent.kindDefault()` already verified that kind's menu.
  const modelKind = given
    ? givenKind
    : profileModelKind
      ?? (kindDefault?.model ? kindPrefix(kindDefault.model) : undefined)
  if (ownModel && !modelKind && !deps.agent.catalog().models.some((m) => m.value === ownModel)) {
    throw new RpcError('invalid', `No model ${ownModel} here; sign in to its provider first`)
  }
  if (modelKind && hidden) {
    throw new RpcError('invalid', `An extension's own thread can't run on ${deps.extensions.kindTitle(modelKind)}`)
  }

  // Started on another kind's model with no profile named (and not explicitly profile-free): use that kind's own profile (making it on start).
  if (!ref && !pendingKindProfile && !hidden && !noProfile && modelKind) {
    const own = deps.extensions.kindProfile(modelKind)
    if (own) {
      const resolved = await resolveKindProfile(own, dir, roots, createKindProfile)
      if (resolved.ref) {
        ref = resolved.ref
        loaded = await deps.profiles.profileOf(resolved.ref)
      } else {
        pendingKindProfile = resolved.pending
      }
      profileFrom = 'kind'
    }
  }

  const kind = await resolveAgentKind(
    { ref, loaded, allowed: modelCheck.allowed, pendingKindProfile, noProfile, fork, without, ownModel, modelKind, profileModelKind, kindDefault, offerOf },
    deps.extensions,
  )

  return { without, ref, loaded, pendingKindProfile, profileFrom, kind, ownModel, modelKind, kindDefault, flexibleRole }
}

/**
 * Predict what a new thread, draft, or project conversation will run on (`thread.resolve`), using `resolveThreadRuntime`
 * without mutating disk state. Availability failures are returned as `{ available: false, unavailable }` rather than
 * thrown.
 */
export async function predictThreadRuntime(
  input: RuntimeResolutionInput,
  deps: RuntimeResolutionDeps,
): Promise<ThreadResolution> {
  let resolved: ResolvedThreadRuntime
  try {
    resolved = await resolveThreadRuntime(input, deps, { createKindProfile: false })
  } catch (error) {
    if (!(error instanceof RpcError)) throw error
    return {
      profileFrom: input.profile?.trim() ? 'explicit' : input.conversation && !input.noProfile ? 'conversation' : 'none',
      agentTitle: deps.extensions.kindTitle(undefined),
      modelFrom: input.model ? 'explicit' : 'none',
      available: false,
      unavailable: { kind: error.kind, message: error.message, ...(error.hint ? { hint: error.hint } : {}) },
    }
  }

  const profile = resolved.ref
    ? { name: resolved.ref.name, scope: resolved.ref.scope, dir: resolved.ref.dir, ...(resolved.ref.source ? { source: resolved.ref.source } : {}) }
    : resolved.pendingKindProfile
  const base = {
    ...(profile ? { profile } : {}),
    profileFrom: resolved.profileFrom,
    ...(resolved.kind ? { agent: resolved.kind } : {}),
    agentTitle: deps.extensions.kindTitle(resolved.kind),
    ...(resolved.flexibleRole ? { flexibleRole: true as const } : {}),
  }

  if (resolved.kind) {
    const thinking = resolved.ownModel
      ? (deps.agent.kindThinking(resolved.ownModel, input.thinking) ?? undefined)
      : input.thinking
    return {
      ...base,
      ...(resolved.ownModel ? { model: resolved.ownModel } : {}),
      modelFrom: input.model ? 'explicit' : resolved.loaded?.spec.model ? 'profile' : resolved.kindDefault ? 'machine' : 'none',
      ...(thinking ? { thinking } : {}),
      available: true,
    }
  }

  const meta = {
    ...(resolved.ref ? { profile: resolved.ref } : {}),
    ...(resolved.ownModel ? { model: resolved.ownModel } : {}),
    ...(input.thinking ? { thinking: input.thinking } : {}),
    ...(resolved.without.length ? { without: resolved.without } : {}),
  } as ThreadMeta
  const native = await deps.extensions.agentOf(undefined, meta)
  if (!native.model) {
    return {
      ...base,
      modelFrom: input.model ? 'explicit' : resolved.loaded?.spec.model ? 'profile' : 'none',
      available: false,
      unavailable: { kind: 'no_model', message: 'No model is available', hint: 'Sign in to a provider in Settings.' },
    }
  }
  return {
    ...base,
    model: `${native.model.provider}/${native.model.modelId}`,
    modelFrom: input.model ? 'explicit' : resolved.loaded?.spec.model ? 'profile' : 'machine',
    ...(native.thinkingLevel ? { thinking: native.thinkingLevel } : {}),
    available: true,
  }
}

export type ModelChangeDeps = {
  extensions: Pick<ExtensionHost, 'withoutFor' | 'agentMenus' | 'runnerOf' | 'kindTitle' | 'kindModel' | 'kindUnavailable' | 'modelChoiceOf'>
  agent: Pick<AgentSettings, 'catalog' | 'models'>
}

function assertThinkingSupported(label: string, supported: readonly string[], level: string) {
  if (!supported.length) throw new RpcError('invalid', `${label} doesn't support thinking levels`)
  if (!supported.includes(level)) {
    throw new RpcError('invalid', `${label} doesn't support thinking level "${level}" (supported: ${supported.join(', ')})`)
  }
}

function reconcileThinking(current: string | undefined, supported: readonly string[]): string | undefined {
  if (!current || !supported.length) return undefined
  return supported.includes(current) ? current : nearestThinking(current, supported)
}

function kindOfModelInput(
  modelInput: string,
  menus: Awaited<ReturnType<ModelChangeDeps['extensions']['agentMenus']>>,
  extensions: Pick<ExtensionHost, 'kindModel'>,
): string | undefined {
  return menus.find((item) => item.models.some((x) => x.value === modelInput))?.kind
    ?? (extensions.kindModel(modelInput) ? kindPrefix(modelInput) : undefined)
}

async function resolveKindModelChange(
  kind: string,
  without: Set<string>,
  menus: Awaited<ReturnType<ModelChangeDeps['extensions']['agentMenus']>>,
  modelInput: string | null | undefined,
  thinkingInput: string | null | undefined,
  nextModel: string | undefined,
  nextThinking: string | undefined,
  { extensions, agent }: ModelChangeDeps,
): Promise<{ model: string | undefined; thinking: string | undefined }> {
  if (!extensions.runnerOf(kind, without)) {
    throw new RpcError('invalid', `${extensions.kindTitle(kind)} isn't available here`, { hint: 'Turn on its extension in Settings.' })
  }
  const menu = menus.find((item) => item.kind === kind)
  if (modelInput !== undefined && modelInput !== null) {
    const foundKind = kindOfModelInput(modelInput, menus, extensions)
    if (foundKind && foundKind !== kind) {
      throw new RpcError('invalid', `This thread runs on ${extensions.kindTitle(kind)}, not ${extensions.kindTitle(foundKind)}: ${modelInput} isn't one of its models`)
    }
    if (!foundKind && agent.catalog().models.some((x) => x.value === modelInput)) {
      throw new RpcError('invalid', `This thread runs on ${extensions.kindTitle(kind)}, not ${extensions.kindTitle(undefined)}: ${modelInput} isn't one of its models`)
    }
    if (!menu) {
      const why = await extensions.kindUnavailable(`${kind}/_`)
      throw new RpcError('model_unavailable', why ?? `${extensions.kindTitle(kind)} isn't available here`)
    }
    if (menu.unavailable) throw new RpcError('model_unavailable', menu.unavailable)
    if (!menu.models.some((x) => x.value === modelInput)) {
      throw new RpcError('invalid', `${menu.title} doesn't offer ${modelInput} here`)
    }
  }
  const entry = nextModel ? menu?.models.find((x) => x.value === nextModel) : undefined
  if (thinkingInput !== undefined && thinkingInput !== null) {
    if (!nextModel) {
      throw new RpcError('invalid', `Pick a ${extensions.kindTitle(kind)} model before setting thinking`)
    }
    if (!menu) {
      const why = await extensions.kindUnavailable(nextModel)
      throw new RpcError('model_unavailable', why ?? `${extensions.kindTitle(kind)} isn't available here`)
    }
    if (menu.unavailable) throw new RpcError('model_unavailable', menu.unavailable)
    if (!entry) throw new RpcError('invalid', `${menu.title} doesn't offer ${nextModel} here`)
    assertThinkingSupported(entry.label, entry.thinking, thinkingInput)
    return { model: nextModel, thinking: nextThinking }
  }
  if (modelInput !== undefined && thinkingInput === undefined) {
    return { model: nextModel, thinking: modelInput === null ? undefined : reconcileThinking(nextThinking, entry?.thinking ?? []) }
  }
  return { model: nextModel, thinking: nextThinking }
}

async function resolveNativeModelChange(
  id: string,
  meta: ThreadMeta,
  menus: Awaited<ReturnType<ModelChangeDeps['extensions']['agentMenus']>>,
  modelInput: string | null | undefined,
  thinkingInput: string | null | undefined,
  nextModel: string | undefined,
  nextThinking: string | undefined,
  { extensions, agent }: ModelChangeDeps,
): Promise<{ model: string | undefined; thinking: string | undefined }> {
  const catalog = agent.catalog()
  if (modelInput !== undefined && modelInput !== null) {
    const foundKind = kindOfModelInput(modelInput, menus, extensions)
    if (foundKind) {
      throw new RpcError('invalid', `This thread runs on ${extensions.kindTitle(undefined)}, not ${extensions.kindTitle(foundKind)}: ${modelInput} isn't one of its models`)
    }
    if (!catalog.models.some((x) => x.value === modelInput)) {
      throw new RpcError('invalid', `No model ${modelInput} is available here; sign in to its provider first`)
    }
  }
  const candidateMeta: ThreadMeta = { ...meta }
  if (nextModel) candidateMeta.model = nextModel; else delete candidateMeta.model
  delete candidateMeta.thinking
  const resolved = await extensions.modelChoiceOf(id, candidateMeta)
  const ref = resolved.model
  const catalogEntry = ref ? catalog.models.find((x) => x.value === `${ref.provider}/${ref.modelId}`) : undefined
  const piModel = ref ? agent.models.getModel(ref.provider, ref.modelId) : undefined
  const supported = catalogEntry?.thinking ?? (piModel?.reasoning ? getSupportedThinkingLevels(piModel) : [])
  if (thinkingInput !== undefined && thinkingInput !== null) {
    if (!ref) throw new RpcError('no_model', 'No model is available', { hint: 'Sign in to a provider in Settings.' })
    assertThinkingSupported(piModel?.name ?? ref.modelId, supported, thinkingInput)
    return { model: nextModel, thinking: nextThinking }
  }
  if (modelInput !== undefined && thinkingInput === undefined) {
    return { model: nextModel, thinking: reconcileThinking(nextThinking, supported) }
  }
  return { model: nextModel, thinking: nextThinking }
}

/**
 * Validate and resolve a thread's model/thinking override change (`thread.setModel`) within its current agent kind.
 * `null` clears the thread's own override; `undefined` leaves it unchanged.
 */
export async function resolveThreadModelChange(
  id: string,
  meta: ThreadMeta,
  change: { model?: string | null; thinking?: string | null },
  deps: ModelChangeDeps,
): Promise<{ model: string | undefined; thinking: string | undefined }> {
  const modelInput = change.model === undefined ? undefined : change.model === null ? null : change.model.trim()
  const thinkingInput = change.thinking === undefined ? undefined : change.thinking === null ? null : change.thinking.trim()
  if (modelInput === '') throw new RpcError('invalid', 'Model cannot be empty')
  if (thinkingInput === '') throw new RpcError('invalid', 'Thinking level cannot be empty')

  const menus = await deps.extensions.agentMenus()
  const nextModel = modelInput === undefined ? meta.model : modelInput ?? undefined
  const nextThinking = thinkingInput === undefined ? meta.thinking : thinkingInput ?? undefined

  if (meta.agent) {
    const without = deps.extensions.withoutFor(id, meta)
    return resolveKindModelChange(meta.agent, without, menus, modelInput, thinkingInput, nextModel, nextThinking, deps)
  }
  return resolveNativeModelChange(id, meta, menus, modelInput, thinkingInput, nextModel, nextThinking, deps)
}
