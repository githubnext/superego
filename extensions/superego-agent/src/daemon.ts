// superego-agent, daemon half: Superego's own agent. One hidden thread per machine, in Superego's data folder, made the
// first time it's asked for (`superego-agent.ask`) and kept: never archived, cleared instead (`superego-agent.clear`). Its agent is chosen for that
// thread alone (`agentFor`): what Superego is (tools.ts's prompt) and tools that read and set up, instead of the coding
// tools and the threads' own. Its thread is the hidden one it owns (`owner`), with this extension's state set (and the
// fact `facts['superego-agent']` for windows). Ego's thread from before 5.75 (owner `ego`) is this one's now: the daemon
// renames its owner as it reads it (`RENAMED`, renamed.ts).
//
// Outside agents (`superego mcp`) ask it too (`superego-agent.ask`, or `thread.send` to its thread), but start threads through it
// no more than they may themselves: each message one sends goes with a block saying so (`OUTSIDE`, for the model and the
// window), and while `outside.startThreads` is off, thread_start runs only for the user's own message (`userAsked`, by
// `threads.answering`). One another thread sent (thread_send) or another extension counts as an outside agent's: the
// thread may be passing on what an outside agent told it. A turn the user asks for in the window, in the same
// conversation, still starts threads. Commands (another extension's tools, once loaded) run for the user's own message
// alone, whatever that setting says.
import { hostname } from 'node:os'
import { obj, opt, str } from '@earendil-works/pi-schema'
import { defineAction, defineDaemonExtension, OUTSIDE_THREADS, type DaemonExtension } from '@superegotools/daemon'
import { agentName, RpcError, type MessageOrigin, type ThreadInfo } from '@superegotools/protocol'
import { about, ASK, CLEAR, MODELS, OUTSIDE } from './shared.ts'
import { agentPrompt, agentTools } from './tools.ts'

/**
 * Whether a message the agent answers is the user's own: a window's or the command line's, straight to its thread (no
 * `by`, no `from`), or passed on by `superego-agent.ask` for one (`by` this extension, with the client's exposure). Not an outside agent's, and not
 * one another thread (`from`) or another extension (`by`) sent: those may carry an outside agent's words. Unknown
 * (undefined) isn't the user's either.
 */
export const userAsked = (origin: MessageOrigin | undefined) =>
  !!origin && !origin.from && origin.exposure !== 'outside' && (!origin.by || origin.by === about.name)

/** What the agent goes without, of what every thread has: it changes nothing itself, and starts threads its own way. */
const WITHOUT = ['coding-tools', 'thread-tools']

/** The Superego agent. */
export function superegoAgent(): DaemonExtension {
  return defineDaemonExtension({
    ...about,
    setup(superego) {
      const name = agentName(superego.app)
      const { dataDir, threads } = superego
      const isAgent = (thread: ThreadInfo) => thread.owner === about.name
      /** The files extensions say hold keys, whether they're on or not: what's in them is there all the same. */
      const secrets = () => superego.extensions().flatMap((e) => e.secrets ?? [])
      const NOT_USERS = "This message isn't the user's own: it's from an outside agent, another thread or an extension"
      /** Whether the message a call answers is the user's own. */
      const forUser = async (conversation: number, callId: string) => userAsked(await threads.answering(conversation, callId))
      const tools = agentTools({
        dir: dataDir, secrets,
        dispatch: (id, params) => superego.dispatch(id, params),
        actions: (exposure) => superego.actions(exposure),
        snapshot: () => superego.settings.snapshot(),
        machines: superego.machines,
        // The threads it starts are ordinary ones, its children: they report to it (thread-reports), and show top-level
        // in their projects, its thread being in no project.
        threads: {
          info: (id) => threads.get(id).catch(() => undefined), list: () => threads.list(), answer: (id) => threads.lastAnswer(id), idle: (id, signal) => threads.idle(id, { signal }),
          read: (reader, read) => threads.noteRead(reader, read), start: (params) => threads.start(params),
          hostname, machines: () => superego.machines.list(), remote: (machine, method, params) => superego.machines.call(machine, method, params),
        },
        // Read as it's called: the setting may have changed since the message came.
        async refuseStart(conversation, callId) {
          if (superego.settings.get(OUTSIDE_THREADS) === true) return undefined
          if (await forUser(conversation, callId)) return undefined
          return `${NOT_USERS}, and outside agents can't start threads on this machine. The user can allow it in Settings → Agents & Profiles → Outside agents → Can start threads.`
        },
        async refuseCommand(conversation, callId) {
          return await forUser(conversation, callId) ? undefined : `${NOT_USERS}, and you run commands for the user alone. They can ask you here in the window.`
        },
      })
      // An outside agent's message to it says so.
      superego.beforeSend(({ thread, exposure, content }) => exposure === 'outside' && isAgent(thread) ? [{ type: 'text', text: OUTSIDE }, ...content] : undefined)
      const ownModel = () => superego.settings.get<string | null>('agent.superego') ?? undefined
      // Home watches these; its thread says whose choice its model is (`modelFrom`), told again as they change.
      const models = () => JSON.stringify([superego.settings.get('agent.model'), superego.settings.get('agent.superego')])
      const told = superego.value<string>(MODELS, models())
      superego.settings.onChange(() => { if (models() !== told.get()) { told.set(models()); superego.invalidate() } })
      // Its tools are for its thread only.
      superego.agent(tools, { always: false })
      const state = superego.state<true>()
      superego.facts<true>(({ state }) => state === true ? true : undefined)
      // Its agent sets this machine up: other extensions add their setup tools (mcp-servers', say). It tells of this
      // machine's optional extensions (its switches in Settings → Extensions & MCP), as they are at each send.
      // Its own model when the user set one: this machine's may be another kind of agent's, which it can't run on.
      superego.agentFor<true>(({ state }) => state === true ? {
        ...(ownModel() ? { model: ownModel()! } : {}),
        instructions: agentPrompt({
          name: superego.app.name, ...(superego.app.agent ? { agent: superego.app.agent } : {}), id: superego.app.id, dataDir, agentsDir: superego.agentsDir, hostname: hostname(),
          optional: superego.extensions().filter((e) => e.optional).map((e) => e.name), on: superego.extensions().filter((e) => e.on).map((e) => e.name), secrets: secrets(),
        }),
        extensions: [tools], without: WITHOUT, setup: true,
      } : undefined)

      // Its thread: among the hidden ones it owns (`owner`, which, unlike its facts, is there while it's off), the one
      // last in use, brought back if archived; else made the first time it's asked for, however many ask. Looked for
      // from the start, and again whenever it's asked for and none was found yet (switched on later, say).
      let id: string | undefined
      async function find(): Promise<string | undefined> {
        const all = [...await threads.list({ hidden: true }), ...await threads.list({ hidden: true, archived: true })].filter(isAgent)
        // Newest first as listed; the one used last wins, so a second one made while the first was missed is no
        // surprise to whoever's been talking to it since.
        const found = all.filter((t) => !t.archived).sort((a, b) => b.activeAt - a.activeAt)[0] ?? all[0]
        if (!found) return undefined
        if (found.archived) await threads.unarchive(found.id)
        if (await state.get(found.id) !== true) await state.set(found.id, true)
        if (found.title !== name) await superego.dispatch('thread.rename', { thread: found.id, title: name })
        return found.id
      }
      let looking: Promise<string | undefined> | undefined
      const look = () => looking ??= find().then((at) => id = at).finally(() => { looking = undefined })
      look().catch((error) => console.error(`${about.title}: finding its thread failed:`, error))
      let making: Promise<string> | undefined
      async function thread(): Promise<string> {
        if (id) return id
        if (await look()) return id!
        making ??= threads.start({ cwd: dataDir, title: name, hidden: true }).then(async (made) => {
          await state.set(made.id, true)
          return id = made.id
        }).finally(() => { making = undefined })
        return making
      }

      superego.thread({
        // Kept, not archived: cleared instead.
        archiving(t) {
          if (isAgent(t)) throw new RpcError('invalid', `${name} isn't archived`, { hint: 'Clear it instead.' })
        },
      })
      superego.action(defineAction({
        id: ASK, title: `Ask ${name} about ${superego.app.name} and how it's set up`, runs: 'machine', expose: ['ui', 'cli', 'outside'],
        description: `Send \`prompt\` to ${name}, this machine's own agent, in its one thread (made the first time). That thread comes back; read its answer as any thread's.`,
        params: obj({ prompt: opt(str()) }),
        async run({ prompt }, { exposure, from }) {
          const at = await thread()
          // From a thread's shell (its agent's command line), it's that thread's word, not the user's.
          if (prompt?.trim()) await threads.send(at, prompt, { whenBusy: 'followUp', ...(exposure ? { exposure } : {}), ...(from ? { from } : {}) })
          return threads.get(at)
        },
      }))
      superego.action(defineAction({
        id: CLEAR, title: `Clear ${name}'s thread`, runs: 'machine', expose: ['ui', 'cli'],
        params: obj({}),
        async run() {
          const at = await thread()
          await threads.clear(at)
          if ((await threads.get(at)).title !== name) await superego.dispatch('thread.rename', { thread: at, title: name })
          return threads.get(at)
        },
      }))
    },
  })
}

export default superegoAgent()
