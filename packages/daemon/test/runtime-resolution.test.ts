// Daemon role/runtime resolution: bundled Lead (`app:lead`) running over an installed Claude Agent or Antigravity
// selected explicitly or by machine default without a separate model provider, persistence across send/resume,
// `thread.resolve` draft/project predictions, intact custom/pinned/hidden/permission boundaries, and zero silent
// provider fallback (including auxiliary `superego.complete` calls). No live inference.
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AssistantEntry, defineTask, type EntryId } from '@earendil-works/pi-durable'
import { defineApp, PROTOCOL_VERSION, type Hello, type Project, type ThreadInfo, type ThreadResolution } from '@superegotools/protocol'
import { connectSocket, defineDaemonExtension, listen, openDaemon, type DaemonApi } from '../src/index.ts'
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

type KindState = 'in' | 'out' | 'gone'

/** Build a fake vendor agent extension (no live inference) that records starting drafts and agentParts calls. */
function fakeVendorAgent(name: string, title: string, profileName: string, models: { value: string; label: string; thinking: string[] }[], getDir: () => string, getState: () => KindState) {
  const startedAgents: (string | undefined)[] = []
  const seenTurns: { id: string; model?: string; thinking?: string; profile?: string; scope?: string }[] = []
  const Runner = defineTask<Record<string, never>, { phase: 'run' }, { entryId: EntryId }>({
    name: `${name}.turn`, version: 1, initial: () => ({ phase: 'run' }),
    phases: {
      run: async (_task, runtime, context) => {
        const view = await runtime.context(runtime.conversationId, context)
        const said = view.messages
          .filter((m) => m.role === 'user')
          .map((m) => typeof m.content === 'string' ? m.content : m.content.map((c) => c.type === 'text' ? c.text : '').join(''))
          .at(-1)
        const last = seenTurns.at(-1)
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
          if (draft.profile?.spec.agent === name) {
            startedAgents.push(draft.profile.spec.agent)
            return { state: { initialized: true } }
          }
          return undefined
        },
      })
      superego.agentKind({
        name,
        runner: Runner,
        menu: () => {
          const st = getState()
          if (st === 'gone') return { unavailable: `${title} isn't installed here` }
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

  return { extension, startedAgents, seenTurns }
}

/** Create a bundled `app:lead` profile directory (no pinned `agent` or `model`, just like `profiles/lead/profile.ts`). */
function makeBundledLeadDir(root: string): string {
  const appProfiles = join(root, 'app-profiles')
  mkdirSync(join(appProfiles, 'lead'), { recursive: true })
  writeFileSync(
    join(appProfiles, 'lead', 'profile.ts'),
    "export default { description: 'Bundled Lead', without: ['thread-tools'], prompt: 'Lead instructions.' }\n",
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

    const extensions = [claude.extension, agy.extension, ...(opts.withOther ? [other.extension] : []), helperExt]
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

    // Project conversation actual start mirrors `convPred`.
    const convStarted = await h.peer.call<ThreadInfo>('thread.start', {
      cwd: projectDir, profile: proj.conversationProfile, conversation: true, prompt: 'Project conv',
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
    await expect(h.peer.call('thread.start', { cwd: projectDir, profile: proj.conversationProfile, conversation: true }))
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

    // When Claude Agent signs out, starting bundled Lead (default or explicit) fails with model_unavailable — never falls back to `faux`.
    claudeState = 'out'
    await expect(h.peer.call('thread.start', { profile: 'lead', prompt: 'Should fail' })).rejects.toMatchObject({ kind: 'model_unavailable' })
    await expect(h.peer.call('thread.start', { profile: 'lead', model: 'claude-agent/sonnet', prompt: 'Should fail' })).rejects.toMatchObject({ kind: 'model_unavailable' })

    // If the claude-agent extension is switched off, sending to the existing Lead-on-Claude thread fails — never falls back to `faux`.
    claudeState = 'in'
    await h.peer.call('settings.set', { key: 'extensions.claude-agent', value: false })
    await expect(h.peer.call('thread.send', { thread: leadThread.id, text: 'After disable' })).rejects.toThrow(/runs on claude-agent, which isn't on here/)
  })
})
