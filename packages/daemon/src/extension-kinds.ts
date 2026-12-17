// Agent kinds registered by extensions (`superego.agentKind`): runner lookup, model menu probing, and thread description.
import type { AgentCapability, AgentKindMenu, Json, ThreadInfo } from '@superegotools/protocol'
import type { AgentKind, AgentKindDescription } from './extension.ts'
import { stateOf, type Host, type ThreadMeta } from './host.ts'
import type { LoadedProfile } from './profiles.ts'

/** How long an agent kind's group in the model menus may take to say what it is. */
const MENU_LIMIT = 3_000

type RegisteredKind = {
  runner: string
  owner: string
  title: string
  menu?: AgentKind['menu']
  profile?: AgentKind['profile']
  describe?: AgentKind['describe']
  compact?: AgentKind['compact']
}

/** Omit capabilities whose optional extension the user deliberately switched off. */
function filterCapabilities(capabilities: readonly AgentCapability[] | undefined, without: ReadonlySet<string>): AgentCapability[] | undefined {
  if (!capabilities?.length) return undefined
  const kept = capabilities.filter((cap) => !cap.extension || !without.has(cap.extension))
  return kept.length ? kept : undefined
}

export function createExtensionKinds(
  host: Pick<Host, 'options' | 'settings' | 'agent'>,
  deps: {
    isOffered(name: string): boolean
    machineSwitchedOff(): ReadonlySet<string>
    loadedProfile(meta: ThreadMeta): LoadedProfile | undefined
  },
) {
  const { options } = host
  const { isOffered, machineSwitchedOff, loadedProfile } = deps
  /** The kinds of agent extensions run threads' turns with (`agentKind`): the runner task's name, and whose it is. */
  const kinds = new Map<string, RegisteredKind>()
  let menusSeen: AgentKindMenu[] = []

  function register(owner: string, title: string, { name, runner, menu, profile, describe, compact }: AgentKind): () => void {
    if (name !== owner && !name.startsWith(`${owner}.`)) {
      throw new Error(`Extension ${owner} must name its agent kinds "${owner}" or "${owner}.<kind>", not "${name}"`)
    }
    if (kinds.has(name)) throw new Error(`Agent kind ${name} is already there`)
    kinds.set(name, {
      runner: runner.definition.name, owner, title,
      ...(menu ? { menu } : {}), ...(profile ? { profile } : {}), ...(describe ? { describe } : {}), ...(compact ? { compact } : {}),
    })
    return () => { kinds.delete(name) }
  }

  /**
   * The thinking a thread's agent is told of: on another kind's model (Claude Agent's), its own else this machine's,
   * moved to the nearest level that model has (none: it has none); else its own choice, if it made one.
   */
  function thinkingOf(meta: ThreadMeta) {
    const kind = meta.agent && meta.model ? host.agent.kindThinking(meta.model, meta.thinking) : undefined
    return kind === undefined ? meta.thinking : kind ?? undefined
  }

  /** What a kind of agent is called: its extension's title; Superego's own for none. */
  const kindTitle = (kind: string | undefined) => kind ? kinds.get(kind)?.title ?? kind : `${options.app.name}'s own agent`

  /**
   * What a thread of another kind of agent runs on, as its kind says (`describe`): its model, provider and thinking, the
   * kind, its capabilities, and how full its context is. Nothing for Superego's own threads, or a kind that isn't here for it.
   */
  function kindInfoOf(id: string, meta: ThreadMeta, without: Set<string>): Pick<ThreadInfo, 'model' | 'provider' | 'thinking' | 'agent' | 'context'> {
    const found = meta.agent ? kinds.get(meta.agent) : undefined
    if (!meta.agent || !found || without.has(found.owner) || !isOffered(found.owner)) return {}
    const agent = { kind: meta.agent, title: found.title }
    const thinking = thinkingOf(meta)
    const profile = loadedProfile(meta)
    let said: AgentKindDescription | undefined
    try {
      said = found.describe?.({
        id, ...(meta.model ? { model: meta.model } : {}), ...(thinking ? { thinking } : {}),
        ...(profile ? { profile: profile.spec as Record<string, unknown> } : {}),
        ...(stateOf(meta, found.owner) !== undefined ? { state: stateOf(meta, found.owner) as Json } : {}),
        ...(without.size ? { without: [...without].sort() } : {}),
      })
    } catch (error) {
      console.error(`Extension ${found.owner}: describing thread ${id} failed:`, error)
    }
    if (!said) return { agent }
    const capabilities = filterCapabilities(said.capabilities, without)
    return {
      agent: { ...agent, ...(said.about ? { about: said.about } : {}), ...(capabilities ? { capabilities } : {}) },
      model: said.model, ...(said.provider ? { provider: said.provider } : {}), ...(said.thinking ? { thinking: said.thinking } : {}),
      ...(said.context ? { context: said.context } : {}),
    }
  }

  /**
   * Probe one agent kind's `menu()`, bounded by `MENU_LIMIT`. Returns `{ kind }` with no `menu` or `unavailable` when
   * the kind has no menu (extensions without menus are treated as available).
   */
  async function probeKind(kind: string, found: RegisteredKind): Promise<{ kind: string; menu?: AgentKindMenu; unavailable?: string }> {
    if (!found.menu) return { kind }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const offer = await Promise.race([
        Promise.resolve().then(() => found.menu!()),
        new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), MENU_LIMIT) }),
      ])
      if (offer === 'late') {
        console.warn(`Extension ${found.owner}: the model menu of ${kind} took over ${MENU_LIMIT / 1000}s; left out`)
        return { kind, unavailable: `${kindTitle(kind)} didn't say in ${MENU_LIMIT / 1000}s whether it can run here` }
      }
      if (!offer) return { kind, unavailable: `${kindTitle(kind)} isn't available here` }
      if (!('models' in offer)) return { kind, unavailable: offer.unavailable }
      const { capabilities: rawCapabilities, ...rest } = offer
      const capabilities = filterCapabilities(rawCapabilities, machineSwitchedOff())
      return {
        kind,
        menu: {
          ...rest, kind, profile: found.profile?.name ?? kind,
          models: offer.models.map((m) => ({ ...m, value: `${kind}/${m.value}` })),
          ...(capabilities ? { capabilities } : {}),
        },
      }
    } catch (error) {
      console.error(`Extension ${found.owner}: the model menu of ${kind} failed:`, error)
      return { kind, unavailable: `${kindTitle(kind)} failed to say whether it can run here: ${(error as Error).message}` }
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Probe a single registered, enabled agent kind's menu (without probing other kinds). Undefined when the kind isn't
   * registered or its extension is off; `{ kind }` when it has no menu.
   */
  async function kindOffer(kind: string): Promise<{ kind: string; menu?: AgentKindMenu; unavailable?: string } | undefined> {
    const found = kinds.get(kind)
    if (!found || !isOffered(found.owner)) return undefined
    return probeKind(kind, found)
  }

  /**
   * The kinds of agent here (their extension on, with a menu and a profile), each as its menu says now: its group in
   * the model menus, or why it isn't offered (its own words, else that it said nothing, failed or took too long).
   */
  async function offers(): Promise<{ kind: string; menu?: AgentKindMenu; unavailable?: string }[]> {
    const listed = await Promise.all([...kinds].filter(([, found]) => isOffered(found.owner) && found.menu && found.profile).map(([kind, found]) => probeKind(kind, found)))
    const menus = listed.flatMap((offer) => offer.menu ?? [])
    // As last listed, for what needs them at once (the Model setting's choices): told again when they change.
    if (JSON.stringify(menus) !== JSON.stringify(menusSeen)) { menusSeen = menus; host.settings.invalidate() }
    return listed
  }

  /** The kinds of agent offered here, each with its group in the model menus. */
  const agentMenus = async () => (await offers()).flatMap((offer) => offer.menu ?? [])

  /**
   * The runner task of agent kind `kind` (`agentKind`), for a thread going `without` these extensions: undefined when no
   * extension here has it, its extension is off here, or the thread goes without it.
   */
  function runnerOf(kind: string, without: ReadonlySet<string>) {
    const found = kinds.get(kind)
    return found && !without.has(found.owner) && isOffered(found.owner) ? found.runner : undefined
  }

  /** Whether `model` is another kind of agent's (`<kind>/<model>`), of a kind offered here. */
  const kindModel = (model: string) => {
    const slash = model.indexOf('/')
    return slash > 0 && runnerOf(model.slice(0, slash), new Set()) !== undefined
  }

  /** The kind whose model `model` is (`<kind>/<model>`), if it's one an extension here offers. */
  async function kindOfModel(model: string) {
    const slash = model.indexOf('/')
    if (slash <= 0) return undefined
    const kind = model.slice(0, slash)
    const found = kinds.get(kind)
    if (!found || !found.menu || !found.profile || !isOffered(found.owner)) return undefined
    const offer = await probeKind(kind, found)
    return offer.menu?.models.some((m) => m.value === model) ? kind : undefined
  }

  /**
   * Why another kind (`<kind>`) or its model (`<kind>/<model>`) can't run a thread here now, if it can't: its extension
   * isn't on, its menu doesn't list the model, or its menu says it's unavailable (not installed, not signed in). Kinds
   * without a menu are respected as available. Probes only the named kind.
   */
  async function kindUnavailable(modelOrKind: string): Promise<string | undefined> {
    const slash = modelOrKind.indexOf('/')
    const kind = slash > 0 ? modelOrKind.slice(0, slash) : modelOrKind
    const offer = await kindOffer(kind)
    if (!offer) return `${kindTitle(kind)} isn't on here`
    if (!offer.menu) return offer.unavailable
    if (offer.menu.unavailable) return offer.menu.unavailable
    if (slash > 0 && !offer.menu.models.some((m) => m.value === modelOrKind)) {
      return `${offer.menu.title} has no model ${modelOrKind.slice(slash + 1)}`
    }
    return undefined
  }

  /** The profile a thread started on one of `kind`'s models runs with when it's given none of that kind: its name, and what makes it. */
  const kindProfile = (kind: string) => kinds.get(kind)?.profile
  /** How a kind of agent is asked to compact its conversation, if it can be (`AgentKind.compact`). */
  const kindCompact = (kind: string) => kinds.get(kind)?.compact
  const ownerOf = (kind: string) => kinds.get(kind)?.owner

  return {
    register, ownerOf, thinkingOf, kindInfoOf, offers, agentMenus, menusSeen: () => menusSeen,
    kindOffer, kindModel, kindOfModel, kindUnavailable, kindProfile, kindCompact, kindTitle, runnerOf,
  }
}
