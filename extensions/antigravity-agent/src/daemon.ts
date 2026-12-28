// Antigravity Agent: a kind of agent whose threads run on the user's own Antigravity CLI. A thread whose profile says
// `agent: 'antigravity-agent'` has every turn run by the user's installed `agy`, signed in by the user with its own
// `agy acp --login`, over the Agent Client Protocol (`agy acp`: acp.ts); Superego never sees, keeps or passes on a
// Google credential. Off unless a thread is started on it: on one of its models in the model menu (offered where `agy`
// is installed: the plan's models, as `agy models` lists them), which starts it with the user's "antigravity" profile
// (made then), or with any profile that picks it.
//
// Settings → Agents & Profiles → Antigravity shows `agy` on each machine (where it is, its version, whether it's signed in, its models),
// with a terminal to sign in with `agy acp --login`; the mode threads start in, and how many of their turns run at once
// (others wait: parallel.ts).
//
// What Antigravity asks before it goes on (a tool call to allow) waits here, one queue per thread, oldest first,
// published in the thread's scope for the user to answer from any window (`antigravity-agent.answer`, their consent
// alone); while it waits, the thread shows as blocked on a permission.
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defineAction, defineDaemonExtension } from '@superegotools/daemon'
import { envName, lit, obj, RpcError, str, threadEnv, union, type AgentCapability, type Json } from '@superegotools/protocol'
import { AgyProcesses, IDLE_MS } from './acp.ts'
import { agyEnv, checkAgy, findAgy, NOT_INSTALLED } from './agy.ts'
import { createApprovalQueue, createAuthWait, createQuotaTracker, Parallel } from '@superegotools/daemon/agent-runner'
import {
  about, AGY, ANSWER, BRIDGE_HEALTH, CHECK, DEFAULT_MODES, EFFORTS, KEPT, MAKE_PROFILE, modelLabel, optionsProblem, PARALLEL, PROFILE_KEY, PROFILE_NAME, RECONNECT, SECTION,
  SETTINGS, SIGN_IN, SIGNED_OUT, TERMINAL, WAITING,
  type AgyCheck, type AgyModel, type AntigravityAgentOptions, type Answer, type Approval, type BridgeHealth, type Effort, type Kept, type Mode, type QuotaRejection,
} from './shared.ts'
import { turnTask, type TurnHost } from './turn.ts'

/** How old a look at `agy` may be when the model menus are listed before it's looked at again (behind them). */
const CHECK_STALE_MS = 60_000
/** How long the model menus wait for a look at `agy` once what's known is old, before going on with that. */
const FRESH_WAIT_MS = 2_000
/** The terminal extension's action that runs a program in a terminal pane. */
const TERMINAL_RUN = 'terminal.run'

export type AntigravityAgentSetup = {
  /** For tests: the `agy` to run (otherwise the user's: `<APPID>_AGY` when set, else `~/.local/bin/agy`, else on PATH). */
  executable?: TurnHost['executable']
  /** For tests: the environment it starts from (otherwise the daemon's: `agyEnv`). */
  env?: () => Record<string, string>
  /** For tests: how long a thread's `agy` waits for its next turn (otherwise 5 minutes). */
  idleMs?: number
}

/** Build honest capabilities for Antigravity threads (or the model menu when `threadId` is omitted). */
function antigravityCapabilities(threadId: string | undefined, health: BridgeHealth | null | undefined): AgentCapability[] {
  const hostTools: AgentCapability = health?.state === 'unhealthy' && threadId
    ? {
        id: 'host-tools',
        label: 'Superego tools',
        status: 'offline',
        reason: health.error ?? "Superego tools didn't connect.",
        remedy: 'Reconnect to restart the tool bridge on your next message.',
        action: { label: 'Reconnect tools', kind: 'action', action: RECONNECT, params: { thread: threadId } },
      }
    : health?.state === 'connecting'
      ? {
          id: 'host-tools',
          label: 'Superego tools',
          status: 'checking',
          reason: 'Superego tools will reconnect on your next message.',
        }
      : { id: 'host-tools', label: 'Superego tools', status: 'supported' }
  return [
    hostTools,
    ...(health?.missed && threadId ? [{
      id: 'mcp-servers',
      label: 'MCP servers',
      status: 'offline',
      extension: 'mcp-servers',
      reason: `Antigravity didn't connect to ${health.missed.join(', ')}.`,
      remedy: 'Reconnect to try again on your next message.',
      action: { label: 'Reconnect tools', kind: 'action', action: RECONNECT, params: { thread: threadId } },
    } satisfies AgentCapability] : []),
    {
      id: 'fork',
      label: 'Thread fork',
      status: 'unsupported',
      reason: "You can't fork an Antigravity thread.",
      remedy: 'Hand off to a new thread in the same folder instead.',
      ...(threadId ? { action: { label: 'Hand off to new thread', kind: 'action', action: 'thread.handoffSibling', params: { thread: threadId } } } : {}),
    },
  ]
}

/** The daemon half. */
export function antigravityAgent({ executable, env = () => agyEnv(), idleMs = IDLE_MS }: AntigravityAgentSetup = {}) {
  return defineDaemonExtension({
    ...about,
    async setup(superego) {
      const given = process.env[envName(superego.app, 'AGY')]
      const find = executable ?? (() => findAgy(given, superego.loginEnv))
      // What each Antigravity thread keeps: its session, model, context and title as of its last turn.
      const kept = superego.state<Kept>({ publish: { key: KEPT, empty: {} } })
      superego.facts<Kept>(({ state }) => state?.quota ? { quota: state.quota } as Json : undefined)
      // Internal MCP host-tool bridge health per thread (verified tools/list, errors, reset on reconnect).
      const bridgeHealth = superego.scopedValue<BridgeHealth | null>(BRIDGE_HEALTH, null)

      // ── What Antigravity waits on the user for ──────────────────────────────────────────────────────────────────
      const approvals = createApprovalQueue<Approval & Json, Answer>(superego, { key: WAITING, vendor: 'Antigravity' })

      superego.action(defineAction({
        id: ANSWER, title: 'Answer what Antigravity asks', runs: 'machine', expose: ['ui', 'cli'],
        // Allowing a tool call is the user's to say: a consent action, never an agent's command line nor an extension's.
        consent: true,
        description: 'Allow what an Antigravity thread waits on (once, or always, when Antigravity offers it), or deny it.',
        params: obj({ id: str(), choice: union([lit('allow'), lit('always'), lit('deny')]) }),
        run: ({ id, choice }) => approvals.answer(id, { choice }),
      }))

      // ── `agy` here: whether it's installed and signed in, and its models ─────────────────────────────────────────
      const agy = superego.value<AgyCheck | null>(AGY, null)
      let checked = 0
      let checking: Promise<AgyCheck> | undefined
      let again: Promise<AgyCheck> | undefined
      /** Look at `agy` again. One look at a time: asked while one goes on, the next starts after it. */
      const check = (): Promise<AgyCheck> => {
        if (!checking) return lookNow()
        return again ??= checking.catch(() => undefined).then(() => { again = undefined; return superego.signal.aborted ? { installed: false } : check() })
      }
      const lookNow = () => checking = (async (): Promise<AgyCheck> => {
        try {
          if (superego.signal.aborted) return { installed: false }
          const path = await find()
          if (superego.signal.aborted) return { installed: false }
          const now: AgyCheck = path ? { installed: true, path, ...await checkAgy(path, env(), undefined, superego.signal) } : { installed: false }
          checked = Date.now()
          if (!superego.signal.aborted) {
            agy.set(now as AgyCheck & Json)
            if (now.installed && now.loggedIn) void authWait.resumeAll()
          }
          return now
        } finally {
          checking = undefined
        }
      })()
      const looked = (error: unknown) => console.error('Antigravity: looking at agy here failed:', error)
      /** The models as last listed here. */
      const models = (): AgyModel[] => { const now = agy.get(); return now?.installed ? now.models : [] }

      // ── Threads waiting for `agy` to be signed in ───────────────────────────────────────────────────────────────
      const pendingWrites = new Set<Promise<void>>()
      const authWait = createAuthWait<Kept>(superego, kept, {
        key: SIGNED_OUT, label: 'Antigravity', cli: 'agy', signInMessage: SIGN_IN, check, onCheckError: looked,
      })
      const quota = createQuotaTracker<Kept, QuotaRejection>(superego, kept, 'Antigravity')
      // Looked at as the daemon starts, so the model menus have it, and the threads waiting since before go on if it's
      // signed in now.
      const startup = authWait.restore().catch((error: unknown) => console.error('Antigravity: finding the threads that waited for agy to be signed in failed:', error))
        .then(() => superego.signal.aborted ? undefined : check()).catch(looked)

      const processes = new AgyProcesses()

      superego.action(defineAction({
        id: CHECK, title: 'Look at Antigravity here', runs: 'machine', expose: ['ui', 'cli'],
        description: "Whether Antigravity's agy is installed on this machine, where, its version, whether it's signed in and its models (agy models: never a credential).",
        params: obj({}),
        run: () => check(),
      }))
      /** Make the user's "antigravity" profile, whose threads run on Antigravity, unless there's one by that name. */
      const makeProfile = async () => {
        const dir = join(superego.dataDir, 'profiles', PROFILE_NAME)
        if (existsSync(join(dir, 'profile.ts'))) return
        await mkdir(dir, { recursive: true })
        await writeFile(join(dir, 'profile.ts'), `// Threads with this profile run on your Antigravity CLI (agy), signed in with agy acp --login.\nexport default { agent: '${about.name}' }\n`)
      }
      superego.action(defineAction({
        id: MAKE_PROFILE, title: 'Make a profile that runs Antigravity', runs: 'machine', expose: ['ui', 'cli'],
        description: `The user's "${PROFILE_NAME}" profile, whose threads run on Antigravity (agent: '${about.name}'); one there already is left as it is.`,
        params: obj({}),
        async run() {
          await makeProfile()
          return { name: PROFILE_NAME }
        },
      }))
      superego.action(defineAction({
        id: TERMINAL, title: 'Sign in to Antigravity in a terminal', runs: 'machine',
        description: "A terminal beside a thread running this machine's agy acp --login, for the user to sign in with Google. A window's only.",
        params: obj({ thread: str() }),
        async run({ thread }) {
          const found = await check()
          if (!found.installed) throw new RpcError('not_found', NOT_INSTALLED)
          return await superego.dispatch(TERMINAL_RUN, { thread, command: [found.path, 'acp', '--login'] }) as Json
        },
      }))
      superego.action(defineAction({
        id: RECONNECT, title: 'Reconnect Antigravity tools', runs: 'machine', expose: ['ui', 'cli'],
        description: "Close an Antigravity thread's idle agy process (or recycle it after the current turn) so Superego's tools and the thread's MCP servers reconnect cleanly on the next message without re-sending anything.",
        params: obj({ thread: str() }),
        run({ thread }) {
          processes.recycle(thread)
          const prev = bridgeHealth.get(thread)
          if (prev?.state === 'unhealthy' || prev?.missed) {
            bridgeHealth.set(thread, { state: 'connecting', offered: prev.offered, at: Date.now() } as BridgeHealth & Json)
            superego.invalidate()
          }
          return { reconnecting: true }
        },
      }))

      // ── Settings ─────────────────────────────────────────────────────────────────────────────────────────────────
      superego.settings.register({
        id: SECTION, title: about.title, order: 28, ui: SECTION, value: AGY,
        description: 'Threads that run your own Antigravity CLI, on its sign-in and your plan.',
        settings: [
          {
            key: SETTINGS.mode, title: 'Mode', description: "For threads whose profile doesn't pick one.", default: 'auto',
            type: { type: 'choice', options: DEFAULT_MODES.map((m) => ({ ...m })) },
          },
          {
            key: SETTINGS.parallel, title: 'Threads at once', description: 'How many work at the same time on this machine; the rest wait their turn.',
            default: PARALLEL, type: { type: 'number', min: 1, max: 20, step: 1 },
          },
        ],
      })
      const parallel = new Parallel(() => superego.settings.get<number>(SETTINGS.parallel), () => superego.invalidate(), 'Antigravity')
      superego.settings.onChange(() => parallel.pump())
      superego.status((thread) => {
        const waits = parallel.waitingFor(thread)
        return waits ? { working: waits } : undefined
      })

      // ── A profile's choices ───────────────────────────────────────────────────────────────────────────────────────
      superego.profileKey(PROFILE_KEY, { title: about.title, check: optionsProblem })
      // Read from each thread's profile as it sends, with the thread's own model and effort (`antigravity-agent/<model>`)
      // over the profile's, for its turn.
      const chosen = new Map<string, AntigravityAgentOptions>()
      const ownModel = (model: string | undefined) => model?.startsWith(`${about.name}/`) ? model.slice(about.name.length + 1) : undefined
      superego.agentParts((thread) => {
        const options = { ...thread.profile?.spec[PROFILE_KEY] as AntigravityAgentOptions | undefined }
        const own = ownModel(thread.model)
        if (own) options.model = own
        if (own && (EFFORTS as readonly string[]).includes(thread.thinking ?? '')) options.effort = thread.thinking as Effort
        else if (own) delete options.effort
        if (Object.keys(options).length) chosen.set(thread.id, options)
        else chosen.delete(thread.id)
      })

      superego.thread<Kept>({
        starting(draft) { if ((draft.agent ?? draft.profile?.spec.agent) === about.name) return { state: {} } },
        // Release this thread's own warm `agy` process before worktrees checks/removes the checkout in `archived`.
        async archiving(thread) { await processes.close(thread.id) },
        async archived(thread) { chosen.delete(thread.id); await processes.close(thread.id); authWait.clear(thread.id); bridgeHealth.delete(thread.id) },
        // Sent to again (or going on): it no longer waits.
        turnStart(thread) { authWait.clear(thread.id); quota.clear(thread.id) },
      })

      superego.agentKind({
        name: about.name,
        // Offered where `agy` is installed, with the plan's models; picked only once it's signed in.
        async menu() {
          const known = agy.get()
          const found = !known ? await check().catch((error: Error) => error) : Date.now() - checked <= CHECK_STALE_MS ? known : await Promise.race([
            check().catch((error: unknown) => { looked(error); return known }),
            new Promise<AgyCheck>((resolve) => setTimeout(() => resolve(known), FRESH_WAIT_MS).unref()),
          ])
          if (found instanceof Error) return { unavailable: found.message }
          if (!found?.installed) return { unavailable: "Antigravity isn't installed here" }
          const unavailable = found.loggedIn ? undefined : found.error ? `Couldn't tell whether Antigravity is signed in here: ${found.error}` : "Antigravity isn't signed in here: run agy acp --login"
          return {
            title: about.title, description: 'Runs your Antigravity CLI',
            models: found.models.map((m) => ({ value: m.value, label: m.label, thinking: [...m.thinking] })),
            capabilities: antigravityCapabilities(undefined, undefined),
            ...(unavailable ? { unavailable } : {}),
          }
        },
        profile: { name: PROFILE_NAME, make: makeProfile },
        // Antigravity compacts as asked with its own command.
        compact: (instructions) => instructions ? `/compact ${instructions}` : '/compact',
        // Where its model shows: the model and thinking it runs with, as picked, else its profile's, else as it last ran.
        describe(thread) {
          const own = ownModel(thread.model)
          const profile = thread.profile?.[PROFILE_KEY] as AntigravityAgentOptions | undefined
          const state = thread.state as Kept | undefined
          const picked = own ?? profile?.model ?? state?.model
          const effort = own ? thread.thinking : profile?.effort ?? state?.effort
          return {
            model: picked ? modelLabel(picked, models().length ? models() : undefined) : "Antigravity's default",
            provider: 'google',
            ...(effort ? { thinking: effort } : {}),
            about: 'runs your Antigravity CLI',
            capabilities: antigravityCapabilities(thread.id, bridgeHealth.get(thread.id)),
            ...(state?.context ? { context: state.context } : {}),
          }
        },
        runner: turnTask(`${about.name}.turn`, {
          executable: find,
          // Marked with its thread, as a Superego thread's shell is.
          env: (thread) => ({ ...env(), [threadEnv(superego.app)]: thread }),
          threadOf: (conversationId) => superego.threads.of(conversationId),
          // The machine's mode, unless the profile picks one.
          options: (thread) => ({ mode: superego.settings.get<Mode>(SETTINGS.mode), ...chosen.get(thread) }),
          ask: (approval, signal) => approvals.ask(approval as Approval & Json, signal),
          place: (thread, signal) => parallel.take(thread, signal),
          processes,
          idleMs,
          version: about.version,
          ran: (thread, facts) => {
            const write = kept.update(thread, (current) => {
              const sameSession = Boolean(current?.sessionId && current.sessionId === facts.sessionId)
              const base = sameSession ? { ...current, ...facts } : { ...facts, ...(current?.quota ? { quota: current.quota } : {}) }
              return authWait.isWaiting(thread) ? { ...base, signedOut: true } : base
            })
              .then(() => superego.invalidate(), (error: unknown) => console.error(`Antigravity: keeping thread ${thread}'s session failed:`, error))
            pendingWrites.add(write)
            void write.finally(() => pendingWrites.delete(write))
          },
          signedOut: authWait.wait,
          quotaRejected: quota.record,
          // Antigravity's calls never go through Superego's tool round: told to `toolCalls` from here.
          ended: (record) => {
            try { superego.reportToolCall(record) } catch (error) { console.error(`Antigravity: telling extensions of thread ${record.thread}'s tool call ${record.call.name} failed:`, error) }
          },
          bridgeHealth: (thread, health) => {
            const prev = bridgeHealth.get(thread)
            bridgeHealth.set(thread, health as BridgeHealth & Json)
            if (prev?.state !== health.state || prev?.error !== health.error || prev?.missed?.join() !== health.missed?.join()) superego.invalidate()
          },
        }),
      })
      return async () => {
        await Promise.all([authWait.close(), quota.drain(), ...pendingWrites, processes.closeAll(), startup, checking?.catch(looked)])
      }
    },
  })
}

export default antigravityAgent()
