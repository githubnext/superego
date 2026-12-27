// suggestions, daemon half: when a run answers, a quick side call (`superego.complete`: the Quick model, else a light
// one of the thread's provider) guesses what the user might send next, published for the UI to offer. The machine's
// skills (the skills extension's `skills.list`) go with the ask, for one suggestion to run a skill when it fits, and so
// does the thread's state now: its git work, its workers, tasks, schedules and pull requests, each from the extension
// that knows when it's on. Anything the thread does next takes the suggestions away. A thread's profile has its say
// (its `suggestions` key, profile.ts): none at all, which composer commands they may be, and what kind of thread it is.
// A conversation not started yet (a draft) asks how it might open (`suggestions.opening`): its folder here read (git,
// recent commits, tk tickets), with the project's other conversations like it the window sends (their titles and last
// answers, the draft's machine's only unless the user lets other machines' go too), and a quick side call on the Quick
// model or a light one, never another: the folder named from the home folder (~), the same ask answered once a while.
import { homedir } from 'node:os'
import { defineExtension, GenerationTask, hook } from '@earendil-works/pi-durable'
import { arr, obj, opt, str } from '@earendil-works/pi-schema'
import { defineDaemonExtension } from '@superegotools/daemon'
import { NOTE_ENTRY, RpcError, type ThreadInfo } from '@superegotools/protocol'
import { about, NEXT, OPENING, type Opened, type Suggested } from './shared.ts'
import { gitState, openTickets, recentCommits } from './state.ts'
import { openersOf, openingRequestOf } from './opening.ts'
import { PEERS } from './peers.ts'
import { mergeProfileSuggestions, PROFILE_KEY, profileSuggestionsBrings, profileSuggestionsProblem, type ProfileSuggestions } from './profile.ts'
import { offeredSkills, requestOf, suggestionsOf, transcriptOf, type Context, type Message, type SkillInfo, type ThreadState } from './suggest.ts'

/** How long an opening ask's answer is kept for the same ask, and how many are kept at most. */
const ANSWERED_FOR = 10 * 60_000
const ANSWERED_MOST = 50

/** A path with the user's home folder as ~. */
const homely = (path: string) => path === homedir() || path.startsWith(`${homedir()}/`) ? `~${path.slice(homedir().length)}` : path

/** A wait in words, by the minute: "12m", "2h 5m". */
const minutes = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60_000))
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`
}

export default defineDaemonExtension({
  ...about,
  setup(superego) {
    // Watched by each thread for its own.
    const next = superego.scopedValue<Suggested | null>(NEXT, null)
    // Each thread's ask going: cut off as the thread moves on, so its answer never lands.
    const asks = new Map<string, AbortController>()
    const forget = (thread: string) => {
      asks.get(thread)?.abort()
      asks.delete(thread)
      next.delete(thread)
    }
    // The machine's and thread's skills, from the skills extension; none while it's switched off (its method gone).
    const listSkills = async (thread: string): Promise<SkillInfo[]> => {
      if (!superego.extensions().some((e) => e.name === 'skills' && e.on)) return []
      try {
        return await superego.call('skills.list', { thread }) as SkillInfo[]
      } catch (error) {
        // Suggestions without skills are still worth offering: the failure is logged, and they go on without.
        console.error('suggestions: listing skills:', error)
        return []
      }
    }
    // Whether an extension is on for `thread`: on here, and not one it goes without.
    const on = (name: string, thread: ThreadInfo) => superego.extensions().some((e) => e.name === name && e.on) && !thread.without?.includes(name)
    // What another extension knows of the thread, if it's on: best effort, as the suggestions are worth offering without.
    const fromExtension = async <T>(name: string, thread: ThreadInfo, method: string, params: Record<string, unknown>): Promise<T | undefined> => {
      if (!on(name, thread)) return undefined
      try { return await superego.call(method, params as never) as T } catch (error) {
        console.error(`suggestions: ${method} for thread ${thread.id}:`, error)
        return undefined
      }
    }
    // What each thread's profile says of its suggestions (`suggestions`), as its last send found it: none, for a thread
    // whose profile says nothing.
    const profiled = new Map<string, Exclude<ProfileSuggestions, false>>()
    // The thread's state now (`ThreadState`), the commands it may be suggested (its composer's, as its profile allows),
    // and what its profile says of it.
    const contextOf = async (info: ThreadInfo): Promise<Context> => {
      const [git, tree, children, processes, schedules] = await Promise.all([
        gitState(info.cwd),
        fromExtension<{ ahead: number; merged: boolean; removed: boolean } | null>('worktrees', info, 'worktrees.status', { thread: info.id }),
        superego.threads.list().catch((error: unknown) => { console.error('suggestions: listing threads:', error); return [] as ThreadInfo[] }),
        fromExtension<{ name?: string; command: string; kind: string; state: string }[]>('processes', info, 'processes.list', { thread: info.id }),
        fromExtension<{ label: string; next: number | null }[]>('schedules', info, 'schedules.list', { thread: info.id }),
      ])
      const github = info.facts?.github as { prs?: { number: number; state?: string; checks?: string }[] } | undefined
      const state: ThreadState = {
        ...git,
        ...(tree && !tree.removed && !tree.merged && tree.ahead > 0 ? { unmerged: tree.ahead } : {}),
        workers: children.filter((child) => child.parent === info.id && child.status.state === 'working').map((child) => child.title),
        // Tasks only: a server (a dev server) runs on by design, and says nothing about the work being done.
        tasks: (processes ?? []).filter((p) => p.kind === 'task' && ['starting', 'running', 'stopping'].includes(p.state)).map((p) => p.name ?? p.command),
        schedules: (schedules ?? []).filter((s) => s.next !== null).map((s) => `${s.label} in ${minutes(s.next! - Date.now())}`),
        prs: (github?.prs ?? []).slice(0, 3).map((pr) => `#${pr.number} ${pr.state ?? 'open'}${pr.checks && pr.checks !== 'none' ? `, checks ${pr.checks}` : ''}`),
      }
      const { commands: allowed, guidance } = profiled.get(info.id) ?? {}
      // `/archive` and `/clear` both for a thread the sidebar lists, not archived (the composer's own rule).
      const listed = !info.hidden && !info.archived
      return {
        state,
        commands: { archive: listed && allowed?.archive !== false, clear: listed && allowed?.clear !== false, schedule: on('schedules', info) && allowed?.schedule !== false },
        ...(guidance ? { guidance } : {}),
      }
    }
    // A thread's own conversation; not a subagent's.
    const threadOf = (conversationId: number) => {
      const thread = superego.threads.of(conversationId)
      return thread === String(conversationId) ? thread : undefined
    }

    // How a draft might open: asked as it opens (the window keeps the answer a few minutes), never waited on. The same
    // ask (the same folder state, the same peers: a new commit makes another) answered once here for a while: one model
    // call however often a draft opens, and one at a time for an ask already going.
    const answered = new Map<string, { at: number; prompts: Promise<string[]> }>()
    superego.method(OPENING, async ({ cwd: given, profile, title, peers }): Promise<Opened> => {
      const cwd = given.replace(/^~(?=$|\/)/, homedir())
      const [git, commits, tickets] = await Promise.all([gitState(cwd), recentCommits(cwd), openTickets(cwd)])
      // The folder as the user's home-relative path: the model needn't know who they are.
      const { systemPrompt, prompt } = openingRequestOf({ cwd: homely(cwd), ...(profile ? { profile } : {}), ...(title ? { title } : {}) }, { ...git, commits, tickets }, peers ?? [])
      const now = Date.now()
      for (const [key, { at }] of answered) if (now - at > ANSWERED_FOR) answered.delete(key)
      let entry = answered.get(prompt)
      if (!entry) {
        // Only on the Quick model or a light one (`fallback: false`): openers aren't worth the thread's own model's time.
        const prompts = superego.complete({ tier: 'quick', fallback: false, system: systemPrompt, prompt, maxTokens: 200, timeout: 15_000 }).then((reply) => openersOf(reply.text))
        entry = { at: now, prompts }
        answered.set(prompt, entry)
        while (answered.size > ANSWERED_MOST) answered.delete(answered.keys().next().value!)
        // A failure isn't kept: the next open asks again.
        const kept = entry
        prompts.catch(() => { if (answered.get(prompt) === kept) answered.delete(prompt) })
      }
      try {
        return { prompts: await entry.prompts }
      } catch (error) {
        // Expected, and nothing to tell: no Quick or light model here (no_model: the openers aren't worth another), or the
        // model is a test's script (scripted), which a side call would throw off. Any other failure is the window's to say.
        if (error instanceof RpcError && ['no_model', 'scripted'].includes(error.kind)) return { prompts: [] }
        throw error
      }
    }, { params: obj({ cwd: str(), profile: opt(str()), title: opt(str()), peers: opt(arr(obj({ machine: str(), title: str(), answer: opt(str()) }), { maxItems: PEERS })) }) })

    superego.profileKey(PROFILE_KEY, {
      title: 'Prompt suggestions',
      check: profileSuggestionsProblem,
      merge: (base, own) => mergeProfileSuggestions(base as ProfileSuggestions, own as ProfileSuggestions),
      brings: (value) => profileSuggestionsBrings(value as ProfileSuggestions),
    })
    superego.thread({ archived(thread) { profiled.delete(thread.id) } })

    // Given to each thread at each send, but one whose profile turns suggestions off (`suggestions: false`); what its
    // profile says kept for when its run ends.
    const part = defineExtension({
      name: 'suggestions',
      hooks: [hook(GenerationTask, {
        beforeRequest(_request, api) {
          const thread = threadOf(api.conversationId)
          if (thread) forget(thread)
          return undefined
        },
        async afterRun(run, api, context) {
          const thread = threadOf(api.conversationId)
          if (!thread) return undefined
          forget(thread)
          const ask = new AbortController()
          asks.set(thread, ask)
          const page = await api.entries({ maxEntryId: run.last, order: 'descending' }, 40, undefined, context)
          const transcript = transcriptOf([...page.items].reverse().flatMap((entry) => {
            // A user-role message the user didn't write: a notice, or another thread's (a report, a schedule's wake).
            const by = entry.kind === NOTE_ENTRY ? (entry.data as { by?: string } | undefined)?.by ?? 'notice' : (entry.data as { by?: string } | undefined)?.by
            return ((entry.model ?? []) as readonly Message[]).map((message) => by && message.role === 'user' ? { ...message, by } : message)
          }))
          if (!transcript || ask.signal.aborted) return undefined
          // Not awaited: the run ends now, and the suggestions follow when they come (the thread's state gathered, then
          // the model asked). Cut off as the thread moves on, or this extension is torn down.
          void (async () => {
            const [listed, around] = await Promise.all([listSkills(thread), superego.threads.get(thread).then(contextOf)])
            // Moved on, or torn down (the daemon closing) while the state was gathered: nothing to ask.
            if (ask.signal.aborted || superego.signal.aborted) return
            const skills = offeredSkills(listed, transcript)
            const { systemPrompt, prompt } = requestOf(transcript, skills, around)
            const reply = await superego.complete({ thread, tier: 'quick', system: systemPrompt, prompt, maxTokens: 300, timeout: 30_000, signal: ask.signal })
            if (asks.get(thread) !== ask) return
            asks.delete(thread)
            const prompts = suggestionsOf(reply.text, skills.map(({ skill }) => skill), around)
            if (prompts.length) next.set(thread, { prompts })
          })().catch((error: unknown) => {
            if (asks.get(thread) === ask) asks.delete(thread)
            // Expected, and nothing to tell: the thread moved on or we were torn down (cancelled), nothing is signed in
            // (no_model), or its model is a test's script (scripted), which a side call would throw off.
            if (error instanceof RpcError && ['cancelled', 'no_model', 'scripted'].includes(error.kind)) return
            // Torn down mid-way: whatever failed with it, nothing is waiting on these.
            if (superego.signal.aborted) return
            // Else logged: suggestions are a nicety, so a failure is no suggestions in the window, and the thread's own
            // turns say what's wrong with its provider.
            console.error(`suggestions: asking for thread ${thread}'s:`, error)
          })
          return undefined
        },
      })],
    })
    superego.agent(part, { always: false })
    superego.agentParts((thread) => {
      const said = thread.profile?.spec[PROFILE_KEY] as ProfileSuggestions | undefined
      if (said === false) {
        profiled.delete(thread.id)
        forget(thread.id)
        return undefined
      }
      if (said) profiled.set(thread.id, said)
      else profiled.delete(thread.id)
      return [part]
    })
  },
})
