// The Superego agent against a real daemon: one hidden thread per machine, its agent chosen for it alone, kept across restarts, and
// cleared rather than archived; the work it hands to threads of their own, the settings it changes itself, and what it
// does for an outside agent.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished } from 'vitest'
import { defineExtension, defineTask, defineTool, type ConversationView } from '@earendil-works/pi-durable'
import { callTool, say, testDaemon, type TestDaemon, type Turn } from '@superegotools/sdk/testing'
import { defineAction, defineDaemonExtension, openDaemon, type DaemonExtension } from '@superegotools/daemon'
import { defineApp, obj, opt, RpcPeer, str } from '@superegotools/protocol'
import type { ModelCatalog, SettingsSnapshot, ThreadInfo } from '@superegotools/protocol'
import processes from '@superegotools/processes/daemon'
import threadTools from '@superegotools/thread-tools/daemon'
import { threadReports } from '@superegotools/thread-reports/daemon'
import { superegoAgent } from '../src/daemon.ts'

const NAME = 'Superego test'
let daemon: TestDaemon | undefined
afterEach(async () => { await daemon?.close(); daemon = undefined })

const open = async (model: Turn[] = [], more: DaemonExtension[] = []) => daemon = await testDaemon({ extensions: [superegoAgent(), ...more], model })
/** The agent's thread, as the window finds it: none until it's first asked for. */
const agentOf = async (d: TestDaemon) => (await d.call<ThreadInfo[]>('thread.list', { hidden: true })).find((t) => t.owner === 'superego-agent')
const threads = (d: TestDaemon) => d.call<ThreadInfo[]>('thread.list', {})
const entries = async (d: TestDaemon, id: string) => (await d.call<{ value: ConversationView }>('thread.watch', { thread: id })).value.entries
const toolsOf = async (d: TestDaemon, id: string) =>
  ((await entries(d, id)).find((e) => e.kind === 'pi.system')!.model![0] as { toolsAdded: { name: string }[] }).toolsAdded.map((t) => t.name).sort()
/** Its tool results, in order. */
const results = async (d: TestDaemon, id: string) => (await entries(d, id))
  .filter((e) => (e.model?.[0] as { role?: string } | undefined)?.role === 'toolResult').map((e) => e.model![0] as { isError: boolean; content: { text: string }[] })
/** Ask the agent as an outside agent would (`superego mcp`), and wait until it has answered `count` tool calls in all. */
const askOutside = async (d: TestDaemon, prompt: string, count: number) => {
  const thread = await d.call<ThreadInfo>('action.run', { id: 'superego-agent.ask', params: { prompt }, exposure: 'outside' })
  await d.until(async () => (await results(d, thread.id)).length === count, `the agent to answer ${count} calls`)
  return d.idle(thread.id)
}

it("keeps its own agent as one hidden thread per machine, in its data folder, knowing Superego, changing only its setup", async () => {
  const d = await open([say('Machines are added in Settings.'), say('Hi.')])
  const thread = await d.call<ThreadInfo>('superego-agent.ask', {})
  expect(thread).toMatchObject({ facts: { 'superego-agent': true }, hidden: true, cwd: d.dataDir, title: NAME })
  await d.send(thread.id, 'help me add a machine')
  // The same thread again, not another; and in no list.
  expect((await d.call<ThreadInfo>('superego-agent.ask', {})).id).toBe(thread.id)
  expect(await threads(d)).toEqual([])
  expect(await d.call('thread.list', { archived: true })).toEqual([])
  expect((await d.call<{ value: ThreadInfo[] }>('threads.watch', {})).value).toEqual([])
  // Never archived.
  await expect(d.call('thread.archive', { thread: thread.id })).rejects.toMatchObject({ kind: 'invalid' })
  const transcript = await d.transcript(thread.id)
  expect(transcript).toContain(`You are ${NAME}'s own agent`)
  expect(transcript).toContain('What you change yourself is setup')
  // The optional extensions it tells of are this machine's (here, the core's own agent parts and the agent).
  const optional = /optional extensions it does without: ([^\\]*)/.exec(transcript)![1]!.split(', ')
  expect(optional).toEqual(expect.arrayContaining(['coding-tools', 'superego-agent']))
  expect(optional).not.toContain('browser')
  // No extension here keeps keys in the data folder but the core: the prompt names no other's files.
  expect(transcript).toContain('auth.json, secrets.json, secrets.key hold sign-ins and keys')
  expect(transcript).not.toContain('mcp-servers.json')
  // Tools that read, and thread_start; settings and machines it changes itself; nothing that writes files or runs commands.
  const tools = await toolsOf(d, thread.id)
  expect(tools).toEqual(['load_extension', 'ls', 'pane_act', 'pane_list', 'pane_open', 'pane_read', 'read', 'superego_actions', 'superego_machines', 'superego_profiles', 'superego_set_setting', 'superego_settings', 'thread_list', 'thread_read', 'thread_start'])
  for (const tool of ['write', 'edit', 'bash', 'superego_run', 'thread_send']) expect(tools).not.toContain(tool)
  // Other threads don't get its tools or prompt, and don't see it.
  const plain = await d.thread('hi')
  expect((await threads(d)).map((t) => t.id)).toEqual([plain.id])
  const other = await d.transcript(plain.id)
  expect(other).not.toContain('superego_settings')
  expect(other).not.toContain(`You are ${NAME}'s own agent`)
  // Kept across restarts.
  const again = daemon = await d.restart()
  expect((await again.call<ThreadInfo>('superego-agent.ask', {})).id).toBe(thread.id)
  expect((await agentOf(again))!.id).toBe(thread.id)
})

it("takes over Ego's thread from before 5.75, as it was", async () => {
  // Ego's: a hidden thread it owned, its state set (the fact windows found it by).
  const ego = defineDaemonExtension({
    name: 'ego',
    setup(superego) {
      const state = superego.state<true>()
      superego.action(defineAction({
        id: 'ego.ask', title: 'Ask', runs: 'machine', params: obj({}),
        async run() { const made = await superego.threads.start({ cwd: superego.dataDir, title: NAME, hidden: true }); await state.set(made.id, true); return made.id },
      }))
    },
  })
  const dataDir = await mkdtemp(join(tmpdir(), 'superego-agent-renamed-'))
  const before = await testDaemon({ extensions: [ego], dataDir })
  const id = await before.call<string>('ego.ask', {})
  await before.close()
  const d = daemon = await testDaemon({ extensions: [superegoAgent()], model: [say('Again.')], dataDir })
  onTestFinished(() => rm(dataDir, { recursive: true, force: true }))
  const thread = await d.call<ThreadInfo>('superego-agent.ask', {})
  expect(thread).toMatchObject({ id, owner: 'superego-agent', facts: { 'superego-agent': true } })
  // It runs as the agent's.
  await d.send(thread.id, 'what is a profile?')
  expect(await d.transcript(thread.id)).toContain(`You are ${NAME}'s own agent`)
})

it('clears its thread: the same thread, starting empty again', async () => {
  const d = await open([say('A profile is…'), say('Again.')])
  expect(await agentOf(d)).toBeUndefined()
  const thread = await d.call<ThreadInfo>('superego-agent.ask', {})
  await d.send(thread.id, 'what is a profile?')
  const ended: string[] = []
  d.peer.on('watch.end', (params: { sub: string; reason: string }) => { ended.push(`${params.sub}:${params.reason}`) })
  const watched = await d.call<{ sub: string; value: ConversationView }>('thread.watch', { thread: thread.id })
  expect(watched.value.entries.length).toBeGreaterThan(0)
  expect((await d.call<ThreadInfo>('superego-agent.clear', {})).id).toBe(thread.id)
  // Windows watching it are told to watch again; then it's empty, with nothing earlier to page back to.
  await d.until(() => ended.includes(`${watched.sub}:stopped`))
  const { value } = await d.call<{ value: ConversationView }>('thread.watch', { thread: thread.id })
  expect(value.entries).toEqual([])
  expect(value.before).toBeUndefined()
  expect(await d.call('thread.history', { thread: thread.id, before: watched.value.entries.at(-1)!.id as number + 1000 })).toEqual({ entries: [], more: false })
  expect((await d.call<ThreadInfo>('superego-agent.ask', {})).id).toBe(thread.id)
  // It goes on from there.
  await d.send(thread.id, 'again')
  const after = await d.transcript(thread.id)
  expect(after).toContain('again')
  expect(after).not.toContain('what is a profile?')
})

it('is told which extension runs a command before it has loaded it, and runs one once it has', async () => {
  const d = daemon = await testDaemon({
    onRequest: true, extensions: [superegoAgent(), processes],
    model: [callTool('load_extension', { name: 'processes' }), callTool('process_start', { command: 'echo from-a-$((40 + 2))', kind: 'task', wait: 20 }), say('Looked.')],
  })
  const thread = await d.call<ThreadInfo>('superego-agent.ask', {})
  await d.send(thread.id, 'what does echo say?')
  const system = (await entries(d, thread.id)).filter((e) => e.kind === 'pi.system').map((e) => e.model![0] as { sections?: Record<string, string>; toolsAdded?: { name: string }[] })
  const names = (tools: { name: string }[] | undefined) => (tools ?? []).map((t) => t.name)
  // Before: named by its prompt and the list, none of its tools. No browser here, so none is told of.
  expect(system[0]!.sections!.instructions).toContain('- A command: `processes`')
  expect(system[0]!.sections!.instructions).not.toContain('- A web page')
  expect(system[0]!.sections!.extensions_to_load).toContain('- processes:')
  expect(names(system[0]!.toolsAdded)).not.toContain('process_start')
  // After: its tools, and still none of the coding tools.
  expect((await results(d, thread.id)).at(-1)).toMatchObject({ isError: false, content: [{ text: expect.stringContaining('from-a-42') }] })
  const later = system.slice(1).flatMap((s) => names(s.toolsAdded))
  expect(later).toContain('process_start')
  expect(later).not.toContain('bash')
})

it('takes no messages while switched off: its thread is never run as an ordinary one', async () => {
  const d = await open()
  expect(d.extensions.map((e) => e.name)).toContain('superego-agent')
  const thread = await d.call<ThreadInfo>('superego-agent.ask', {})
  await d.call('settings.set', { key: 'extensions.superego-agent', value: false })
  await d.until(() => !d.extensions.some((e) => e.name === 'superego-agent'))
  await expect(d.call('thread.send', { thread: thread.id, text: 'hi' })).rejects.toMatchObject({ kind: 'invalid' })
})

it("runs as itself whatever the user's default profile says: none of its prompt, tools or without", async () => {
  daemon = await testDaemon({
    extensions: [superegoAgent()], model: [say('Hi.')],
    profile: {
      'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ prompt: 'Answer in haiku.', extensions: ['./tool.ts'], without: ['superego-agent'] })\n`,
      'tool.ts': `import { defineExtension, defineTool } from 'superego'
export default defineExtension({ name: 'haiku', tools: [defineTool({ name: 'haiku_tool', description: 'x', parameters: { type: 'object', properties: {} }, execute: async () => ({ content: [] }) })] })
`,
    },
  })
  const thread = await daemon.call<ThreadInfo>('superego-agent.ask', {})
  expect(thread.profile).toBeUndefined()
  expect(thread.without ?? []).not.toContain('superego-agent')
  expect(thread.facts).toEqual({ 'superego-agent': true })
  await daemon.send(thread.id, 'hi')
  const transcript = await daemon.transcript(thread.id)
  expect(transcript).toContain(`You are ${NAME}'s own agent`)
  expect(transcript).not.toContain('Answer in haiku.')
  for (const tool of ['write', 'edit', 'bash', 'haiku_tool']) expect(await toolsOf(daemon, thread.id)).not.toContain(tool)
  // An ordinary thread still has the profile, and goes without the agent as it says.
  const plain = await daemon.thread()
  expect(plain.profile).toMatchObject({ name: 'default' })
  expect(plain.without).toContain('superego-agent')
})

it('finds its thread again when switched on after starting off, instead of making another', async () => {
  const d = await open()
  const thread = await d.call<ThreadInfo>('superego-agent.ask', {})
  expect(thread.owner).toBe('superego-agent')
  await d.call('settings.set', { key: 'extensions.superego-agent', value: false })
  const again = daemon = await d.restart()
  expect(again.extensions.map((e) => e.name)).not.toContain('superego-agent')
  await again.call('settings.set', { key: 'extensions.superego-agent', value: true })
  await again.until(() => again.extensions.some((e) => e.name === 'superego-agent'))
  expect((await again.call<ThreadInfo>('superego-agent.ask', {})).id).toBe(thread.id)
  expect((await again.call<{ value: ThreadInfo[] }>('threads.watch', { hidden: true })).value.map((t) => t.id)).toEqual([thread.id])
})

it("isn't archived by another thread's thread_archive either", async () => {
  const d = await open([], [threadTools])
  const thread = await d.call<ThreadInfo>('superego-agent.ask', {})
  const again = daemon = await d.restart({ model: [callTool('thread_archive', { thread: thread.id }), say('Done.')] })
  const other = await again.thread('tidy up')
  expect(await again.transcript(other.id)).toContain(`${NAME} isn't archived`)
  expect((await agentOf(again))!.archived).toBeUndefined()
})

it('hands work to a thread of its own, top-level in its project, and hears back from it when it finishes', async () => {
  // Its folders are relative to its own, the data folder. The agent and the thread run at once: either may take either answer.
  const d = await open([
    callTool('thread_start', { prompt: 'Turn on web access', title: 'Web', cwd: 'project' }), say('zz-one'), say('zz-two'), say('zz-relayed'),
  ], [threadReports({ quietMs: 50, maxMs: 200 })])
  const project = join(d.dataDir, 'project')
  await mkdir(project)
  const thread = await d.call<ThreadInfo>('superego-agent.ask', {})
  await d.send(thread.id, 'turn on web access')
  const [started] = await threads(d)
  expect(started).toMatchObject({ title: 'Web', cwd: project, project: { root: project } })
  expect(await d.transcript(thread.id)).toContain(`Started [Web](thread:${started!.id})`)
  // Its report comes to the agent, which answers it.
  await d.until(async () => (await d.transcript(thread.id)).includes('zz-relayed'), 'the agent to answer the report')
  expect(await d.transcript(thread.id)).toMatch(new RegExp(`From \\[Web\\]\\(thread:${started!.id}\\):\\\\n\\\\nFinished\\.\\\\n\\\\nzz-(one|two)`))
  // The agent's child, yet top-level: listed where the agent isn't, so the sidebar has no parent to put it under.
  const listed = await threads(d)
  expect(listed.map((t) => t.id)).toEqual([started!.id])
  expect(listed[0]!.parent).toBe(thread.id)
  // Not quiet: the agent, in no list, speaks only when asked, so the thread's own notice tells the user it's done.
  expect(listed[0]!.quiet).toBeUndefined()
  // What it's told: started by the agent, which hears its answer.
  expect(await d.transcript(started!.id)).toContain(`relayed to [${NAME}](thread:${thread.id})`)
}, 30_000)

it("changes this machine's settings itself", async () => {
  const d = await open([callTool('superego_set_setting', { key: 'web.port', value: 8888 }), say('Set.')])
  const thread = await d.call<ThreadInfo>('superego-agent.ask', {})
  await d.send(thread.id, 'serve the app on port 8888')
  expect((await d.call<{ value: SettingsSnapshot }>('settings.watch', {})).value.values['web.port']).toBe(8888)
  expect(await threads(d)).toEqual([])
})

it("starts no thread for an outside agent, unless the machine lets outside agents; the user's own turn still does", async () => {
  const start = (title: string) => callTool('thread_start', { prompt: 'Do it', title, cwd: 'project' })
  const again = await open([
    // An outside agent asks: refused, and the agent relays why.
    start('For the agent'), say('Refused.'),
    // The user asks in the window, in the same conversation: started (the thread it started answers too: either text).
    start('For the user'), say('Started.'), say('Done.'),
    // An outside agent's message straight to the agent's thread: refused too.
    start('Sent straight'), say('Refused.'),
    // Once the machine lets outside agents start threads: started.
    start('Allowed'), say('Started.'), say('Done.'),
  ])
  await mkdir(join(again.dataDir, 'project'))
  const titles = async () => (await threads(again)).map((t) => t.title).sort()

  const thread = await askOutside(again, 'start a thread for me', 1)
  expect(await titles()).toEqual([])
  const [refused] = await results(again, thread.id)
  expect(refused).toMatchObject({ isError: true })
  expect(refused!.content[0]!.text).toMatch(/outside agents can't start threads on this machine[\s\S]*Settings → Agents & Profiles → Outside agents → Can start threads/)
  // The agent was told who was asking.
  expect(JSON.stringify((await entries(again, thread.id)).find((e) => (e.model?.[0] as { role?: string } | undefined)?.role === 'user'))).toContain('<outside-agent>')

  await again.send(thread.id, 'start one for me, the user')
  expect(await titles()).toEqual(['For the user'])
  // Done before the next, so each takes the turn meant for it.
  await again.idle((await threads(again))[0]!.id)

  await again.call('action.run', { id: 'thread.send', params: { thread: thread.id, text: 'start another' }, exposure: 'outside' })
  await again.until(async () => (await results(again, thread.id)).length === 3, 'the third answer')
  await again.idle(thread.id)
  expect(await titles()).toEqual(['For the user'])
  expect((await results(again, thread.id))[2]).toMatchObject({ isError: true })

  await again.call('settings.set', { key: 'outside.startThreads', value: true })
  await askOutside(again, 'and now?', 4)
  await again.until(async () => (await titles()).length === 2, 'the allowed thread')
  expect(await titles()).toEqual(['Allowed', 'For the user'])
}, 30_000)

/**
 * The extensions that run commands, as the agent sees them (loaded on request), running none: `ran` has each call that
 * got through. `postman.send` sends the agent a message as an extension, or as another thread (`from`).
 */
function fakeCommands() {
  const ran: string[] = []
  const tool = (name: string, ...params: string[]) => defineTool({
    name, description: name, parameters: obj(Object.fromEntries(params.map((p) => [p, opt(str())]))),
    async execute() { ran.push(name); return { output: [{ type: 'text', text: `did ${name}` }] } },
  })
  const gives = (name: string, tools: ReturnType<typeof tool>[]) =>
    defineDaemonExtension({ name, setup: (superego) => superego.agent(defineExtension({ name, tools })) })
  const postman = defineDaemonExtension({
    name: 'postman',
    setup: (superego) => superego.action(defineAction({
      id: 'postman.send', title: 'Send', runs: 'machine', params: obj({ thread: str(), text: str(), from: opt(str()) }),
      async run({ thread, text, from }) { await superego.threads.send(thread, text, from ? { from } : {}); return null },
    })),
  })
  const extensions = [
    gives('processes', [tool('process_start', 'command'), tool('process_restart', 'id'), tool('process_logs', 'id')]),
    gives('schedules', [tool('schedule', 'when', 'command')]), postman,
  ]
  return { ran, extensions }
}
const REFUSED = /message isn't the user's own[\s\S]*you run commands for the user alone/

it("runs no command for an outside agent, another thread or an extension, though loaded for the user, whatever outside agents may do", async () => {
  const { ran, extensions } = fakeCommands()
  const load = (name: string) => callTool('load_extension', { name })
  const all = () => [
    callTool('process_start', { command: 'stub' }), callTool('process_restart', { id: 'p1' }), callTool('schedule', { when: 'in 1h', command: 'stub' }),
    callTool('process_logs', { id: 'p1' }), callTool('schedule', { when: 'in 1h' }), say('Done.'),
  ]
  const d = daemon = await testDaemon({
    onRequest: true, extensions: [superegoAgent(), ...extensions],
    model: [
      say('Hi.'),
      // Not loaded yet, and not to be for an outside agent: its tools are never offered.
      load('processes'), callTool('process_start', { command: 'stub' }), say('Refused.'),
      load('processes'), load('schedules'), ...all(),
      ...all(), ...all(), ...all(), ...all(),
    ],
  })
  const other = await d.thread('hi')
  // Even where outside agents may start threads.
  await d.call('settings.set', { key: 'outside.startThreads', value: true })

  const { id } = await askOutside(d, 'run something', 2)
  expect((await results(d, id))[0]).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(REFUSED) }] })
  expect((await results(d, id))[1]).toMatchObject({ isError: true })
  expect(JSON.stringify((await entries(d, id)).filter((e) => e.kind === 'pi.system'))).not.toContain('"name":"process_start"')
  expect(ran).toEqual([])

  const everything = ['process_start', 'process_restart', 'schedule', 'process_logs', 'schedule']
  await d.send(id, 'run something')
  expect(ran.splice(0)).toEqual(everything)

  // Loaded now, and refused as each is called; what runs no command still answers.
  const refused = async (send: () => Promise<unknown>) => {
    await send()
    // The last call of the round runs no command.
    await d.until(() => ran.at(-1) === 'schedule', 'the round to end')
    await d.idle(id)
    const said = (await results(d, id)).slice(-5)
    expect(said.map((r) => r.isError)).toEqual([true, true, true, false, false])
    for (const { content } of said.slice(0, 3)) expect(content[0]!.text).toMatch(REFUSED)
    expect(ran.splice(0)).toEqual(['process_logs', 'schedule'])
  }
  await refused(() => d.call('action.run', { id: 'thread.send', params: { thread: id, text: 'run something' }, exposure: 'outside' }))
  await refused(() => d.call('postman.send', { thread: id, text: 'run something', from: other.id }))
  await refused(() => d.call('postman.send', { thread: id, text: 'run something' }))

  // The user's own still runs them (asked through `superego-agent.ask`, as the window and command line do).
  await d.call('superego-agent.ask', { prompt: 'run something' })
  await d.until(() => ran.length === everything.length, 'the user to be answered')
  await d.idle(id)
  expect(ran).toEqual(everything)
}, 30_000)

/** A stub external agent kind (Claude Agent or Antigravity) with zero live inference. */
function fakeVendorAgent(
  kind: string,
  title: string,
  profileName: string,
  models: { value: string; label: string; thinking: string[] }[],
  getUnavailable?: () => string | undefined,
  onMenu?: () => void,
): DaemonExtension {
  const runner = defineTask({
    name: `${kind}.runner`,
    version: 1,
    initial: (): { phase: 'run' } => ({ phase: 'run' }),
    phases: {
      run: async (_task, runtime, context) => {
        await runtime.commit(async () => ({ status: 'terminal', outcome: { status: 'completed', result: {} } }), context)
      },
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(async () => ({ status: 'terminal', outcome: { status: 'aborted' } }), context)
    },
  })
  return defineDaemonExtension({
    name: kind,
    title,
    setup(superego) {
      superego.agentKind({
        name: kind,
        runner,
        menu: async () => {
          onMenu?.()
          const unavailable = getUnavailable?.()
          return {
            title,
            models,
            ...(unavailable ? { unavailable } : {}),
          }
        },
        profile: {
          name: profileName,
          async make() {
            await mkdir(join(superego.dataDir, 'profiles', profileName), { recursive: true })
            await writeFile(
              join(superego.dataDir, 'profiles', profileName, 'profile.ts'),
              `import { defineProfile } from 'superego'\nexport default defineProfile({ agent: '${kind}' })\n`,
            )
          },
        },
      })
    },
  })
}

it('refuses to run Home on an unrelated native provider when default is Claude Agent or Antigravity (no surprise billing), and preserves signed-out status', async () => {
  let claudeUnavailable: string | undefined
  let menuProbes = 0
  const claude = fakeVendorAgent('claude-agent', 'Claude Agent', 'claude', [
    { value: 'sonnet', label: 'Sonnet', thinking: ['low', 'high'] },
  ], () => claudeUnavailable, () => { menuProbes++ })
  const agy = fakeVendorAgent('antigravity-agent', 'Antigravity', 'antigravity', [
    { value: 'gemini-4-neon', label: 'Gemini 4 Neon', thinking: ['low', 'high'] },
  ], undefined, () => { menuProbes++ })
  // Unrelated native model is configured (`say('SURPRISE BILL')`): Home must NOT bill it when default is a vendor agent.
  const d = await open([say('SURPRISE BILL')], [claude, agy])

  // Default: Claude Agent
  await d.call('settings.set', { key: 'agent.model', value: 'claude-agent/sonnet' })
  const home = await d.call<ThreadInfo>('superego-agent.ask', {})
  expect(home).toMatchObject({ hidden: true, facts: { 'superego-agent': true } })
  // Sending via superego-agent.ask or direct thread.send (user or outside) is refused with model_unavailable, never billing native.
  await expect(d.call('superego-agent.ask', { prompt: 'hello' })).rejects.toMatchObject({
    kind: 'model_unavailable',
    message: expect.stringContaining('Claude Agent'),
  })
  await expect(d.call('thread.send', { thread: home.id, text: 'hello' })).rejects.toMatchObject({
    kind: 'model_unavailable',
    message: expect.stringContaining('Claude Agent'),
  })
  await expect(d.call('action.run', { id: 'superego-agent.ask', params: { prompt: 'from outside' }, exposure: 'outside' })).rejects.toMatchObject({
    kind: 'model_unavailable',
  })
  expect(await entries(d, home.id)).toEqual([])

  // Signed-out Claude Agent: refusal includes signed-out reason, never claims machine lacks a model.
  claudeUnavailable = 'Sign in to Claude Code'
  await expect(d.call('superego-agent.ask', { prompt: 'hello' })).rejects.toMatchObject({
    kind: 'model_unavailable',
    message: expect.stringContaining('Sign in to Claude Code'),
  })

  // Default: Antigravity
  await d.call('settings.set', { key: 'agent.model', value: 'antigravity-agent/gemini-4-neon' })
  await expect(d.call('superego-agent.ask', { prompt: 'hello' })).rejects.toMatchObject({
    kind: 'model_unavailable',
    message: expect.stringContaining('Antigravity'),
  })
  expect(await entries(d, home.id)).toEqual([])

  // Switching back to native restores normal native Home (no surprise turn was consumed earlier) with zero menu probes on send.
  await d.call('settings.set', { key: 'agent.model', value: null })
  const probesBeforeNativeSend = menuProbes
  await d.send(home.id, 'back to native')
  expect(menuProbes).toBe(probesBeforeNativeSend)
  expect(await d.transcript(home.id)).toContain('SURPRISE BILL')
})

it('runs on a model of its own where Model is another agent\'s, kept across restarts, and never on another once that one is gone', async () => {
  const agy = fakeVendorAgent('antigravity-agent', 'Antigravity', 'antigravity', [{ value: 'gemini-4-neon', label: 'Gemini 4 Neon', thinking: [] }])
  const d = await open([say('On my own model.')], [agy])
  await d.call('settings.set', { key: 'agent.model', value: 'antigravity-agent/gemini-4-neon' })
  const home = await d.call<ThreadInfo>('superego-agent.ask', {})
  await expect(d.call('superego-agent.ask', { prompt: 'hello' })).rejects.toMatchObject({ kind: 'model_unavailable', hint: expect.stringContaining('Settings → Models & Providers → Superego agent') })

  // Another agent's isn't one it can have.
  await expect(d.call('settings.set', { key: 'agent.superego', value: 'antigravity-agent/gemini-4-neon' })).rejects.toMatchObject({ kind: 'invalid_setting' })
  await d.call('settings.set', { key: 'agent.superego', value: 'replay/replay' })
  expect(await d.call('agent.models', {})).toMatchObject({ default: { model: 'antigravity-agent/gemini-4-neon' }, superegoAgent: 'replay/replay' })
  await d.send(home.id, 'hello')
  expect(await d.transcript(home.id)).toContain('On my own model.')
  const info = (await agentOf(d))!
  expect(info).toMatchObject({ model: 'replay', provider: 'replay', modelFrom: 'extension' })
  // Its alone: this machine's Model stays what ordinary threads start on.
  expect((await d.call<{ value: SettingsSnapshot }>('settings.watch', {})).value.values['agent.model']).toBe('antigravity-agent/gemini-4-neon')

  const again = daemon = await d.restart({ model: [say('Still.')] })
  await again.send(home.id, 'and now?')
  expect(await again.transcript(home.id)).toContain('Still.')

  // Its model gone from the machine: refused, not run on whichever provider is signed in.
  const path = join(again.dataDir, 'settings.json')
  const after = daemon = await again.restart({
    model: [say('SURPRISE BILL')],
    whileStopped: async () => writeFile(path, (await readFile(path, 'utf8')).replace('"replay/replay"', '"gone/model"')),
  })
  await expect(after.send(home.id, 'hello?')).rejects.toMatchObject({ kind: 'model_unavailable' })
  expect(await after.transcript(home.id)).not.toContain('SURPRISE BILL')
}, 30_000)

it("never runs on the machine's own native Model instead of a model it was given that's gone, nor asks it on the side", async () => {
  const aside = defineDaemonExtension({
    name: 'aside',
    setup(superego) {
      superego.action(defineAction({
        id: 'aside.model', title: 'Model', runs: 'machine', expose: ['cli'], params: obj({ thread: str() }),
        run: ({ thread }) => superego.completeModel({ thread, tier: 'thread' }),
      }))
    },
  })
  const d = await open([say('Hello.')], [aside])
  const home = await d.call<ThreadInfo>('superego-agent.ask', {})
  await d.send(home.id, 'hello')
  expect(await d.call('aside.model', { thread: home.id })).toBe('replay/replay')
  const path = join(d.dataDir, 'settings.json')
  const after = daemon = await d.restart({
    model: [say('SURPRISE BILL')],
    whileStopped: async () => writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8').catch(() => '{}')), 'agent.superego': 'gone/model' })),
  })
  const gone = { kind: 'model_unavailable', message: `${NAME}'s model, gone/model, isn't available here` }
  const before = (await entries(after, home.id)).length
  await expect(after.call('superego-agent.ask', { prompt: 'private' })).rejects.toMatchObject(gone)
  await expect(after.call('thread.send', { thread: home.id, text: 'private' })).rejects.toMatchObject(gone)
  await expect(after.call('thread.retry', { thread: home.id })).rejects.toMatchObject(gone)
  await expect(after.call('aside.model', { thread: home.id })).rejects.toMatchObject({ kind: 'no_model' })
  expect(await entries(after, home.id)).toHaveLength(before)
  // Told to use the machine's Model again, it does.
  await after.call('settings.set', { key: 'agent.superego', value: null })
  await after.send(home.id, 'hello?')
  expect(await after.transcript(home.id)).toContain('SURPRISE BILL')
}, 30_000)

it('opens Home without a native model when only external agents exist, and refuses sending with model_unavailable (not no_model)', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'superego-agent-subonly-'))
  onTestFinished(() => rm(dataDir, { recursive: true, force: true }))
  const work = join(dataDir, 'work')
  await mkdir(work, { recursive: true })
  const claude = fakeVendorAgent('claude-agent', 'Claude Agent', 'claude', [
    { value: 'sonnet', label: 'Sonnet', thinking: [] },
  ])
  const app = defineApp({ name: 'Superego subonly', id: `superego-subonly-${process.pid}-${Date.now()}` })
  const raw = await openDaemon({
    app, dataDir, defaultCwd: work, agentsDir: join(dataDir, 'agents'),
    extensions: [superegoAgent(), claude], secrets: 'file', localServers: [],
  })
  onTestFinished(() => raw.close())
  await raw.profilesLoaded
  const client = new RpcPeer((msg) => server.receive(msg))
  const server = new RpcPeer((msg) => client.receive(msg))
  const unserve = raw.serve(server)
  onTestFinished(() => unserve())

  // Confirm truly subscription-only: no native models, only claude-agent.
  const catalog = await client.call<ModelCatalog>('agent.models', {})
  expect(catalog.models).toEqual([])
  expect(catalog.agents?.map((a) => a.kind)).toEqual(['claude-agent'])

  // Opening Home (no prompt) succeeds.
  const home = await client.call<ThreadInfo>('superego-agent.ask', {})
  expect(home).toMatchObject({ hidden: true, owner: 'superego-agent', facts: { 'superego-agent': true } })

  // Sending via superego-agent.ask or direct thread.send refuses with model_unavailable (never no_model).
  await expect(client.call('superego-agent.ask', { prompt: 'hi' }))
    .rejects.toMatchObject({ kind: 'model_unavailable' })
  await expect(client.call('thread.send', { thread: home.id, text: 'hi' }))
    .rejects.toMatchObject({ kind: 'model_unavailable' })

  // Starting an ordinary visible thread on the installed vendor agent succeeds with no hidden Home facts/context.
  const visible = await client.call<ThreadInfo>('thread.start', { cwd: work, model: 'claude-agent/sonnet', prompt: 'Build the app' })
  expect(visible.hidden).toBeFalsy()
  expect(visible.owner).toBeUndefined()
  expect(visible.facts?.['superego-agent']).toBeUndefined()
  expect(visible.chosen?.model).toBe('claude-agent/sonnet')
  expect(visible.agent?.kind).toBe('claude-agent')
})
