// suggestions, daemon half: when a run answers, a quick side call (`superego.complete`: the Quick model, else a light
// one of the thread's provider) guesses what the user might send next, published for the UI to offer. The machine's skills (the skills extension's `skills.list`) go with the ask, for
// one suggestion to run a skill when it fits. Anything the thread does next takes the suggestions away.
import { defineExtension, GenerationTask, hook } from '@earendil-works/pi-durable'
import { defineDaemonExtension } from '@superego/daemon'
import { NOTE_ENTRY, RpcError } from '@superego/protocol'
import { about, NEXT, type Suggested } from './shared.ts'
import { offeredSkills, requestOf, suggestionsOf, transcriptOf, type Message, type SkillInfo } from './suggest.ts'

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
    // The machine's skills, from the skills extension; none while it's switched off (its method gone).
    const listSkills = async (): Promise<SkillInfo[]> => {
      if (!superego.extensions().some((e) => e.name === 'skills' && e.on)) return []
      try {
        return await superego.call('skills.list') as SkillInfo[]
      } catch (error) {
        // Suggestions without skills are still worth offering: the failure is logged, and they go on without.
        console.error('suggestions: listing skills:', error)
        return []
      }
    }
    // A thread's own conversation; not a subagent's.
    const threadOf = (conversationId: number) => {
      const thread = superego.threads.of(conversationId)
      return thread === String(conversationId) ? thread : undefined
    }

    superego.agent(defineExtension({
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
          const skills = offeredSkills(await listSkills(), transcript)
          const { systemPrompt, prompt } = requestOf(transcript, skills)
          // Not awaited: the run ends now, and the suggestions follow when they come. Cut off as the thread moves on,
          // or this extension is torn down.
          void superego.complete({ thread, tier: 'quick', system: systemPrompt, prompt, maxTokens: 300, timeout: 30_000, signal: ask.signal }).then((reply) => {
            if (asks.get(thread) !== ask) return
            asks.delete(thread)
            const prompts = suggestionsOf(reply.text, skills.map(({ skill }) => skill))
            if (prompts.length) next.set(thread, { prompts })
          }, (error: unknown) => {
            if (asks.get(thread) === ask) asks.delete(thread)
            // Expected, and nothing to tell: the thread moved on or we were torn down (cancelled), nothing is signed in
            // (no_model), or its model is a test's script (scripted), which a side call would throw off.
            if (error instanceof RpcError && ['cancelled', 'no_model', 'scripted'].includes(error.kind)) return
            // Else logged: suggestions are a nicety, so a failure is no suggestions in the window, and the thread's own
            // turns say what's wrong with its provider.
            console.error(`suggestions: asking for thread ${thread}'s:`, error)
          })
          return undefined
        },
      })],
    }))
  },
})
