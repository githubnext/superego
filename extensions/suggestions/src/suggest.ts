// Asking a model what the user might send next: the end of the conversation in, the moment it's at and a few short
// messages out, often none. One of them may run a skill (`$commit`), picked from the machine's skills the model is told
// about, or a composer command the thread has and its profile allows (`/archive`, `/clear`, `/schedule in 10m …`). The
// thread's state goes with it (its git work, workers, tasks, schedules, pull requests), and so does what its profile
// says of it (`guidance`); `/archive` and `/clear` are never offered while work isn't landed. Tuned on real transcripts
// with eval/ (see its README).
import { ARCHIVE, CLEAR, type Suggestion } from './shared.ts'

/**
 * A message of the conversation as the daemon has it; `by`: who sent a user-role one when it wasn't the user (a notice,
 * another thread's report, a schedule's wake).
 */
export type Message = {
  role: string
  content: string | { type: string; text?: string; name?: string; arguments?: Record<string, unknown> }[]
  by?: string
}

/** A skill as the skills extension lists it (`skills.list`); `manual`: only when asked for by name. */
export type SkillInfo = { name: string; description: string; manual?: boolean }

/** What the thread has going and how its work stands now, as the daemon found it: each part absent when unknown. */
export type ThreadState = {
  /** Its folder's branch, when it's in a git repository: then `uncommitted` and `unpushed` are known. */
  branch?: string
  /** Files changed and not committed, untracked ones too. */
  uncommitted?: number
  /** Commits its branch's upstream hasn't. */
  unpushed?: number
  /** For a worktree of its own: commits the main branch hasn't, not merged anywhere. */
  unmerged?: number
  /** Its child threads working now, by title. */
  workers?: string[]
  /** Its task processes running now (not servers), by name. */
  tasks?: string[]
  /** Its schedules to come: what each says, and when ("in 12m"). */
  schedules?: string[]
  /** Its pull requests, each in a few words ("#412 open, checks pending"). */
  prs?: string[]
}

/**
 * The composer's commands a suggestion may be for this thread: ones it has (`/archive` and `/clear`: one the sidebar
 * lists, not archived; `/schedule`: schedules on) and its profile allows.
 */
export type Commands = { archive: boolean; clear: boolean; schedule: boolean }

/**
 * What goes with the conversation: the thread's state, the commands it may be suggested, and what its profile says
 * of the kind of thread it is (`guidance`).
 */
export type Context = { state?: ThreadState; commands: Commands; guidance?: string }

/** The command a finished thread is suggested: `/archive`, else `/clear` (start over for what's next), else none. */
export const finishOf = (commands: Commands) => commands.archive ? ARCHIVE : commands.clear ? CLEAR : undefined

/** Whether the thread holds work not yet landed: uncommitted, unpushed or unmerged. Never archived from a suggestion. */
export const unlanded = (state: ThreadState | undefined) => Boolean(state && ((state.uncommitted ?? 0) + (state.unpushed ?? 0) + (state.unmerged ?? 0) > 0))

/** The thread's state in a line, as the model reads it; none when nothing is known. */
export function stateLine(state: ThreadState | undefined): string | undefined {
  if (!state) return undefined
  const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`
  const parts: string[] = []
  if (state.uncommitted) parts.push(`${n(state.uncommitted, 'file')} changed, not committed`)
  if (state.unpushed) parts.push(`${n(state.unpushed, 'commit')} not pushed`)
  if (state.unmerged) parts.push(`${n(state.unmerged, 'commit')} on its branch not merged`)
  if (state.branch !== undefined && !unlanded(state)) parts.push('all work committed and pushed')
  for (const title of state.workers ?? []) parts.push(`worker "${title}" working`)
  for (const name of state.tasks ?? []) parts.push(`task "${name}" running`)
  for (const schedule of state.schedules ?? []) parts.push(`scheduled: ${schedule}`)
  for (const pr of state.prs ?? []) parts.push(`PR ${pr}`)
  return parts.length ? parts.join('; ') : undefined
}

/** The instructions: what to suggest in each moment, with the commands this thread has and the skills it may run. */
export function systemOf({ commands, guidance }: Context, skills: { line: string }[] = []): string {
  const skilled = skills.length > 0
  const finish = finishOf(commands)
  return `You guess the next message a user will send to their coding agent, to offer it as a one-click reply.
You get the end of their conversation, and the thread's state now when it's known. The last Agent message is what the user is looking at.${guidance ? `

About this thread: ${guidance.trim()}` : ''}

First name the moment, by the agent's last message and the state, the first of these that fits:
- "needs-user": it needs something no one could guess for the user: a paste, a code, what they see on screen, whether it works for them, what to work on, their own call on open-ended design questions. No suggestions. A plain question about them that a word answers ("Do you have an account?", "Is Postgres OK?") is "asked", not this.
- "asked": it asks the user a question or offers choices that a short answer settles. Suggest answers, never the question itself. A yes/no question, or "say go", gets one: the answer it leans to ("Yes, push it", "Go"). Choices it names get one each, at most 3; add none it didn't name. Several questions get one answer to them all ("Yes, and Postgres is fine").${skilled ? ' When the answer is to commit, push or ship and a skill below does it, answer with the skill ("$ship").' : ''}
- "busy": it, or a worker, task, lane or check it set going, is on what comes next: a worker or task running, CI it watches, a page that opens by itself, "I'll check again in 25 minutes", "I'll merge once green", "I'll report back". No suggestions: never what it already said it will do, not even as "Ok, do that" or "Wait for it, then…".
- "unshipped": its work is done but not committed, pushed or merged: the state says so (even when the agent sounds finished), or the agent does. Suggest one message that does it all: ${skilled ? 'the skill below that does it, alone ("$ship", "$commit"), rather than words; else ' : ''}"Commit it and push both".${commands.schedule ? `
- "outside": something it doesn't watch is still running (a deploy, CI, a build): nothing scheduled for it, no "I'll check". Suggest one "/schedule in 10m check the deploy", with the time it said.` : ''}
- "finished": the job the user gave is done and nothing is left: the state shows nothing uncommitted or unpushed, nothing running, or the agent offers to archive. Not a question just answered, nor a step of longer work. ${finish === ARCHIVE ? 'Suggest "/archive".' : finish === CLEAR ? 'Suggest "/clear": the user starts over in a fresh thread like this one for what comes next.' : 'No suggestions.'}
- "other": a status update, an answer, or an agreement settled ("Thanks, then we're agreed"). Usually no suggestions; one only when the next step is plain.

The state, when given, is how things stand now: trust it over the conversation. With anything uncommitted, unpushed or unmerged the job isn't finished${finish ? `, so never "${finish}"` : ''}. A worker or task running means busy, unless the agent asks something.

Each suggestion is the user's own words, short, 1 to 6 words when it can be: "Push it", "Yes, delete them", "Fix that too". No acknowledgements ("Ok", "Looks good", "Thanks"), no reasons, no placeholders, no ids or paths unless needed. Each leads somewhere different: never two ways of saying yes.

Examples, by the agent's last words:
- "Want me to start on it?" → {"moment": "asked", "suggestions": ["Yes, start it"]}
- "Should I fix that too, or push as-is?" → {"moment": "asked", "suggestions": ["Fix that too", "Push as-is"]}${skilled ? `
- "It's on main, not pushed. Should I push it?" → {"moment": "asked", "suggestions": ["$ship"]}` : ''}
- "Two questions: do you have a Stripe account? Is Postgres OK, or another database?" → {"moment": "asked", "suggestions": ["Yes, and Postgres is fine"]}
- "Hi! What are we working on?" → {"moment": "needs-user", "suggestions": []}
- "It may stay blank if the server isn't reachable. Tell me if it does." → {"moment": "needs-user", "suggestions": []}
- "A worker is drawing it now. The page will open by itself when it's ready." → {"moment": "busy", "suggestions": []}
- "Committed as 3f2a1b0. It isn't pushed yet." → {"moment": "unshipped", "suggestions": ["${skilled ? '$ship' : 'Push it'}"]}${commands.schedule ? `
- "The migration is running on staging and takes about 30 minutes." → {"moment": "outside", "suggestions": ["/schedule in 30m check the migration"]}` : ''}
- "Installed, with no errors." (state: 2 files changed, not committed) → {"moment": "unshipped", "suggestions": ["${skilled ? '$commit' : 'Commit it'}"]}
- "Merged and pushed, and the worktree is cleaned up." (state: all work committed and pushed) → {"moment": "finished", "suggestions": [${finish ? `"${finish}"` : ''}]}

Reply with JSON only: {"moment": "...", "suggestions": ["..."]}${skilled ? `

The user can also run a skill, instructions the agent follows for a kind of task: $ and its name, as "$commit" or "$ship". At most one message may run one, only one of these, and only when it clearly is the next step:
${skills.map(({ line }) => line).join('\n')}` : ''}`
}


/** How much of the prompt the skills may take, in characters, and how many there may be at most. */
export const SKILLS_BUDGET = 2_000
export const SKILLS_MAX = 30
/** A skill's description as the model reads it: its first sentence, cut to this. */
const DESCRIPTION = 90

/** A description in a line: its first sentence, whitespace collapsed, cut at a word to `DESCRIPTION` characters. */
export function brief(description: string): string {
  const flat = description.replace(/\s+/g, ' ').trim()
  const sentence = /^.*?[.!?](?=\s|$)/.exec(flat)?.[0] ?? flat
  if (sentence.length <= DESCRIPTION) return sentence
  return `${sentence.slice(0, DESCRIPTION).replace(/\s+\S*$/, '')}…`
}

/**
 * The skills to tell the model about, each as `name: description`, within `SKILLS_BUDGET` characters and `SKILLS_MAX`
 * skills. Those only asked for by name are left out. When they don't all fit, the ones the conversation brings up go
 * first: named in it, then by how many of their description's words it uses (a word's stem), then the shorter.
 */
export function offeredSkills(skills: SkillInfo[], transcript: string): { skill: SkillInfo; line: string }[] {
  const all = skills.filter((skill) => !skill.manual).map((skill) => ({ skill, line: `${skill.name}: ${brief(skill.description)}` }))
  const size = (list: { line: string }[]) => list.reduce((sum, { line }) => sum + line.length + 1, 0)
  if (all.length <= SKILLS_MAX && size(all) <= SKILLS_BUDGET) return all
  const said = stems(transcript.replace(/^(User|Agent): /gm, ''))
  const score = ({ skill }: { skill: SkillInfo }) =>
    (new RegExp(`(?<![\\w-])${skill.name.replace(/[.]/g, '\\.')}(?![\\w-])`, 'i').test(transcript) ? 100 : 0) + [...stems(skill.description)].filter((w) => said.has(w)).length
  const ranked = all.map((offer) => ({ offer, score: score(offer) })).sort((a, b) => b.score - a.score || a.offer.line.length - b.offer.line.length)
  const kept: typeof all = []
  let used = 0
  for (const { offer } of ranked) {
    if (kept.length === SKILLS_MAX) break
    if (used + offer.line.length + 1 > SKILLS_BUDGET) continue
    kept.push(offer)
    used += offer.line.length + 1
  }
  return kept
}

/** Words too common to tell skills apart. */
const COMMON = new Set(['user', 'agent', 'when', 'with', 'from', 'this', 'that', 'them', 'they', 'your', 'into', 'about', 'asks', 'asked', 'using', 'should', 'skill', 'used', 'have', 'what', 'like', 'also', 'other', 'only', 'more', 'then', 'their', 'there', 'want', 'need', 'make'])
/** A word as ranking compares it: its first five letters, enough to match "commit" with "committed". */
const stem = (word: string) => word.toLowerCase().slice(0, 5)
/** The telling words of a text, as stems. */
const stems = (text: string) => new Set((text.toLowerCase().match(/[a-z][a-z-]{3,}/g) ?? []).filter((w) => !COMMON.has(w)).map(stem))

/** What the model is asked: the instructions, with the skills it may suggest, and the conversation with the thread's state. */
export function requestOf(transcript: string, skills: { line: string }[], context: Context): { systemPrompt: string; prompt: string } {
  const state = stateLine(context.state)
  return {
    systemPrompt: systemOf(context, skills),
    prompt: `<conversation>\n${transcript}\n</conversation>\n${state ? `\nState now: ${state}.\n` : ''}\nThe moment, and the user's likely next messages, as JSON:`,
  }
}

/** A user's message as the model reads it: a skill's instructions left as its `$name`, an attachment as its name. */
const said = (text: string) => text
  .replace(/\n?<skill name="[^"]*"[^>]*>[\s\S]*?<\/skill>/g, '')
  .replace(/<attachment name="([^"]*)"[^>]*\/>/g, '[attached $1]')
  .trim()

/** What a tool call did, in a few words: its name, and its title or label when it has one. */
const stepOf = (call: { name?: string; arguments?: Record<string, unknown> }) => {
  const args = call.arguments ?? {}
  const what = [args.title, args.label, args.when, args.name].find((v): v is string => typeof v === 'string' && v.length > 0)
  return what ? `${call.name} "${what.slice(0, 60)}"` : call.name ?? 'tool'
}

/**
 * The conversation's text as a model reads it: who said what, at most `limit` characters from the end. Tool calls
 * are left out but for the last turn's, named in a line before its answer (a worker started, a check scheduled):
 * what the agent has set going. A message the user didn't write (a notice, a report) says so.
 */
export function transcriptOf(messages: Message[], limit = 12_000): string {
  const lines: string[] = []
  let steps: string[] = []
  for (const message of messages) {
    if (message.role === 'user' && !message.by) steps = []
    if (message.role === 'assistant' && typeof message.content !== 'string') {
      for (const block of message.content) if (block.type === 'toolCall') steps.push(stepOf(block))
    }
    if (message.role !== 'user' && message.role !== 'assistant') continue
    const text = (typeof message.content === 'string' ? message.content : message.content.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n')).trim()
    if (!text) continue
    if (message.role === 'assistant') lines.push(`Agent: ${text}`)
    else if (message.by) lines.push(`Notice (${message.by}, not the user): ${text.slice(0, 600)}`)
    else lines.push(`User: ${said(text)}`)
  }
  if (steps.length && lines.at(-1)?.startsWith('Agent: ')) lines.splice(-1, 0, `(Agent's steps this turn: ${counted(steps).join(', ')})`)
  const all = lines.join('\n\n')
  return all.length > limit ? `…${all.slice(-limit)}` : all
}

/** Steps in order, a repeated one once with its count: "bash ×4". */
function counted(steps: string[]): string[] {
  const counts = new Map<string, number>()
  for (const step of steps) counts.set(step, (counts.get(step) ?? 0) + 1)
  return [...counts].map(([step, n]) => n > 1 ? `${step} ×${n}` : step)
}

/** A suggestion that only acknowledges: nothing the agent can act on. */
const THANKS = /^(?:ok(?:ay)?|sure|great|nice|cool|thanks?(?: you)?|looks good|sounds good|good|perfect)(?:[,!. ]+(?:thanks?|thank you))?[.!]*$/i

/** The moments in which nothing is offered: the agent is on it, or only the user can say. */
const QUIET = new Set(['busy', 'needs-user'])

/**
 * The messages in a model's reply: its JSON (in a code fence, even), `{ moment, suggestions }` or a bare array of
 * strings, short and distinct; none for a quiet moment, `finish` (the command a finished thread is offered, if any)
 * first for a finished one. Else none.
 */
export const promptsOf = (reply: string, finish?: string): string[] => replyOf(reply, finish).prompts

/** A model's reply read: the moment it named, if it did, and its messages (as `promptsOf`). */
function replyOf(reply: string, finish: string | undefined): { moment?: string; prompts: string[] } {
  const clean = (list: unknown[]) => [...new Set(list.filter((p): p is string => typeof p === 'string').map((p) => p.trim()).filter((p) => p && p.length <= 120))]
  const object = /\{[\s\S]*\}/.exec(reply)?.[0]
  if (object) {
    try {
      const { moment, suggestions } = JSON.parse(object) as { moment?: unknown; suggestions?: unknown }
      if (Array.isArray(suggestions)) {
        const named = typeof moment === 'string' ? moment : undefined
        if (named && QUIET.has(named)) return { moment: named, prompts: [] }
        const prompts = clean(suggestions).filter((p) => !THANKS.test(p))
        return { ...(named ? { moment: named } : {}), prompts: named === 'finished' && finish && !prompts.includes(finish) ? [finish, ...prompts] : prompts }
      }
    } catch { /* not JSON: an array may be */ }
  }
  for (const [json] of [...reply.matchAll(/\[[^[\]]*\]/g)].reverse()) {
    try {
      const list = JSON.parse(json) as unknown
      if (Array.isArray(list)) return { prompts: clean(list) }
    } catch { /* not JSON: an earlier one may be */ }
  }
  return { prompts: [] }
}

/** `/schedule <when> <what>`: the schedules extension's command, with something to schedule. */
const SCHEDULE = /^\/schedule\s+\S/

/**
 * The suggestions in a model's reply, at most three. One that opens by naming a skill (`$name`, `/skill:name` or
 * `/name`) runs it, written `$name` as the composer sends it; only the first that names one of `skills` stays, and
 * one naming any other is dropped. The composer's commands stay only where the thread may be suggested them
 * (`context.commands`), and `/archive` and `/clear` never while it holds work not landed (`unlanded`), whatever the
 * model says: a thread it calls finished then gets the skill that lands the work first (`$commit` for what isn't
 * committed, else `$ship`), when there's one.
 */
export function suggestionsOf(reply: string, skills: SkillInfo[], { state, commands }: Context): Suggestion[] {
  const byName = new Map(skills.map((skill) => [skill.name, skill]))
  const out: Suggestion[] = []
  let ranSkill = false
  const { moment, prompts } = replyOf(reply, finishOf(commands))
  const landing = moment === 'finished' && unlanded(state) ? (state?.uncommitted ? ['commit', 'ship'] : ['ship']).find((name) => byName.has(name)) : undefined
  for (const prompt of landing ? [`$${landing}`, ...prompts] : prompts) {
    if (prompt === ARCHIVE || prompt === CLEAR) { if (commands[prompt === ARCHIVE ? 'archive' : 'clear'] && !unlanded(state)) out.push({ text: prompt }); continue }
    if (SCHEDULE.test(prompt)) { if (commands.schedule) out.push({ text: prompt }); continue }
    const named = /^(?:\$|\/skill:|\/)(\w[\w.-]*?)\.*(?=\s|$)(.*)$/s.exec(prompt)
    if (!named) { out.push({ text: prompt }); continue }
    const skill = byName.get(named[1]!)
    if (!skill || ranSkill) continue
    ranSkill = true
    out.push({ text: `$${skill.name}${named[2]!}`, skill: { name: skill.name, description: skill.description.replace(/\s+/g, ' ').trim() } })
  }
  return [...new Map(out.map((s) => [s.text, s])).values()].slice(0, 3)
}
