// Daemon role/runtime resolution: bundled Lead (`app:lead`) running over an installed Claude Agent or Antigravity
// selected explicitly or by machine default without a separate model provider, persistence across send/resume,
// `thread.resolve` draft/project predictions, intact custom/pinned/hidden/permission boundaries, and zero silent
// provider fallback (including auxiliary `superego.complete` calls). No live inference.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AssistantEntry, defineExtension, defineTask, defineTool, type EntryId } from '@earendil-works/pi-durable'
import { defineApp, PROTOCOL_VERSION, type Hello, type ProfileInfo, type Project, type ThreadInfo, type ThreadResolution } from '@superegotools/protocol'
import { connectSocket, defineDaemonExtension, listen, openDaemon, type DaemonApi } from '../src/index.ts'
import { obj } from '../src/sdk.ts'
import { until } from './until.ts'

const APP = defineApp({ name: 'superego', id: 'superego' })

const msg = (provider: string, text: string) => ({
  role: 'assistant',
  content: [{ type: 'text', text }],
  api: provider,
  provider,
  model: provider,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  stopReason: 'stop',
  timestamp: Date.now(),
})

type KindState = 'in' | 'out' | 'out-empty' | 'gone' | 'late'

/** Build a fake vendor agent extension (no live inference) that records starting drafts, agentParts calls, and offered tools. */
function fakeVendorAgent(name: string, title: string, profileName: string, models: { value: string; label: string; thinking: string[] }[], getDir: () => string, getState: () => KindState) {
  const startedAgents: (string | undefined)[] = []
  const startedDrafts: { agent?: string; hasProfile: boolean }[] = []
  const seenTurns: { id: string; model?: string; thinking?: string; profile?: string; scope?: string; tools?: string[] }[] = []
  let menuProbes = 0
  const Runner = defineTask<Record<string, never>, { phase: 'run' }, { entryId: EntryId }>({
    name: `${name}.turn`, version: 1, initial: () => ({ phase: 'run' }),
    phases: {
      run: async (_task, runtime, context) => {
        const [view, agent] = await Promise.all([
          runtime.context(runtime.conversationId, context),
          runtime.agent(context),
        ])
        const said = view.messages
          .filter((m) => m.role === 'user')
          .map((m) => typeof m.content === 'string' ? m.content : m.content.map((c) => c.type === 'text' ? c.text : '').join(''))
          .at(-1)
        const last = seenTurns.at(-1)
        if (last) last.tools = [...agent.tools, ...agent.deferred].map((t) => t.name)
        await runtime.commit(async (tx) => {
          const entry = await tx.appendEntry(AssistantEntry, runtime.conversationId, {
            model: [msg(name, `${name}[${last?.model ?? 'default'}]: ${said}`)] as never,
          })
          return { status: 'terminal', outcome: { status: 'completed', result: { entryId: entry.id } } }
        }, context)
      },
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(async () => ({ status: 'terminal', outcome: { status: 'aborted' } }), context)
    },
  })

  const extension = defineDaemonExtension({
    name, version: '1.0.0', api: '^5.9', title,
    setup(superego) {
      superego.agentParts((thread) => {
        if (thread.model?.startsWith(`${name}/`) || thread.profile?.spec.agent === name) {
          seenTurns.push({
            id: thread.id,
            ...(thread.model ? { model: thread.model } : {}),
            ...(thread.thinking ? { thinking: thread.thinking } : {}),
            ...(thread.profile ? { profile: thread.profile.ref.name, scope: thread.profile.ref.scope } : {}),
          })
        }
        return []
      })
      superego.thread({
        starting(draft) {
          const resolved = draft.agent ?? draft.profile?.spec.agent
          if (resolved === name) {
            startedAgents.push(resolved)
            startedDrafts.push({ ...(draft.agent ? { agent: draft.agent } : {}), hasProfile: Boolean(draft.profile) })
            return { state: { initialized: true } }
          }
          return undefined
        },
      })
      superego.agentKind({
        name,
        runner: Runner,
        menu: () => {
          menuProbes += 1
          const st = getState()
          if (st === 'late') return new Promise(() => {})
          if (st === 'gone') return { unavailable: `${title} isn't installed here` }
          if (st === 'out-empty') return { title, models: [], unavailable: `${title} isn't signed in here` }
          return {
            title,
            models,
            ...(st === 'out' ? { unavailable: `${title} isn't signed in here` } : {}),
          }
        },
        profile: {
          name: profileName,
          async make() {
            const p = join(getDir(), 'profiles', profileName)
            mkdirSync(p, { recursive: true })
            writeFileSync(join(p, 'profile.ts'), `export default { agent: '${name}' }\n`)
          },
        },
        describe: (thread) => ({
          model: thread.model ?? `${title}'s default`,
          provider: name === 'claude-agent' ? 'anthropic' : 'google',
          ...(thread.thinking ? { thinking: thread.thinking } : {}),
        }),
      })
    },
  })

  return { extension, startedAgents, startedDrafts, seenTurns, get menuProbes() { return menuProbes }, resetProbes() { menuProbes = 0 } }
}

/** Create a bundled `app:lead` profile directory (no pinned `agent` or `model`, with lane/board tools like `profiles/lead`). */
function makeBundledLeadDir(root: string): string {
  const appProfiles = join(root, 'app-profiles')
  mkdirSync(join(appProfiles, 'lead'), { recursive: true })
  writeFileSync(
    join(appProfiles, 'lead', 'lead.ts'),
    `import { defineDaemonExtension, defineExtension, defineTool, obj } from 'superego'
export default defineDaemonExtension({
  name: 'lead', version: '1.0.0', api: '^5.9',
  setup(superego) {
    superego.agent(defineExtension({
      name: 'lead',
      tools: [
        defineTool({ name: 'lane_start', description: 'Start a lane', parameters: obj({}), execute: async () => ({ output: [] }) }),
        defineTool({ name: 'board_read', description: 'Read board', parameters: obj({}), execute: async () => ({ output: [] }) }),
      ],
    }))
  },
})
`,
  )
  writeFileSync(
    join(appProfiles, 'lead', 'profile.ts'),
    "export default { description: 'Bundled Lead', agent: ['superego', 'claude-agent', 'antigravity-agent'], without: ['thread-tools'], prompt: 'Lead instructions.', extensions: ['./lead.ts'] }\n",
  )
  return appProfiles
}

describe('daemon role/runtime resolution', () => {
  const cleanups: (() => Promise<void>)[] = []
  afterEach(async () => {
    delete process.env.SUPEREGO_MODEL
    for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'OPENAI_API_KEY']) delete process.env[key]
    while (cleanups.length) await cleanups.pop()!()
  })

  async function openHarness(opts: {
    dataDir?: string
    nativeModel?: string
    claudeState?: () => KindState
    agyState?: () => KindState
    otherState?: () => KindState
    withOther?: boolean
    withMenuLess?: boolean
  } = {}) {
    const ownDir = !opts.dataDir
    const root = opts.dataDir ?? await mkdtemp(join(tmpdir(), 'superego-runtime-res-'))
    const dataDir = join(root, 'data')
    mkdirSync(dataDir, { recursive: true })
    const appProfiles = makeBundledLeadDir(root)

    if (opts.nativeModel) process.env.SUPEREGO_MODEL = opts.nativeModel
    else delete process.env.SUPEREGO_MODEL
    for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'OPENAI_API_KEY']) delete process.env[key]

    const claude = fakeVendorAgent(
      'claude-agent', 'Claude Agent', 'claude',
      [{ value: 'sonnet', label: 'Sonnet', thinking: ['low', 'medium', 'high'] }],
      () => dataDir, opts.claudeState ?? (() => 'in'),
    )
    const agy = fakeVendorAgent(
      'antigravity-agent', 'Antigravity', 'antigravity',
      [{ value: 'gemini-pro', label: 'Gemini Pro', thinking: ['low', 'medium', 'high'] }],
      () => dataDir, opts.agyState ?? (() => 'in'),
    )
    const other = fakeVendorAgent(
      'other-agent', 'Other Agent', 'other',
      [{ value: 'big', label: 'Big', thinking: [] }],
      () => dataDir, opts.otherState ?? (() => 'in'),
    )

    let extApi: DaemonApi | undefined
    const helperExt = defineDaemonExtension({
      name: 'test-helper', version: '1.0.0', api: '^5.9',
      setup(superego) { extApi = superego },
    })
    const threadToolsExt = defineDaemonExtension({
      name: 'thread-tools', version: '1.0.0', api: '^5.9',
      setup(superego) {
        superego.agent(defineExtension({
          name: 'thread-tools',
          tools: [
            defineTool({ name: 'thread_start', description: 'Start a thread', parameters: obj({}), execute: async () => ({ output: [] }) }),
            defineTool({ name: 'thread_send', description: 'Send to a thread', parameters: obj({}), execute: async () => ({ output: [] }) }),
          ],
        }))
      },
    })

    const menuLessRunner = defineTask<Record<string, never>, { phase: 'run' }, { entryId: EntryId }>({
      name: 'headless-agent.turn', version: 1, initial: () => ({ phase: 'run' }),
      phases: {
        run: async (_task, runtime, context) => {
          await runtime.commit(async (tx) => {
            const entry = await tx.appendEntry(AssistantEntry, runtime.conversationId, {
              model: [msg('headless-agent', 'headless-agent: ok')] as never,
            })
            return { status: 'terminal', outcome: { status: 'completed', result: { entryId: entry.id } } }
          }, context)
        },
      },
      abort: async (_task, runtime, context) => {
        await runtime.commit(async () => ({ status: 'terminal', outcome: { status: 'aborted' } }), context)
      },
    })
    const menuLessExt = defineDaemonExtension({
      name: 'headless-agent', version: '1.0.0', api: '^5.9', title: 'Headless Agent',
      setup(superego) {
        superego.agentKind({ name: 'headless-agent', runner: menuLessRunner })
      },
    })

    const extensions = [
      claude.extension, agy.extension,
      ...(opts.withOther ? [other.extension] : []),
      ...(opts.withMenuLess ? [menuLessExt] : []),
      helperExt, threadToolsExt,
    ]
    const daemon = await openDaemon({
      app: APP, dataDir, defaultCwd: root, agentsDir: join(dataDir, 'agents'),
      appProfiles, extensions, localServers: [],
    })
    const sock = join(dataDir, 'superego.sock')
    const server = await listen(daemon, sock)
    const { peer, socket } = await connectSocket(sock)
    await peer.call<Hello>('hello', { client: 'test', version: PROTOCOL_VERSION })

    const stopDaemon = async () => {
      socket.destroy()
      server.close()
      await daemon.close()
    }
    cleanups.push(async () => {
      await stopDaemon().catch(() => {})
      if (ownDir) await rm(root, { recursive: true, force: true })
    })

    const waitDone = async (id: string) => {
      let info!: ThreadInfo
      await until(async () => {
        info = (await peer.call<{ thread: ThreadInfo }>('thread.read', { thread: id })).thread
        return info.status.state === 'done'
      })
      return info
    }

    return { root, dataDir, daemon, peer, claude, agy, other, api: extApi!, waitDone, stopDaemon }
  }

  it('runs bundled Lead over explicit Claude Agent or Antigravity with no separate model provider', async () => {
    const h = await openHarness()

    const onClaude = await h.peer.call<ThreadInfo>('thread.start', {
      profile: 'lead', model: 'claude-agent/sonnet', prompt: 'Plan on Claude',
    })
    const claudeDone = await h.waitDone(onClaude.id)
    expect(claudeDone.profile).toMatchObject({ scope: 'app', name: 'lead' })
    expect(claudeDone.agent?.kind).toBe('claude-agent')
    expect(claudeDone.chosen?.model).toBe('claude-agent/sonnet')
    expect(claudeDone.status.msg).toBe('claude-agent[claude-agent/sonnet]: Plan on Claude')
    // Vendor adapter starting hook saw the resolved agent kind (preserving state init & trust checks).
    expect(h.claude.startedAgents).toEqual(['claude-agent'])

    const onAgy = await h.peer.call<ThreadInfo>('thread.start', {
      profile: 'lead', model: 'antigravity-agent/gemini-pro', prompt: 'Plan on Agy',
    })
    const agyDone = await h.waitDone(onAgy.id)
    expect(agyDone.profile).toMatchObject({ scope: 'app', name: 'lead' })
    expect(agyDone.agent?.kind).toBe('antigravity-agent')
    expect(agyDone.chosen?.model).toBe('antigravity-agent/gemini-pro')
    expect(agyDone.status.msg).toBe('antigravity-agent[antigravity-agent/gemini-pro]: Plan on Agy')
    expect(h.agy.startedAgents).toEqual(['antigravity-agent'])
  })

  it('runs bundled Lead over machine-default Claude or Antigravity and persists runtime/model through send and restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'superego-runtime-resume-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))

    const h1 = await openHarness({ dataDir: root })
    await h1.peer.call('settings.set', { key: 'agent.model', value: 'claude-agent/sonnet' })

    const started = await h1.peer.call<ThreadInfo>('thread.start', { profile: 'lead', prompt: 'Turn 1' })
    const turn1 = await h1.waitDone(started.id)
    expect(turn1.profile).toMatchObject({ scope: 'app', name: 'lead' })
    expect(turn1.agent?.kind).toBe('claude-agent')
    expect(turn1.chosen?.model).toBe('claude-agent/sonnet')
    expect(turn1.status.msg).toBe('claude-agent[claude-agent/sonnet]: Turn 1')

    // Change machine default to Antigravity before sending again and restarting the daemon.
    await h1.peer.call('settings.set', { key: 'agent.model', value: 'antigravity-agent/gemini-pro' })
    await h1.peer.call('thread.send', { thread: started.id, text: 'Turn 2' })
    await until(async () => (await h1.peer.call<{ thread: ThreadInfo }>('thread.read', { thread: started.id })).thread.status.msg === 'claude-agent[claude-agent/sonnet]: Turn 2')
    await h1.stopDaemon()

    // Reopen daemon on same dataDir: persisted runtime & model survive restart, ignoring the new machine default.
    const h2 = await openHarness({ dataDir: root })
    const resumed = (await h2.peer.call<{ thread: ThreadInfo }>('thread.read', { thread: started.id })).thread
    expect(resumed.profile).toMatchObject({ scope: 'app', name: 'lead' })
    expect(resumed.agent?.kind).toBe('claude-agent')
    expect(resumed.chosen?.model).toBe('claude-agent/sonnet')

    await h2.peer.call('thread.send', { thread: started.id, text: 'Turn 3 after restart' })
    await until(async () => (await h2.peer.call<{ thread: ThreadInfo }>('thread.read', { thread: started.id })).thread.status.msg === 'claude-agent[claude-agent/sonnet]: Turn 3 after restart')
    expect(h2.agy.seenTurns).toEqual([])
  })

  it('exposes the exact same resolution to draft and project conversation predictions via thread.resolve without mutating disk', async () => {
    let claudeState: KindState = 'in'
    const h = await openHarness({ claudeState: () => claudeState })
    const projectDir = join(h.root, 'my-proj')
    mkdirSync(projectDir, { recursive: true })
    const proj = await h.peer.call<Project>('project.create', { path: projectDir })
    expect(proj.conversationProfile).toBe('lead')

    await h.peer.call('settings.set', { key: 'agent.model', value: 'claude-agent/sonnet' })

    // Project conversation prediction resolves bundled Lead on machine-default Claude Agent.
    const convPred = await h.peer.call<ThreadResolution>('thread.resolve', { cwd: projectDir, conversation: true })
    expect(convPred).toMatchObject({
      available: true,
      profile: { name: 'lead', scope: 'app' },
      profileFrom: 'conversation',
      agent: 'claude-agent',
      agentTitle: 'Claude Agent',
      model: 'claude-agent/sonnet',
      modelFrom: 'machine',
      flexibleRole: true,
    })

    // Plain draft prediction predicts the kind's profile without creating it on disk.
    const draftPred = await h.peer.call<ThreadResolution>('thread.resolve', { cwd: projectDir })
    expect(draftPred).toMatchObject({
      available: true,
      profile: { name: 'claude', scope: 'user' },
      profileFrom: 'kind',
      agent: 'claude-agent',
      model: 'claude-agent/sonnet',
      modelFrom: 'machine',
    })
    expect(draftPred.profile?.dir).toBeUndefined()

    // Explicit vendor kind profile prediction when that profile does not exist on disk yet (`named === own.name`)
    // mirrors `thread.start` without mutating disk.
    const explicitKindProfilePred = await h.peer.call<ThreadResolution>('thread.resolve', {
      cwd: projectDir, profile: 'claude', model: 'claude-agent/sonnet',
    })
    expect(explicitKindProfilePred).toMatchObject({
      available: true,
      profile: { name: 'claude', scope: 'user' },
      profileFrom: 'explicit',
      agent: 'claude-agent',
      model: 'claude-agent/sonnet',
      modelFrom: 'explicit',
    })
    expect(explicitKindProfilePred.profile?.dir).toBeUndefined()
    // Actual start with the exact same inputs succeeds and matches the prediction.
    const explicitKindStarted = await h.peer.call<ThreadInfo>('thread.start', {
      cwd: projectDir, profile: 'claude', model: 'claude-agent/sonnet', prompt: 'Explicit kind profile',
    })
    const explicitKindDone = await h.waitDone(explicitKindStarted.id)
    expect(explicitKindDone.profile).toMatchObject({ name: 'claude', scope: 'user' })
    expect(explicitKindDone.agent?.kind).toBe('claude-agent')
    expect(explicitKindDone.chosen?.model).toBe('claude-agent/sonnet')

    // Explicit Antigravity model on Lead draft prediction.
    const explicitPred = await h.peer.call<ThreadResolution>('thread.resolve', {
      cwd: projectDir, profile: 'lead', model: 'antigravity-agent/gemini-pro',
    })
    expect(explicitPred).toMatchObject({
      available: true,
      profile: { name: 'lead', scope: 'app' },
      profileFrom: 'explicit',
      agent: 'antigravity-agent',
      model: 'antigravity-agent/gemini-pro',
      modelFrom: 'explicit',
      flexibleRole: true,
    })

    // Project conversation actual start mirrors `convPred` with the exact same inputs (no explicit `profile`).
    const convStarted = await h.peer.call<ThreadInfo>('thread.start', {
      cwd: projectDir, conversation: true, prompt: 'Project conv',
    })
    const convDone = await h.waitDone(convStarted.id)
    expect(convDone.profile).toMatchObject({ name: convPred.profile?.name, scope: convPred.profile?.scope })
    expect(convDone.agent?.kind).toBe(convPred.agent)
    expect(convDone.chosen?.model).toBe(convPred.model)

    // When Claude Agent signs out, prediction reports unavailable (matching thread.start).
    claudeState = 'out'
    const unavailPred = await h.peer.call<ThreadResolution>('thread.resolve', { cwd: projectDir, conversation: true })
    expect(unavailPred).toMatchObject({
      available: false,
      unavailable: { kind: 'model_unavailable', message: "Claude Agent isn't signed in here" },
    })
    await expect(h.peer.call('thread.start', { cwd: projectDir, conversation: true }))
      .rejects.toMatchObject({ kind: 'model_unavailable', message: "Claude Agent isn't signed in here" })

    // Broken project file on `conversation: true` preserves the actionable lookup failure instead of silently dropping the role.
    claudeState = 'in'
    const brokenProject = join(h.root, 'broken-proj')
    mkdirSync(join(brokenProject, '.superego'), { recursive: true })
    writeFileSync(join(brokenProject, '.superego', 'project.json'), '{not valid json')
    const brokenPred = await h.peer.call<ThreadResolution>('thread.resolve', { cwd: brokenProject, conversation: true })
    expect(brokenPred).toMatchObject({
      available: false,
      unavailable: { kind: 'invalid' },
    })
    expect(brokenPred.unavailable?.message).toMatch(/project\.json/)
  })

  it('keeps custom profiles, pinned profiles, incompatible kinds, hidden threads, fork gate, and project permissions intact', async () => {
    const h = await openHarness({ nativeModel: 'faux', withOther: true })
    await h.peer.call('settings.set', { key: 'agent.model', value: 'claude-agent/sonnet' })

    // 1. Unpinned custom user profile stays on native Superego and refuses vendor models.
    mkdirSync(join(h.dataDir, 'profiles', 'coder'), { recursive: true })
    writeFileSync(join(h.dataDir, 'profiles', 'coder', 'profile.ts'), 'export default {}\n')
    await expect(h.peer.call('thread.start', { profile: 'coder', model: 'claude-agent/sonnet' })).rejects.toThrow(/runs on superego's own agent, not Claude Agent/)
    const coderThread = await h.peer.call<ThreadInfo>('thread.start', { profile: 'coder', prompt: 'Native please' })
    const coderDone = await h.waitDone(coderThread.id)
    expect(coderDone.agent).toBeUndefined()
    expect(coderDone.status.msg).toBe('echo: Native please')

    // 2. Pinned custom profile stays pinned to its own kind.
    mkdirSync(join(h.dataDir, 'profiles', 'pinned-claude'), { recursive: true })
    writeFileSync(join(h.dataDir, 'profiles', 'pinned-claude', 'profile.ts'), "export default { agent: 'claude-agent' }\n")
    await expect(h.peer.call('thread.start', { profile: 'pinned-claude', model: 'antigravity-agent/gemini-pro' })).rejects.toThrow(/runs on Claude Agent, not Antigravity/)

    // 3. Incompatible third-party agent kind is refused for bundled Lead (explicit and default).
    await expect(h.peer.call('thread.start', { profile: 'lead', model: 'other-agent/big' })).rejects.toThrow(/can't run on Other Agent/)
    await h.peer.call('settings.set', { key: 'agent.model', value: 'other-agent/big' })
    await expect(h.peer.call('thread.start', { profile: 'lead', prompt: 'Nope' })).rejects.toThrow(/can't run on Other Agent/)
    await h.peer.call('settings.set', { key: 'agent.model', value: 'claude-agent/sonnet' })

    // 4. Unapproved project profile shadowing `lead` is still refused (permission boundary intact).
    const untrustedProject = join(h.root, 'untrusted')
    mkdirSync(join(untrustedProject, '.superego', 'profiles', 'lead'), { recursive: true })
    writeFileSync(join(untrustedProject, '.superego', 'profiles', 'lead', 'profile.ts'), 'export default {}\n')
    await expect(h.peer.call('thread.start', { cwd: untrustedProject, profile: 'lead' })).rejects.toMatchObject({ kind: 'profile_not_allowed' })

    // 5. Extension-owned hidden threads cannot run on vendor agents and ignore kindDefault.
    await expect(h.api.threads.start({ hidden: true, model: 'claude-agent/sonnet' })).rejects.toThrow(/extension's own thread can't run on Claude Agent/)
    const hidden = await h.api.threads.start({ hidden: true, prompt: 'Hidden native' })
    const hiddenDone = await h.waitDone(hidden.id)
    expect(hiddenDone.agent).toBeUndefined()
    expect(hiddenDone.status.msg).toBe('echo: Hidden native')

    // 6. Bundled Lead on Claude preserves fork gate, and setProfile onto bundled Lead preserves runtime/model.
    const claudeThread = await h.peer.call<ThreadInfo>('thread.start', { model: 'claude-agent/sonnet', prompt: 'Hi' })
    await h.waitDone(claudeThread.id)
    await h.peer.call('thread.setProfile', { thread: claudeThread.id, profile: 'lead' })
    const afterSwitch = (await h.peer.call<{ thread: ThreadInfo }>('thread.read', { thread: claudeThread.id })).thread
    expect(afterSwitch.profile).toMatchObject({ scope: 'app', name: 'lead' })
    expect(afterSwitch.agent?.kind).toBe('claude-agent')
    expect(afterSwitch.chosen?.model).toBe('claude-agent/sonnet')
    await expect(h.peer.call('thread.fork', { thread: claudeThread.id, at: 1 })).rejects.toThrow(/can't be forked/)

    // 7. Excluding the vendor agent extension via `without` refuses upfront.
    await expect(h.peer.call('thread.start', { profile: 'lead', model: 'claude-agent/sonnet', without: ['claude-agent'] })).rejects.toThrow(/runs on claude-agent, which isn't here/)

    // 8. A user-scoped `lead` profile shadowing `app:lead` is a custom profile and stays on native Superego.
    mkdirSync(join(h.dataDir, 'profiles', 'lead'), { recursive: true })
    writeFileSync(join(h.dataDir, 'profiles', 'lead', 'profile.ts'), 'export default {}\n')
    await expect(h.peer.call('thread.start', { profile: 'lead', model: 'claude-agent/sonnet' })).rejects.toThrow(/runs on superego's own agent, not Claude Agent/)
    const userLead = await h.peer.call<ThreadInfo>('thread.start', { profile: 'lead', prompt: 'User lead' })
    const userLeadDone = await h.waitDone(userLead.id)
    expect(userLeadDone.profile).toMatchObject({ scope: 'user', name: 'lead' })
    expect(userLeadDone.agent).toBeUndefined()
    expect(userLeadDone.status.msg).toBe('echo: User lead')
  })

  it('never silently falls back to another provider on unavailable vendor default, disabled extension, or auxiliary complete() calls', async () => {
    let claudeState: KindState = 'in'
    // Unrelated native provider (`faux`) is configured alongside Claude Agent.
    const h = await openHarness({ nativeModel: 'faux', claudeState: () => claudeState })
    await h.peer.call('settings.set', { key: 'agent.model', value: 'claude-agent/sonnet' })

    const leadThread = await h.peer.call<ThreadInfo>('thread.start', { profile: 'lead', prompt: 'Start on Claude' })
    await h.waitDone(leadThread.id)

    // Auxiliary complete() calls for a vendor-agent thread or with a vendor machine default must NOT silently call `faux`.
    await expect(h.api.complete({ thread: leadThread.id, tier: 'quick', system: 's', prompt: 'p' })).rejects.toMatchObject({ kind: 'no_model' })
    await expect(h.api.complete({ thread: leadThread.id, tier: 'thread', system: 's', prompt: 'p' })).rejects.toMatchObject({ kind: 'no_model' })
    await expect(h.api.complete({ tier: 'quick', system: 's', prompt: 'p' })).rejects.toMatchObject({ kind: 'no_model' })

    // Asked which model, without asking it: the same answer, saying what's missing.
    await expect(h.api.completeModel({ thread: leadThread.id, tier: 'quick' })).rejects.toMatchObject({ kind: 'no_model', message: 'Claude Agent threads need a Quick model for this' })
    // The Quick model the user sets does the quick work, and is what's said; the thread's own work stays the thread's.
    const native = await h.api.threads.start({ hidden: true })
    const quick = await h.api.completeModel({ thread: native.id, tier: 'thread' })
    expect(quick).toMatch(/^faux\//)
    await h.peer.call('settings.set', { key: 'agent.quick', value: quick })
    expect(await h.api.completeModel({ thread: leadThread.id, tier: 'quick' })).toBe(quick)
    expect(await h.api.complete({ thread: leadThread.id, tier: 'quick', system: 's', prompt: 'Group me' })).toMatchObject({ text: 'echo: Group me', model: quick })
    await expect(h.api.complete({ thread: leadThread.id, tier: 'thread', system: 's', prompt: 'p' })).rejects.toMatchObject({ kind: 'no_model' })
    // One that isn't offered is said, never stood in for.
    await h.peer.call('providers.save', { name: 'Fast Lab', baseUrl: 'http://127.0.0.1:9/v1', models: ['fast-1'] })
    await h.peer.call('settings.set', { key: 'agent.quick', value: 'fast-lab/fast-1' })
    await h.peer.call('providers.remove', { provider: 'fast-lab' })
    await expect(h.api.completeModel({ thread: leadThread.id, tier: 'quick' })).rejects.toMatchObject({ kind: 'no_model', message: "The Quick model fast-lab/fast-1 isn't available here" })
    await h.peer.call('settings.set', { key: 'agent.quick', value: null })

    // When Claude Agent signs out, starting bundled Lead (default or explicit) fails with model_unavailable — never falls back to `faux`.
    claudeState = 'out'
    await expect(h.peer.call('thread.start', { profile: 'lead', prompt: 'Should fail' })).rejects.toMatchObject({ kind: 'model_unavailable' })
    await expect(h.peer.call('thread.start', { profile: 'lead', model: 'claude-agent/sonnet', prompt: 'Should fail' })).rejects.toMatchObject({ kind: 'model_unavailable' })

    // If the claude-agent extension is switched off, sending to the existing Lead-on-Claude thread fails — never falls back to `faux`.
    claudeState = 'in'
    await h.peer.call('settings.set', { key: 'extensions.claude-agent', value: false })
    await expect(h.peer.call('thread.send', { thread: leadThread.id, text: 'After disable' })).rejects.toThrow(/runs on claude-agent, which isn't on here/)
  })

  it('honors noProfile:true on external agents without generating/loading vendor profiles, blocks decoy Lead-extending profiles and lane/board/thread tools, and persists across restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'superego-noprofile-ext-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const h1 = await openHarness({ dataDir: root })

    const cases = [
      { kind: 'claude-agent', profileName: 'claude', model: 'claude-agent/sonnet', getVendor: (h: typeof h1) => h.claude },
      { kind: 'antigravity-agent', profileName: 'antigravity', model: 'antigravity-agent/gemini-pro', getVendor: (h: typeof h1) => h.agy },
    ] as const

    // 1. Before any vendor profile exists on disk, noProfile:true resolves and starts profile-free without generating a profile.
    for (const c of cases) {
      const pred = await h1.peer.call<ThreadResolution>('thread.resolve', {
        cwd: h1.root, model: c.model, noProfile: true, without: ['thread-tools'],
      })
      expect(pred).toMatchObject({
        available: true,
        profileFrom: 'none',
        agent: c.kind,
        model: c.model,
        modelFrom: 'explicit',
      })
      expect(pred.profile).toBeUndefined()

      const started = await h1.api.threads.start({
        cwd: h1.root, model: c.model, noProfile: true, without: ['thread-tools'], prompt: `Fresh ${c.kind}`,
      })
      const done = await h1.waitDone(started.id)
      expect(done.profile).toBeUndefined()
      expect(done.agent?.kind).toBe(c.kind)
      expect(done.chosen?.model).toBe(c.model)
      expect(existsSync(join(h1.dataDir, 'profiles', c.profileName, 'profile.ts'))).toBe(false)
      expect(c.getVendor(h1).startedDrafts.at(-1)).toEqual({ agent: c.kind, hasProfile: false })
      const turn = c.getVendor(h1).seenTurns.at(-1)!
      expect(turn.profile).toBeUndefined()
      expect(turn.tools?.filter((t) => /^(lane_|board_|thread_)/.test(t))).toEqual([])
    }

    // 2. Plant decoy same-name user profiles that extend Lead and attempt to re-enable thread-tools (`without: []`).
    for (const c of cases) {
      const dir = join(h1.dataDir, 'profiles', c.profileName)
      mkdirSync(dir, { recursive: true })
      writeFileSync(
        join(dir, 'profile.ts'),
        `export default { extends: 'lead', agent: '${c.kind}', without: [] }\n`,
      )
    }

    const persistedIds: { kind: string; model: string; id: string; getVendor: (h: typeof h1) => typeof h1.claude }[] = []
    for (const c of cases) {
      // Parent Lead thread on this external kind DOES have lane/board tools (proving the decoy's `extends: 'lead'` would leak them if loaded).
      const parent = await h1.peer.call<ThreadInfo>('thread.start', {
        cwd: h1.root, profile: 'lead', model: c.model, prompt: `Parent ${c.kind}`,
      })
      await h1.waitDone(parent.id)
      const parentTools = c.getVendor(h1).seenTurns.at(-1)?.tools ?? []
      expect(parentTools).toContain('lane_start')
      expect(parentTools).toContain('board_read')

      // External Lead child: model + noProfile:true + without:['thread-tools'] must NOT load the decoy profile.
      const childPred = await h1.peer.call<ThreadResolution>('thread.resolve', {
        cwd: h1.root, model: c.model, noProfile: true, without: ['thread-tools'],
      })
      expect(childPred).toMatchObject({ available: true, profileFrom: 'none', agent: c.kind, model: c.model })
      expect(childPred.profile).toBeUndefined()

      const child = await h1.api.threads.start({
        cwd: h1.root, parent: parent.id, model: c.model, noProfile: true, without: ['thread-tools'], prompt: `Child ${c.kind}`,
      })
      const childDone = await h1.waitDone(child.id)
      expect(childDone.profile).toBeUndefined()
      expect(childDone.agent?.kind).toBe(c.kind)
      expect(childDone.chosen?.model).toBe(c.model)
      expect(c.getVendor(h1).startedDrafts.at(-1)).toEqual({ agent: c.kind, hasProfile: false })
      const childTurn = c.getVendor(h1).seenTurns.at(-1)!
      expect(childTurn.profile).toBeUndefined()
      expect(childTurn.tools?.filter((t) => /^(lane_|board_|thread_)/.test(t))).toEqual([])
      persistedIds.push({ kind: c.kind, model: c.model, id: child.id, getVendor: c.getVendor })

      // Existing named vendor start (without noProfile:true) still loads the named vendor profile as before.
      const named = await h1.peer.call<ThreadInfo>('thread.start', {
        cwd: h1.root, model: c.model, prompt: `Named ${c.kind}`,
      })
      const namedDone = await h1.waitDone(named.id)
      expect(namedDone.profile).toMatchObject({ name: c.profileName, scope: 'user' })
      expect(namedDone.agent?.kind).toBe(c.kind)

      // Excluding the vendor kind via `without` with `noProfile: true` still refuses upfront.
      await expect(h1.peer.call('thread.start', {
        cwd: h1.root, model: c.model, noProfile: true, without: [c.kind],
      })).rejects.toThrow(new RegExp(`runs on ${c.kind}, which isn't here`))
    }

    // 3. Persistence across daemon restart: profile-free children stay profile-free on their persisted external kind/model.
    await h1.stopDaemon()
    const h2 = await openHarness({ dataDir: root })
    for (const item of persistedIds) {
      const resumed = (await h2.peer.call<{ thread: ThreadInfo }>('thread.read', { thread: item.id })).thread
      expect(resumed.profile).toBeUndefined()
      expect(resumed.agent?.kind).toBe(item.kind)
      expect(resumed.chosen?.model).toBe(item.model)

      await h2.peer.call('thread.send', { thread: item.id, text: `After restart ${item.kind}` })
      await until(async () => (await h2.peer.call<{ thread: ThreadInfo }>('thread.read', { thread: item.id })).thread.status.msg === `${item.kind}[${item.model}]: After restart ${item.kind}`)
      const afterTurn = item.getVendor(h2).seenTurns.at(-1)!
      expect(afterTurn.profile).toBeUndefined()
      expect(afterTurn.tools?.filter((t) => /^(lane_|board_|thread_)/.test(t))).toEqual([])
    }
  })

  it('matches thread.resolve and thread.start for conversation:true without explicit profile even when the folder has a distinct default profile', async () => {
    const h = await openHarness({ nativeModel: 'faux' })
    const projectDir = join(h.root, 'conv-proj')
    mkdirSync(projectDir, { recursive: true })

    // Distinct folder default profile (`scout`, native) vs project conversation profile (`lead`).
    mkdirSync(join(h.dataDir, 'profiles', 'scout'), { recursive: true })
    writeFileSync(join(h.dataDir, 'profiles', 'scout', 'profile.ts'), 'export default {}\n')
    const proj = await h.peer.call<Project>('project.create', { path: projectDir })
    expect(proj.conversationProfile).toBe('lead')
    await h.peer.call('profile.setDefault', { id: proj.id, profile: 'scout' })

    // 1. Native default: conversation:true resolves and starts `app:lead` (not `scout`), while plain start uses `scout`.
    const nativeInput = { cwd: projectDir, conversation: true }
    const nativePred = await h.peer.call<ThreadResolution>('thread.resolve', nativeInput)
    expect(nativePred).toMatchObject({
      available: true,
      profile: { name: 'lead', scope: 'app' },
      profileFrom: 'conversation',
    })
    expect(nativePred.agent).toBeUndefined()

    const nativeConv = await h.peer.call<ThreadInfo>('thread.start', { ...nativeInput, prompt: 'Native conv' })
    const nativeConvDone = await h.waitDone(nativeConv.id)
    expect(nativeConvDone.profile).toMatchObject({ name: nativePred.profile?.name, scope: nativePred.profile?.scope })
    expect(nativeConvDone.agent).toBeUndefined()

    const plainThread = await h.peer.call<ThreadInfo>('thread.start', { cwd: projectDir, prompt: 'Plain folder default' })
    const plainDone = await h.waitDone(plainThread.id)
    expect(plainDone.profile).toMatchObject({ name: 'scout', scope: 'user' })
    expect(plainDone.agent).toBeUndefined()

    // 2. External vendor machine default: conversation:true resolves and starts `app:lead` on Claude Agent, matching prediction.
    await h.peer.call('settings.set', { key: 'agent.model', value: 'claude-agent/sonnet' })
    const vendorPred = await h.peer.call<ThreadResolution>('thread.resolve', nativeInput)
    expect(vendorPred).toMatchObject({
      available: true,
      profile: { name: 'lead', scope: 'app' },
      profileFrom: 'conversation',
      agent: 'claude-agent',
      model: 'claude-agent/sonnet',
      flexibleRole: true,
    })

    const vendorConv = await h.peer.call<ThreadInfo>('thread.start', { ...nativeInput, prompt: 'Vendor conv' })
    const vendorConvDone = await h.waitDone(vendorConv.id)
    expect(vendorConvDone.profile).toMatchObject({ name: vendorPred.profile?.name, scope: vendorPred.profile?.scope })
    expect(vendorConvDone.agent?.kind).toBe(vendorPred.agent)
    expect(vendorConvDone.chosen?.model).toBe(vendorPred.model)
  })

  it('checks menu health for pinned vendor profiles on Default/no explicit model without repeated probes, native fallback, or breaking menu-less agent kinds', async () => {
    let claudeState: KindState = 'out'
    let agyState: KindState = 'out'
    // Configure an unrelated native provider (`faux`) to prove unavailable pinned vendor profiles never fall back to native.
    const h = await openHarness({
      nativeModel: 'faux',
      claudeState: () => claudeState,
      agyState: () => agyState,
      withMenuLess: true,
    })

    // Named vendor profiles + custom pinned profiles + menu-less custom agentKind profile.
    for (const [name, agent] of [
      ['claude', 'claude-agent'],
      ['my-claude', 'claude-agent'],
      ['antigravity', 'antigravity-agent'],
      ['my-agy', 'antigravity-agent'],
      ['my-headless', 'headless-agent'],
    ] as const) {
      mkdirSync(join(h.dataDir, 'profiles', name), { recursive: true })
      writeFileSync(join(h.dataDir, 'profiles', name, 'profile.ts'), `export default { agent: '${agent}' }\n`)
    }

    // Wait for daemon startup's initial background `agentMenus()` call to settle before counting probes.
    await until(() => h.claude.menuProbes > 0 && h.agy.menuProbes > 0)

    // 1. Signed-out vendor CLIs: both named and custom pinned profiles with no explicit model fail in resolve & start,
    //    with a single probe of ONLY the resolved kind and no native fallback.
    for (const c of [
      { profile: 'claude', kind: 'claude-agent', msg: "Claude Agent isn't signed in here", vendor: h.claude, other: h.agy },
      { profile: 'my-claude', kind: 'claude-agent', msg: "Claude Agent isn't signed in here", vendor: h.claude, other: h.agy },
      { profile: 'antigravity', kind: 'antigravity-agent', msg: "Antigravity isn't signed in here", vendor: h.agy, other: h.claude },
      { profile: 'my-agy', kind: 'antigravity-agent', msg: "Antigravity isn't signed in here", vendor: h.agy, other: h.claude },
    ] as const) {
      h.claude.resetProbes()
      h.agy.resetProbes()
      const pred = await h.peer.call<ThreadResolution>('thread.resolve', { profile: c.profile })
      expect(pred).toMatchObject({
        available: false,
        unavailable: { kind: 'model_unavailable', message: c.msg },
      })
      expect(c.vendor.menuProbes).toBe(1)
      expect(c.other.menuProbes).toBe(0)

      h.claude.resetProbes()
      h.agy.resetProbes()
      await expect(h.peer.call('thread.start', { profile: c.profile, prompt: 'Should fail' }))
        .rejects.toMatchObject({ kind: 'model_unavailable', message: c.msg })
      expect(c.vendor.menuProbes).toBe(1)
      expect(c.other.menuProbes).toBe(0)
    }

    // 2. Not-installed vendor CLIs: custom pinned profiles with no explicit model also fail with `model_unavailable`.
    claudeState = 'gone'
    agyState = 'gone'
    for (const [profile, msg] of [
      ['my-claude', "Claude Agent isn't installed here"],
      ['my-agy', "Antigravity isn't installed here"],
    ] as const) {
      const pred = await h.peer.call<ThreadResolution>('thread.resolve', { profile })
      expect(pred).toMatchObject({
        available: false,
        unavailable: { kind: 'model_unavailable', message: msg },
      })
      await expect(h.peer.call('thread.start', { profile, prompt: 'Gone' }))
        .rejects.toMatchObject({ kind: 'model_unavailable', message: msg })
    }

    // 3. Healthy vendor CLIs: pinned profiles on Default model predict available and start on their vendor runtime,
    //    probing only their own kind once per resolution (and explicit-model resolution also probes only once).
    claudeState = 'in'
    agyState = 'in'
    for (const c of [
      { profile: 'my-claude', kind: 'claude-agent', explicitModel: 'claude-agent/sonnet', vendor: h.claude, other: h.agy },
      { profile: 'my-agy', kind: 'antigravity-agent', explicitModel: 'antigravity-agent/gemini-pro', vendor: h.agy, other: h.claude },
    ] as const) {
      h.claude.resetProbes()
      h.agy.resetProbes()
      const pred = await h.peer.call<ThreadResolution>('thread.resolve', { profile: c.profile })
      expect(pred).toMatchObject({
        available: true,
        profile: { name: c.profile, scope: 'user' },
        agent: c.kind,
      })
      expect(c.vendor.menuProbes).toBe(1)
      expect(c.other.menuProbes).toBe(0)

      // Explicit model on the same pinned profile also probes its own kind once (no duplicate kindOfModel + kindUnavailable probe).
      h.claude.resetProbes()
      h.agy.resetProbes()
      const explicitPred = await h.peer.call<ThreadResolution>('thread.resolve', { profile: c.profile, model: c.explicitModel })
      expect(explicitPred).toMatchObject({ available: true, agent: c.kind, model: c.explicitModel })
      expect(c.vendor.menuProbes).toBe(1)
      expect(c.other.menuProbes).toBe(0)

      const started = await h.peer.call<ThreadInfo>('thread.start', { profile: c.profile, prompt: `Healthy ${c.profile}` })
      const done = await h.waitDone(started.id)
      expect(done.profile).toMatchObject({ name: c.profile, scope: 'user' })
      expect(done.agent?.kind).toBe(c.kind)
      expect(done.status.msg).toBe(`${c.kind}[default]: Healthy ${c.profile}`)
    }

    // 4. Extensions registered without a menu are respected as available (no menu probe required, no native fallback).
    h.claude.resetProbes()
    h.agy.resetProbes()
    const headlessPred = await h.peer.call<ThreadResolution>('thread.resolve', { profile: 'my-headless' })
    expect(headlessPred).toMatchObject({
      available: true,
      profile: { name: 'my-headless', scope: 'user' },
      agent: 'headless-agent',
    })
    expect(h.claude.menuProbes).toBe(0)
    expect(h.agy.menuProbes).toBe(0)

    const headlessStarted = await h.peer.call<ThreadInfo>('thread.start', { profile: 'my-headless', prompt: 'Go headless' })
    const headlessDone = await h.waitDone(headlessStarted.id)
    expect(headlessDone.agent?.kind).toBe('headless-agent')
    expect(headlessDone.status.msg).toBe('headless-agent: ok')
  })

  it('preserves vendor model_unavailable reasons for explicit models after CLI removal, timeout, or empty unavailable menu, while keeping stale models on healthy menus distinct', async () => {
    let claudeState: KindState = 'gone'
    let agyState: KindState = 'gone'
    // Native provider configured: neither unavailable vendor models nor stale unlisted models may fall back to native.
    const h = await openHarness({
      nativeModel: 'faux',
      claudeState: () => claudeState,
      agyState: () => agyState,
    })

    // Wait for daemon startup's initial background `agentMenus()` call to settle before counting probes.
    await until(() => h.claude.menuProbes > 0 && h.agy.menuProbes > 0)

    const agents = [
      { kind: 'claude-agent', profileName: 'claude', model: 'claude-agent/sonnet', stale: 'claude-agent/retired', title: 'Claude Agent', vendor: h.claude, other: h.agy },
      { kind: 'antigravity-agent', profileName: 'antigravity', model: 'antigravity-agent/gemini-pro', stale: 'antigravity-agent/retired', title: 'Antigravity', vendor: h.agy, other: h.claude },
    ] as const

    // 1. CLI removed (`{ unavailable }`, no menu) and unavailable menu with empty model list (`{ models: [], unavailable }`):
    //    preserve exact `model_unavailable` reason via both `thread.resolve` and `thread.start`, probing once with no disk side effects.
    for (const [state, msgOf] of [
      ['gone', (t: string) => `${t} isn't installed here`],
      ['out-empty', (t: string) => `${t} isn't signed in here`],
    ] as const) {
      claudeState = state
      agyState = state
      for (const a of agents) {
        const expected = msgOf(a.title)
        h.claude.resetProbes()
        h.agy.resetProbes()
        const pred = await h.peer.call<ThreadResolution>('thread.resolve', { model: a.model })
        expect(pred).toMatchObject({
          available: false,
          unavailable: { kind: 'model_unavailable', message: expected },
        })
        expect(a.vendor.menuProbes).toBe(1)
        expect(a.other.menuProbes).toBe(0)
        expect(existsSync(join(h.dataDir, 'profiles', a.profileName, 'profile.ts'))).toBe(false)

        h.claude.resetProbes()
        h.agy.resetProbes()
        await expect(h.peer.call('thread.start', { model: a.model, prompt: 'Should fail' }))
          .rejects.toMatchObject({ kind: 'model_unavailable', message: expected })
        expect(a.vendor.menuProbes).toBe(1)
        expect(a.other.menuProbes).toBe(0)
        expect(existsSync(join(h.dataDir, 'profiles', a.profileName, 'profile.ts'))).toBe(false)
      }
    }

    // Machine-default vendor model with an unavailable empty menu also preserves the vendor reason (not "has no model").
    claudeState = 'in'
    await h.peer.call('agent.models', {})
    await h.peer.call('settings.set', { key: 'agent.model', value: 'claude-agent/sonnet' })
    claudeState = 'out-empty'
    const defPred = await h.peer.call<ThreadResolution>('thread.resolve', {})
    expect(defPred).toMatchObject({
      available: false,
      unavailable: { kind: 'model_unavailable', message: "Claude Agent isn't signed in here" },
    })
    await expect(h.peer.call('thread.start', { prompt: 'Should fail' }))
      .rejects.toMatchObject({ kind: 'model_unavailable', message: "Claude Agent isn't signed in here" })
    await h.peer.call('settings.set', { key: 'agent.model', value: null })

    // 2. Menu probe timeout (`{ kind, unavailable }`, no menu): preserves timeout `model_unavailable` reason for both agents.
    claudeState = 'late'
    agyState = 'late'
    h.claude.resetProbes()
    h.agy.resetProbes()
    const [claudeTimeoutPred, agyTimeoutPred] = await Promise.all([
      h.peer.call<ThreadResolution>('thread.resolve', { model: 'claude-agent/sonnet' }),
      h.peer.call<ThreadResolution>('thread.resolve', { model: 'antigravity-agent/gemini-pro' }),
    ])
    expect(claudeTimeoutPred).toMatchObject({
      available: false,
      unavailable: { kind: 'model_unavailable', message: "Claude Agent didn't say in 3s whether it can run here" },
    })
    expect(agyTimeoutPred).toMatchObject({
      available: false,
      unavailable: { kind: 'model_unavailable', message: "Antigravity didn't say in 3s whether it can run here" },
    })
    expect(h.claude.menuProbes).toBe(1)
    expect(h.agy.menuProbes).toBe(1)

    h.claude.resetProbes()
    h.agy.resetProbes()
    await Promise.all([
      expect(h.peer.call('thread.start', { model: 'claude-agent/sonnet', prompt: 'Timed out' }))
        .rejects.toMatchObject({ kind: 'model_unavailable', message: "Claude Agent didn't say in 3s whether it can run here" }),
      expect(h.peer.call('thread.start', { model: 'antigravity-agent/gemini-pro', prompt: 'Timed out' }))
        .rejects.toMatchObject({ kind: 'model_unavailable', message: "Antigravity didn't say in 3s whether it can run here" }),
    ])
    expect(h.claude.menuProbes).toBe(1)
    expect(h.agy.menuProbes).toBe(1)
    expect(existsSync(join(h.dataDir, 'profiles', 'claude', 'profile.ts'))).toBe(false)
    expect(existsSync(join(h.dataDir, 'profiles', 'antigravity', 'profile.ts'))).toBe(false)

    // 3. Stale unlisted models on healthy menus stay distinct (`invalid`, not `model_unavailable`), with no native fallback.
    claudeState = 'in'
    agyState = 'in'
    for (const a of agents) {
      h.claude.resetProbes()
      h.agy.resetProbes()
      const stalePred = await h.peer.call<ThreadResolution>('thread.resolve', { model: a.stale })
      expect(stalePred).toMatchObject({
        available: false,
        unavailable: { kind: 'invalid' },
      })
      expect(stalePred.unavailable?.message).toContain(a.stale)
      expect(a.vendor.menuProbes).toBe(1)
      expect(a.other.menuProbes).toBe(0)

      h.claude.resetProbes()
      h.agy.resetProbes()
      await expect(h.peer.call('thread.start', { model: a.stale, prompt: 'Stale' }))
        .rejects.toMatchObject({ kind: 'invalid' })
      expect(a.vendor.menuProbes).toBe(1)
      expect(a.other.menuProbes).toBe(0)
    }
  })

  it('inherits declared multi-runtime agent sets through extends (user, allowed project, transitive) and supports opting out or pinning', async () => {
    const h = await openHarness({ nativeModel: 'faux', withOther: true })
    await h.peer.call('settings.set', { key: 'agent.model', value: 'antigravity-agent/gemini-pro' })

    // 1. User `lead` extending `app:lead` with prompt-only additions preserves flexibleRole and runs on Antigravity & Claude.
    const userLeadDir = join(h.dataDir, 'profiles', 'lead')
    mkdirSync(userLeadDir, { recursive: true })
    writeFileSync(join(userLeadDir, 'profile.ts'), "export default { extends: 'app:lead', prompt: 'User rebase rule.' }\n")

    const userPred = await h.peer.call<ThreadResolution>('thread.resolve', { profile: 'lead' })
    expect(userPred).toMatchObject({
      available: true,
      profile: { name: 'lead', scope: 'user' },
      agent: 'antigravity-agent',
      model: 'antigravity-agent/gemini-pro',
      modelFrom: 'machine',
      flexibleRole: true,
    })

    const userOnAgy = await h.peer.call<ThreadInfo>('thread.start', { profile: 'lead', prompt: 'User lead on agy' })
    const userOnAgyDone = await h.waitDone(userOnAgy.id)
    expect(userOnAgyDone.profile).toMatchObject({ name: 'lead', scope: 'user' })
    expect(userOnAgyDone.agent?.kind).toBe('antigravity-agent')
    expect(userOnAgyDone.chosen?.model).toBe('antigravity-agent/gemini-pro')
    expect(h.agy.seenTurns.at(-1)?.tools).toContain('lane_start')

    const userOnClaude = await h.peer.call<ThreadInfo>('thread.start', {
      profile: 'lead', model: 'claude-agent/sonnet', prompt: 'User lead on claude',
    })
    const userOnClaudeDone = await h.waitDone(userOnClaude.id)
    expect(userOnClaudeDone.profile).toMatchObject({ name: 'lead', scope: 'user' })
    expect(userOnClaudeDone.agent?.kind).toBe('claude-agent')
    expect(userOnClaudeDone.chosen?.model).toBe('claude-agent/sonnet')

    // thread.setProfile onto user:lead extending app:lead keeps an existing vendor thread's runtime and model.
    const existingAgy = await h.peer.call<ThreadInfo>('thread.start', { model: 'antigravity-agent/gemini-pro', prompt: 'Before switch' })
    await h.waitDone(existingAgy.id)
    await h.peer.call('thread.setProfile', { thread: existingAgy.id, profile: 'lead' })
    const switched = (await h.peer.call<{ thread: ThreadInfo }>('thread.read', { thread: existingAgy.id })).thread
    expect(switched.profile).toMatchObject({ name: 'lead', scope: 'user' })
    expect(switched.agent?.kind).toBe('antigravity-agent')
    expect(switched.chosen?.model).toBe('antigravity-agent/gemini-pro')

    // 2. Project `lead` extending `user:lead` (transitively extending `app:lead`) enforces project allowance, then preserves flexibleRole.
    const projDir = join(h.root, 'proj-lead')
    const projLeadDir = join(projDir, '.superego', 'profiles', 'lead')
    mkdirSync(projLeadDir, { recursive: true })
    writeFileSync(join(projLeadDir, 'profile.ts'), "export default { extends: 'user:lead', prompt: 'Project rule.' }\n")

    const unallowedPred = await h.peer.call<ThreadResolution>('thread.resolve', { cwd: projDir, profile: 'lead' })
    expect(unallowedPred).toMatchObject({ available: false, unavailable: { kind: 'profile_not_allowed' } })
    await expect(h.peer.call('thread.start', { cwd: projDir, profile: 'lead' })).rejects.toMatchObject({ kind: 'profile_not_allowed' })

    await h.peer.call('profile.allow', { cwd: projDir, name: 'lead' })
    const allowedPred = await h.peer.call<ThreadResolution>('thread.resolve', {
      cwd: projDir, profile: 'lead', model: 'antigravity-agent/gemini-pro',
    })
    expect(allowedPred).toMatchObject({
      available: true,
      profile: { name: 'lead', scope: 'project' },
      agent: 'antigravity-agent',
      model: 'antigravity-agent/gemini-pro',
      flexibleRole: true,
    })
    const projStarted = await h.peer.call<ThreadInfo>('thread.start', {
      cwd: projDir, profile: 'lead', model: 'antigravity-agent/gemini-pro', prompt: 'Project lead',
    })
    const projDone = await h.waitDone(projStarted.id)
    expect(projDone.profile).toMatchObject({ name: 'lead', scope: 'project' })
    expect(projDone.agent?.kind).toBe('antigravity-agent')

    // 3. Opting a Lead derivative back to native Superego via `agent: 'superego'` removes flexibleRole and rejects vendor models.
    const nativeLeadDir = join(h.dataDir, 'profiles', 'native-lead')
    mkdirSync(nativeLeadDir, { recursive: true })
    writeFileSync(join(nativeLeadDir, 'profile.ts'), "export default { extends: 'app:lead', agent: 'superego' }\n")
    const nativeLeadPred = await h.peer.call<ThreadResolution>('thread.resolve', { profile: 'native-lead' })
    expect(nativeLeadPred).toMatchObject({ available: true, profile: { name: 'native-lead', scope: 'user' } })
    expect(nativeLeadPred.agent).toBeUndefined()
    expect(nativeLeadPred.flexibleRole).toBeUndefined()
    await expect(h.peer.call('thread.start', { profile: 'native-lead', model: 'antigravity-agent/gemini-pro' }))
      .rejects.toThrow(/runs on superego's own agent, not Antigravity/)

    // 4. A `model` of one listed kind settles on that kind, and no more: `model` itself is for Superego's own agent.
    const claudeLeadDir = join(h.dataDir, 'profiles', 'claude-lead')
    mkdirSync(claudeLeadDir, { recursive: true })
    writeFileSync(join(claudeLeadDir, 'profile.ts'), "export default { extends: 'app:lead', model: 'claude-agent/sonnet' }\n")
    const claudeLeadPred = await h.peer.call<ThreadResolution>('thread.resolve', { profile: 'claude-lead' })
    expect(claudeLeadPred).toMatchObject({
      available: true, profile: { name: 'claude-lead', scope: 'user' }, agent: 'claude-agent', agents: ['claude-agent'], modelFrom: 'none',
    })
    expect(claudeLeadPred.model).toBeUndefined()
    expect(claudeLeadPred.flexibleRole).toBeUndefined()
    await expect(h.peer.call('thread.start', { profile: 'claude-lead', model: 'antigravity-agent/gemini-pro' }))
      .rejects.toThrow(/runs on Claude Agent, not Antigravity/)

    // 5. Non-Lead custom multi-runtime and external-only profiles work declaratively without special-casing `lead`.
    const reviewerDir = join(h.dataDir, 'profiles', 'reviewer')
    mkdirSync(reviewerDir, { recursive: true })
    writeFileSync(join(reviewerDir, 'profile.ts'), "export default { agent: ['superego', 'claude-agent', 'antigravity-agent'], prompt: 'Review carefully.' }\n")
    const reviewerPred = await h.peer.call<ThreadResolution>('thread.resolve', { profile: 'reviewer' })
    expect(reviewerPred).toMatchObject({
      available: true,
      profile: { name: 'reviewer', scope: 'user' },
      agent: 'antigravity-agent',
      model: 'antigravity-agent/gemini-pro',
      flexibleRole: true,
    })

    const externalOnlyDir = join(h.dataDir, 'profiles', 'vendors-only')
    mkdirSync(externalOnlyDir, { recursive: true })
    writeFileSync(join(externalOnlyDir, 'profile.ts'), "export default { agent: ['claude-agent', 'antigravity-agent'] }\n")
    const extPred = await h.peer.call<ThreadResolution>('thread.resolve', { profile: 'vendors-only', model: 'claude-agent/sonnet' })
    expect(extPred).toMatchObject({ available: true, agent: 'claude-agent', model: 'claude-agent/sonnet', flexibleRole: true })
    // With native machine default (no external default), external-only refuses native Superego instead of falling back.
    await h.peer.call('settings.set', { key: 'agent.model', value: null })
    await expect(h.peer.call('thread.start', { profile: 'vendors-only', prompt: 'Nope' }))
      .rejects.toThrow(/can't run on superego's own agent/)
    const nativeModel = (await h.peer.call<{ models: { value: string }[] }>('agent.models', {})).models[0]!.value
    await expect(h.peer.call('thread.start', { profile: 'vendors-only', model: nativeModel, prompt: 'Nope' }))
      .rejects.toThrow(/can't run on superego's own agent/)
  })

  it('refuses a malformed agent as it loads, and leaves a kind pinned over a Superego model as it is', async () => {
    const h = await openHarness({ nativeModel: 'faux' })

    // 1. Malformed `agent` values fail at profile load time.
    for (const [name, value] of [
      ['bad-empty-str', "''"],
      ['bad-empty-arr', '[]'],
      ['bad-blank-item', "['superego', '  ']"],
    ] as const) {
      const dir = join(h.dataDir, 'profiles', name)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'profile.ts'), `export default { agent: ${value} }\n`)
      await expect(h.peer.call('profile.reload', { name })).rejects.toMatchObject({ kind: 'invalid' })
    }

    // 2. One kind alone is the profile's, whatever its model: a Superego one (as inherited from yours) doesn't apply.
    const nativeModel = (await h.peer.call<{ models: { value: string }[] }>('agent.models', {})).models[0]!.value
    const write = (name: string, body: string) => {
      mkdirSync(join(h.dataDir, 'profiles', name), { recursive: true })
      writeFileSync(join(h.dataDir, 'profiles', name, 'profile.ts'), `export default ${body}\n`)
    }
    write('mine', `{ model: ${JSON.stringify(nativeModel)} }`)
    write('pinned', "{ extends: 'user:mine', agent: 'claude-agent' }")
    expect(await h.peer.call('thread.resolve', { profile: 'pinned' })).toMatchObject({ available: true, agent: 'claude-agent', modelFrom: 'none' })
    const started = await h.peer.call<ThreadInfo>('thread.start', { profile: 'pinned', prompt: 'Hi' })
    expect((await h.waitDone(started.id)).agent?.kind).toBe('claude-agent')
  })

  it("never takes a profile's model as another kind of agent's thread's own: starting, switching or cleared", async () => {
    const h = await openHarness({ nativeModel: 'faux' })
    const nativeModel = (await h.peer.call<{ models: { value: string }[] }>('agent.models', {})).models[0]!.value
    const write = (name: string, body: string) => {
      mkdirSync(join(h.dataDir, 'profiles', name), { recursive: true })
      writeFileSync(join(h.dataDir, 'profiles', name, 'profile.ts'), `export default ${body}\n`)
    }
    const read = async (id: string) => (await h.peer.call<{ thread: ThreadInfo }>('thread.read', { thread: id })).thread
    write('one', "{ agent: 'claude-agent', model: 'claude-agent/sonnet', thinking: 'high' }")
    write('two', "{ extends: 'app:lead', model: 'claude-agent/retired' }")
    write('native', `{ extends: 'app:lead', model: ${JSON.stringify(nativeModel)} }`)

    // As it starts: the thread chose nothing, so the agent's own profile key (its model and effort) applies.
    expect(await h.peer.call('thread.resolve', { profile: 'one' })).toMatchObject({ available: true, agent: 'claude-agent', modelFrom: 'none' })
    const { id } = await h.peer.call<ThreadInfo>('thread.start', { profile: 'one', prompt: 'Hi' })
    let info = await h.waitDone(id)
    expect(info).toMatchObject({ agent: { kind: 'claude-agent' }, model: "Claude Agent's default", modelFrom: 'machine' })
    expect(info.chosen).toBeUndefined()
    expect(h.claude.seenTurns.at(-1)).not.toHaveProperty('model')
    // What isn't applied is said, where the profile's problems are.
    expect((await h.peer.call<ProfileInfo[]>('profile.list', {})).find((p) => p.name === 'one')!.problems).toEqual([expect.stringContaining('model: claude-agent/sonnet')])

    // Between profiles of one kind, and with a model of its own, which stays until it's cleared.
    await h.peer.call('thread.setProfile', { thread: id, profile: 'two' })
    expect((await read(id)).chosen).toBeUndefined()
    await h.peer.call('thread.setModel', { thread: id, model: 'claude-agent/sonnet', thinking: 'low' })
    await h.peer.call('thread.setProfile', { thread: id, profile: 'one' })
    expect((await read(id)).chosen).toEqual({ model: 'claude-agent/sonnet', thinking: 'low' })
    await h.peer.call('thread.setModel', { thread: id, model: null })
    info = await read(id)
    expect(info).toMatchObject({ model: "Claude Agent's default", modelFrom: 'machine' })
    expect(info.chosen).toBeUndefined()

    // Onto another kind, as a thread with no conversation can move.
    const empty = await h.peer.call<ThreadInfo>('thread.start', {})
    await h.peer.call('thread.setProfile', { thread: empty.id, profile: 'two' })
    info = await read(empty.id)
    expect(info.agent?.kind).toBe('claude-agent')
    expect(info.chosen).toBeUndefined()

    // Superego's own agent follows its profile's, and a thread's own pick is still over any profile's.
    await h.peer.call('thread.setProfile', { thread: empty.id, profile: 'native' })
    info = await read(empty.id)
    expect(info).toMatchObject({ modelFrom: 'profile' })
    expect(info.agent).toBeUndefined()
    expect(info.chosen).toBeUndefined()
    expect(await h.peer.call('thread.resolve', { profile: 'one', model: 'claude-agent/sonnet' })).toMatchObject({ model: 'claude-agent/sonnet', modelFrom: 'explicit' })
  })

  it("lists what loaded profiles run on as their files are now, and runs none of their modules to say so", async () => {
    const h = await openHarness({ nativeModel: 'faux' })
    const write = (dir: string, body: string) => {
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'profile.ts'), `${body}\n`)
    }
    const projDir = join(h.root, 'proj-list')
    const mine = (name: string) => join(h.dataDir, 'profiles', name)
    const ran = join(h.root, 'ran')
    const running = `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(ran)}, 'ran')\n`
    write(mine('hangs'), `${running}await new Promise(() => {})\nexport default {}`)
    write(mine('lead'), "export default { extends: 'app:lead', prompt: 'User rule.' }")
    write(join(projDir, '.superego', 'profiles', 'proj-lead'), `${running}export default { extends: 'app:lead' }`)
    const list = () => h.peer.call<ProfileInfo[]>('profile.list', { cwd: projDir })
    const listed = async (name: string) => (await list()).find((p) => p.name === name)!

    // Not loaded: not known, for one that hangs, one that's fine, or a project's, allowed or not. Nothing waited for.
    await h.peer.call('profile.allow', { cwd: projDir, name: 'proj-lead' })
    const all = await Promise.race([list(), new Promise<never>((_, reject) => { setTimeout(() => reject(new Error('profile.list waited on a profile')), 5_000).unref() })])
    expect(all.map((p) => [p.name, p.allowed, p.agents])).toEqual([
      ['proj-lead', true, undefined], ['hangs', true, undefined], ['lead', true, undefined],
    ])
    expect(existsSync(ran)).toBe(false)

    // Resolving loads it and says; the list then does too, until its files change.
    const flexible = ['superego', 'claude-agent', 'antigravity-agent']
    for (const [body, agents] of [
      ["{ extends: 'app:lead' }", flexible],
      ["{ extends: 'app:lead', agent: 'claude-agent' }", ['claude-agent']],
      ["{ extends: 'app:lead', agent: undefined }", ['superego']],
    ] as const) {
      write(mine('lead'), `export default ${body}`)
      expect((await listed('lead')).agents).toBeUndefined()
      const resolved = await h.peer.call<ThreadResolution>('thread.resolve', { profile: 'lead' })
      expect(resolved.agents).toEqual(agents)
      expect(await listed('lead')).toMatchObject({ agents })
      expect((await listed('lead')).agent).toBe(resolved.agent)
      expect(Boolean(resolved.flexibleRole)).toBe(agents.length > 1)
    }
    // Said too where the model picked isn't one it runs on, for picking another.
    expect(await h.peer.call('thread.resolve', { profile: 'lead', model: 'claude-agent/sonnet' })).toMatchObject({ available: false, agents: ['superego'] })
  })
})
