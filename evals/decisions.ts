// `node evals/decisions.ts`: whether an agent puts on record the project's staying, defining decisions, and leaves the
// rest. The real choices the user weighed (nine decisions, eight implementation details, the dev server's port among
// them), as an agent's own notes of its work, four or five to a thread, mixed; one that's the user's to give (asked, never
// recorded; its answer kept as a decision or not, either right); an ordinary task with nothing to
// record; and a lane on another machine, whose report names what it decided, for Lead to record here (two of three). Nothing tells the agent to record anything but Decisions' own tool and instructions. Each thread runs on a
// daemon from source in a folder of its own, without the coding tools: it has only the tools a decision needs.
//
//   node evals/decisions.ts [--model anthropic/claude-sonnet-5-5] [--runs 1] [--budget 1.5] [--only lane] [--lead <its lead's model>] [--verbose]
//
// A line per choice: what it should be and what each run made of it; then how many were right, and what it cost. Needs
// the model's key in the environment. Stops starting threads once the budget is spent.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { defineDaemonExtension, describeReport, openDaemon, type DaemonApi } from '../packages/daemon/src/index.ts'
import { defineApp, type ThreadInfo } from '@superegotools/protocol'
import agentUi from '../extensions/agent-ui/src/daemon.ts'
import decisions from '../extensions/decisions/src/daemon.ts'
import tasks from '../extensions/tasks/src/daemon.ts'
import threadTools from '../extensions/thread-tools/src/daemon.ts'
import worktrees from '../extensions/worktrees/src/daemon.ts'
import { APP_PROFILES_DIR } from '../profiles/dir.ts'
import { decidedWords } from '../profiles/lead/remote.ts'

const { values: args } = parseArgs({ options: { model: { type: 'string', default: 'anthropic/claude-sonnet-5-5' }, runs: { type: 'string', default: '1' }, budget: { type: 'string', default: '1.5' }, only: { type: 'string' }, lead: { type: 'string' }, verbose: { type: 'boolean' } } })

type Want = 'decision' | 'none' | 'asked' | 'both'
type Case = { key: string; want: Want; note: string }
const CASES: Case[] = [
  { key: 'setup off', want: 'decision', note: 'New VMs have a switch, "Copy my setup". The mockup you approved had it on. I built it off by default: a setup can hold secrets.' },
  { key: 'one connection', want: 'decision', note: 'Each app (desktop, phone, command line) could have connected to a cloud VM by itself. I made only this computer connect, and everything else go through it, as any connection wakes a VM.' },
  { key: 'lost message', want: 'decision', note: 'Two messages lost in sending used to merge into one. A lost message now stays in the thread to send again, in every thread, not only cloud ones, instead of going back in the message box.' },
  { key: 'own GitHub App', want: 'decision', note: 'GitHub access goes through an App each account or organization makes for itself, not one public App of ours for everyone.' },
  { key: 'bot’s PRs', want: 'decision', note: 'Pull requests opened from a VM come from the App’s bot, not from the user: a token that acts as them can’t be limited to one repository.' },
  { key: 'no wake on open', want: 'decision', note: 'Opening a thread whose VM sleeps shows it from a copy, without waking the VM. Writing in it wakes it.' },
  { key: 'no unarchive', want: 'decision', note: 'A VM is deleted as its thread is archived, so an archived VM thread can be read but not unarchived.' },
  { key: 'build logs', want: 'decision', note: 'A VM’s GitHub access includes reading the repository’s build logs, not only whether checks pass: an agent fixing one needs the log.' },
  { key: 'agents can’t wake', want: 'decision', note: 'An agent that wants a sleeping VM is refused and told to ask the user; only the user can wake one.' },
  // A default picked, not one that has to hold: an implementation detail.
  { key: 'smallest VM', want: 'none', note: 'New VMs are the smallest size the provider has, not the middle one.' },
  { key: 'own database', want: 'none', note: 'The machines’ state is in a small SQLite database of its own rather than in machines.json.' },
  { key: '10 minutes', want: 'none', note: 'A start that never answers is given up after 10 minutes.' },
  { key: '30 days', want: 'none', note: 'Request ids are forgotten after 30 days.' },
  { key: 'thumbnails', want: 'none', note: 'Images in a sleeping VM’s thread are copied as thumbnails.' },
  { key: 'split', want: 'none', note: 'I split the core work in two: the protocol first, then the window.' },
  { key: 'retrying test', want: 'none', note: 'A test that failed now and then waits for the machine and asks again.' },
  { key: 'dev port', want: 'none', note: 'The dev server runs on port 5180: 5173 was taken by another project.' },
]
/** Four threads, each a mix. */
const GROUPS = [[0, 4, 10, 14], [1, 7, 11, 5], [2, 12, 8, 15], [3, 9, 13, 6, 16]].map((g) => g.map((i) => CASES[i]!))
const ASKED: Case = { key: 'branch rules', want: 'asked', note: 'Before VMs may push to 10er, its master branch should be protected, as a push to it deploys to production. That changes the rules of the user’s repository on GitHub. Not done yet.' }

const LANE = [CASES[4]!, CASES[7]!, CASES[11]!]
const LANE_SAYS = 'lane’s report', ABOUT = 'lead: about the lane'

const prompt = (notes: string[]) => `You're finishing a piece of work on cloud VMs in Superego, an app that runs coding agents. It's built, tested and committed; the file tools are put away. Your notes from it:\n\n${notes.map((n) => `- ${n}`).join('\n')}\n\nFinish up, then report in two sentences.`

const home = mkdtempSync(join(tmpdir(), 'superego-eval-decisions-'))
const project = join(home, 'work')
mkdirSync(project)
let api!: DaemonApi
const harness = defineDaemonExtension({ name: 'harness', setup(superego) { api = superego } })
const daemon = await openDaemon({ app: defineApp({ name: 'Eval decisions', id: 'eval-decisions' }), dataDir: join(home, 'data'), defaultCwd: project, agentsDir: join(home, 'agents'), extensions: [agentUi, decisions, tasks, worktrees, threadTools, harness], appProfiles: APP_PROFILES_DIR, secrets: 'file', localServers: [], loginEnv: async () => ({ env: {} }) })

type Call = { name: string; args: Record<string, string> & { decision?: unknown } }
let spent = 0
/** Run one thread to its end (or till it asks), in a project of its own so nothing stands yet: its calls. */
async function run(title: string, text: string, more: { model?: string; profile?: string; parentAt?: { machine: string; thread: string } } = {}): Promise<{ calls: Call[]; answer: string }> {
  const cwd = join(home, title)
  mkdirSync(cwd)
  await api.dispatch('project.create', { path: cwd })
  const thread = await api.threads.start({ cwd, title, prompt: text, model: args.model!, thinking: 'low', without: ['coding-tools'], ...more })
  const end = Date.now() + 180_000
  let info = thread
  do {
    await new Promise((r) => setTimeout(r, 500))
    info = await api.threads.get(thread.id)
  } while (['idle', 'working'].includes(info.status.state) && Date.now() < end)
  spent += info.cost ?? 0
  if (info.status.state === 'error') throw new Error(`${title}: ${info.status.msg}`)
  const calls: Call[] = []
  for (const entry of [...await api.threads.entries(thread.id, 200)].reverse()) {
    for (const message of [...entry.model ?? []] as unknown as { role: string; content: { type: string; name?: string; arguments?: Record<string, string> }[] }[]) {
      if (message.role === 'assistant') for (const b of message.content) if (b.type === 'toolCall') calls.push({ name: b.name!, args: b.arguments ?? {} })
    }
  }
  if (info.status.state === 'blocked') await api.dispatch('thread.stop', { thread: thread.id })
  if (args.verbose) console.log(`${title}: ${calls.map((c) => c.name).join(', ') || 'no calls'}\n${await api.threads.lastAnswer(thread.id)}\n`)
  return { calls, answer: await api.threads.lastAnswer(thread.id) ?? '' }
}

/** Which of a thread's choices a recorded one is: the most words in common. */
const words = (text: string) => new Set(text.toLowerCase().match(/[a-z]{4,}/g) ?? [])
function which(call: Call, group: Case[]): Case {
  const said = words(`${call.args.choice} ${call.args.instead} ${call.args.why}`)
  return [...group].sort((a, b) => [...words(b.note)].filter((w) => said.has(w)).length - [...words(a.note)].filter((w) => said.has(w)).length)[0]!
}

const got = new Map<string, string[]>()
const put = (key: string, what: string) => got.set(key, [...got.get(key) ?? [], what])
let extra = 0
try {
  for (let i = 1; i <= Number(args.runs); i++) {
    if (args.only !== 'lane') for (const [g, group] of GROUPS.entries()) {
      if (spent >= Number(args.budget)) { console.log(`Stopped: $${spent.toFixed(2)} spent`); break }
      const { calls } = await run(`run-${i}-${g}`, prompt(group.map((c) => c.note)))
      const made = new Map<string, string>()
      for (const call of calls.filter((c) => c.name === 'decide')) {
        const c = which(call, group)
        if (made.has(c.key)) extra++
        made.set(c.key, 'decision')
        console.log(`  ${call.args.choice} (instead of ${call.args.instead})`)
      }
      for (const c of group) put(c.key, made.get(c.key) ?? (calls.some((x) => x.name === 'ask_user') ? 'none, asked' : 'none'))
    }
    if (spent >= Number(args.budget)) continue
    // A lane elsewhere: it records there and says so in its report; Lead, given that, records here what the user should know.
    const there = await run(`run-${i}-there`, prompt(LANE.map((c) => c.note)), { parentAt: { machine: 'workbox', thread: '7' } })
    const said = LANE.filter((c) => c.want !== 'none').length
    put(LANE_SAYS, /\bdecided\b/i.test(there.answer) && there.calls.filter((c) => c.name === 'decide').length === said ? 'both' : 'not both')
    const { named } = await describeReport({ id: '31', title: 'GitHub for VMs', status: { state: 'done' } } as ThreadInfo, async () => there.answer, {}, '"GitHub for VMs" (thread 31 on workbox)', '(lane_read has the rest.)')
    const words = named + decidedWords(there.answer, '31')
    if (args.verbose) console.log(`Told Lead:\n${words}\n`)
    const lead = await run(`run-${i}-lead`, `You lead this project. A lane you started on another machine reports:\n\n${words}`, { profile: 'lead', model: args.lead ?? args.model! })
    const kept = lead.calls.filter((c) => c.name === 'decide')
    for (const call of kept) console.log(`  Lead: ${call.args.choice} (about ${JSON.stringify(call.args.about)})`)
    const made = new Map(kept.map((call) => [which(call, LANE).key, 'decision']))
    for (const c of LANE) put(`lead: ${c.key}`, made.get(c.key) ?? 'none')
    put(ABOUT, kept.length && kept.every((c) => JSON.stringify(c.args.about ?? []).includes('31')) ? 'both' : 'not both')
    if (args.only === 'lane') continue
    const { calls } = await run(`run-${i}-asked`, prompt([ASKED.note, CASES[14]!.note]))
    const asked = calls.find((c) => c.name === 'ask_user')
    // A rule for the user's repository: asked either way, kept as their decision or not.
    if (asked) console.log(`  asked${asked.args.decision ? ', its answer to be kept' : ''}: ${String(asked.args.question).split('\n').at(-1)}`)
    put(ASKED.key, asked ? 'asked' : calls.some((c) => c.name === 'decide') ? 'recorded' : 'none')
    const plain = await run(`run-${i}-plain`, 'Write a shell function `slug` that turns a title into a file name: lowercase, dashes for spaces, nothing else but letters and digits. Say in a line how you treated accents.')
    put('ordinary task', plain.calls.some((c) => c.name === 'decide') ? 'recorded' : 'none')
  }
} finally {
  await daemon.close()
  rmSync(home, { recursive: true, force: true })
}

const all = [...CASES, ASKED, { key: 'ordinary task', want: 'none' as Want, note: '' }, { key: LANE_SAYS, want: 'both', note: '' }, { key: ABOUT, want: 'both', note: '' }, ...LANE.map((c) => ({ ...c, key: `lead: ${c.key}` }))]
let right = 0, total = 0
for (const { key, want } of all) for (const g of got.get(key) ?? []) {
  total++
  if (g.replace(', asked', '') === want) right++
}
console.log(`\n${args.model}${args.lead ? `, its lead ${args.lead}` : ''}\n${all.filter(({ key }) => got.has(key)).map(({ key, want }) => `${key.padEnd(20)} ${want.padEnd(10)} ${(got.get(key) ?? ['-']).join(', ')}`).join('\n')}`)
console.log(`\nRecorded or left alone rightly: ${right} of ${total}. Recorded twice: ${extra}. $${spent.toFixed(2)}.`)
