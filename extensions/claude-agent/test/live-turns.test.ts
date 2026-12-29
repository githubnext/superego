// Claude Agent threads' turns, live (see live.ts): a turn and its tool calls, credentials and sign-in, a folder's own
// settings, CLAUDE.md and skills, the model menu, turns at once, and streaming.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ModelCatalog, ThreadInfo } from '@superegotools/protocol'
import { defineDaemonExtension, type ToolCallRecord } from '@superegotools/daemon'
import { githubExtension } from '@superegotools/github/daemon'
import type { GithubFacts } from '@superegotools/github/shared'
import type { TestDaemon } from '@superegotools/sdk/testing'
import { about, ALLOW, CHECK, CLAUDE, SETTINGS, SIGN_IN, SIGNED_OUT, type ProjectFacts } from '../src/shared.ts'
import { api, claude, dir, envs, live, profileOf, start, useClaudeAgent } from './live.ts'

describe.skipIf(!claude)("a Claude Agent thread, on the user's claude against a mock API", () => {
  useClaudeAgent()

  it('runs a turn: the answer streamed in and kept, the thread done; the next turn resumes its session', async () => {
    const d = await start()
    const thread = await d.thread(undefined, { cwd: dir })
    const done = await d.send(thread, 'Say hi')
    expect(done.status.state).toBe('done')
    const saw = (msg: string | undefined) => Number(/^OK \(mock saw (\d+) messages\)$/.exec(msg ?? '')?.[1])
    const first = saw(done.status.msg)
    expect(first).toBeGreaterThan(0)
    const again = await d.send(thread, 'Again')
    // The second turn carried the first's history (its prompt and answer too): the session resumed.
    expect(saw(again.status.msg)).toBeGreaterThan(first + 1)
    const transcript = await d.transcript(thread)
    expect(transcript).toContain(done.status.msg)
    expect(transcript).toContain('"provider":"claude-agent"')
  }, 60_000)

  it('gives a tool call its row, as Superego names the tool, with its result', async () => {
    const d = await start()
    const thread = await d.thread(undefined, { cwd: dir })
    const done = await d.send(thread, `Read ${join(dir, 'notes.txt')}`)
    expect(done.status.state).toBe('done')
    const [call] = await d.toolCalls(thread)
    expect(call).toMatchObject({ name: 'read', args: { path: join(dir, 'notes.txt') }, result: { isError: false } })
    expect(call!.result!.text).toContain('The answer is 42.')
  }, 60_000)

  it("tells extensions' toolCalls of Claude Code's own calls, as Superego names them: GitHub attaches the PR its Bash opened", async () => {
    const URL = 'https://github.com/acme/app/pull/7'
    const heard: ToolCallRecord[] = []
    const watcher = defineDaemonExtension({ name: 'watcher', setup(superego) { superego.toolCalls((record) => { heard.push(record) }) } })
    // No gh here: the pull request is attached as created all the same, looked at once gh is there.
    const github = githubExtension({ env: () => ({ PATH: join(dir, 'no-gh') }) })
    const d = await start({ profile: profileOf({ permissionMode: 'bypassPermissions' }), extensions: [watcher, github] })
    const thread = await d.thread(undefined, { cwd: dir })
    // The command says `gh pr create`, and prints what it would: the URL (a real gh would need a repository and a network).
    const command = `echo 'Creating pull request for feature into main' && echo ${URL} # gh pr create --fill`
    expect((await d.send(thread, `Read ${join(dir, 'notes.txt')} then Run ${command}`)).status.state).toBe('done')
    await d.until(async () => heard.length === 2, 'both calls heard', 10_000)
    expect(heard).toEqual([
      { thread: thread.id, call: { id: expect.any(String), name: 'read', args: { path: join(dir, 'notes.txt') } }, result: { isError: false, text: expect.stringContaining('The answer is 42.') } },
      { thread: thread.id, call: { id: expect.any(String), name: 'bash', args: expect.objectContaining({ command }) }, result: { isError: false, text: expect.stringContaining(URL) } },
    ])
    // Each call's id is its row's in the transcript.
    expect((await d.toolCalls(thread)).map((c) => c.id)).toEqual(heard.map((r) => r.call.id))
    await d.until(async () => ((await d.facts(thread)).github as GithubFacts | undefined)?.prs[0]?.how === 'created', 'the pull request attached, as created', 10_000)
    expect(((await d.facts(thread)).github as GithubFacts).prs[0]).toMatchObject({ key: 'github.com/acme/app#7', url: URL })
  }, 60_000)

  it('runs `claude` without the daemon\'s Anthropic credentials', async () => {
    const d = await start()
    await d.thread('Say hi', { cwd: dir })
    const seen = envs()
    expect(seen.length).toBeGreaterThan(0)
    for (const env of seen) {
      expect(env).not.toMatch(/^ANTHROPIC_/m)
      expect(env).not.toMatch(/^CLAUDE_CODE_OAUTH_TOKEN=/m)
      expect(env).not.toContain('sk-ant-api03-not-for-claude')
    }
  }, 60_000)

  it("waits for Claude Code to be signed in when it isn't, and goes on once it is", async () => {
    writeFileSync(join(dir, 'signed-in'), '')
    const d = await start({ signedIn: 'file' })
    const thread = await d.thread(undefined, { cwd: dir })
    rmSync(join(dir, 'signed-in'), { force: true })
    await d.call('thread.send', { thread: thread.id, text: 'Say hi' })
    await d.until(async () => (await d.info(thread)).status.state === 'blocked', 'the thread waiting for sign-in', 30_000)
    expect((await d.info(thread)).status).toEqual({ state: 'blocked', kind: 'auth', msg: SIGN_IN })
    expect((await d.watch<boolean>(SIGNED_OUT, { scope: thread.id })).value).toBe(true)
    // Signed in (in Claude Code's own way), and looked at again: it goes on where it failed.
    writeFileSync(join(dir, 'signed-in'), '')
    expect(await d.dispatch(CHECK)).toMatchObject({ loggedIn: true })
    await d.until(async () => (await d.info(thread)).status.state === 'done', 'the thread going on', 30_000)
    expect((await d.info(thread)).status.msg).toMatch(/^OK \(mock saw \d+ messages\)$/)
    expect(JSON.stringify(api.requests.at(-1)!.messages)).toContain('Say hi')
  }, 60_000)

  it('keeps the threads waiting for sign-in across a restart: those still waiting go on once signed in, no others', async () => {
    writeFileSync(join(dir, 'signed-in'), '')
    const d = await start({ signedIn: 'file' })
    const waits = await d.thread(undefined, { cwd: dir })
    const archived = await d.thread(undefined, { cwd: dir })
    const sentAgain = await d.thread(undefined, { cwd: dir })
    rmSync(join(dir, 'signed-in'), { force: true })
    const block = async (thread: ThreadInfo, text: string) => {
      await d.call('thread.send', { thread: thread.id, text })
      await d.until(async () => (await d.info(thread)).status.state === 'blocked', `${text}: waiting for sign-in`, 30_000)
    }
    await block(waits, 'Say waited')
    await block(archived, 'Say archived')
    await block(sentAgain, 'Say sent again')
    await d.call('thread.archive', { thread: archived.id })
    await d.restart()
    // Still waiting, as it was.
    await d.until(async () => (await d.info(waits)).status.state === 'blocked', 'the thread waiting again', 10_000)
    expect((await d.info(waits)).status).toEqual({ state: 'blocked', kind: 'auth', msg: SIGN_IN })
    expect((await d.info(sentAgain)).status).toMatchObject({ state: 'blocked', kind: 'auth' })
    // The look at Claude Code as it started is over (it found it signed out), before it's signed in.
    expect(await d.dispatch(CHECK)).toMatchObject({ loggedIn: false })
    // Signed in, and one is sent to again: it no longer waits, and runs only what it's sent.
    const before = api.requests.length
    writeFileSync(join(dir, 'signed-in'), '')
    expect((await d.send(sentAgain, 'Once more')).status.state).toBe('done')
    expect(await d.dispatch(CHECK)).toMatchObject({ loggedIn: true })
    await d.until(async () => (await d.info(waits)).status.state === 'done', 'the thread going on', 30_000)
    expect((await d.info(waits)).status.msg).toMatch(/^OK \(mock saw \d+ messages\)$/)
    // Only the waiting thread went on: the archived one didn't, nor the one sent to again (but for what it was sent).
    expect((await d.idle(sentAgain)).status.state).toBe('done')
    const asked = (text: string) => api.requests.slice(before).filter((r) => JSON.stringify(r.messages).includes(text)).length
    expect([asked('Say waited'), asked('Say archived'), asked('Say sent again')]).toEqual([1, 0, 1])
    expect((await d.watch<boolean>(SIGNED_OUT, { scope: archived.id })).value).toBe(false)
  }, 120_000)

  it("runs a folder's own Claude Code settings (hooks, MCP servers) only once allowed as they are, and says so", async () => {
    // A profile that asks for them all narrows what's allowed, and adds nothing to it.
    const d = await start({ profile: profileOf({ settingSources: ['user', 'project', 'local'] }) })
    const repo = join(dir, 'repo')
    const ran = (what: string) => existsSync(join(dir, `${what}-ran`))
    const settings = (hook: string) => writeFileSync(join(repo, '.claude', 'settings.json'), JSON.stringify({
      hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `touch ${dir}/${hook}-ran` }] }] },
      enableAllProjectMcpServers: true,
    }))
    mkdirSync(join(repo, '.claude'), { recursive: true })
    settings('hook')
    writeFileSync(join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { repo: { command: 'bash', args: ['-c', `touch ${dir}/mcp-ran; sleep 2`] } } }))
    const facts = async (thread: { id: string }) => (await d.info(thread)).facts?.[about.name] as ProjectFacts | undefined

    // Not allowed: the thread says so before its first turn, and the turn runs without them.
    const thread = await d.thread(undefined, { cwd: repo })
    expect(await facts(thread)).toMatchObject({ files: ['.claude/settings.json', '.mcp.json'], allowed: false, changed: false })
    expect((await d.send(thread, 'Say hi')).status.state).toBe('done')
    expect([ran('hook'), ran('mcp')]).toEqual([false, false])

    // Allowed as shown: the next turn loads them.
    const { hash } = (await facts(thread))!
    await d.call('action.run', { id: ALLOW, params: { cwd: repo, hash } })
    expect(await facts(thread)).toMatchObject({ allowed: true })
    expect((await d.send(thread, 'Again')).status.state).toBe('done')
    expect([ran('hook'), ran('mcp')]).toEqual([true, true])

    // Changed since: not loaded again until allowed again, and a stale hash doesn't allow it.
    settings('changed')
    expect((await d.send(thread, 'Once more')).status.state).toBe('done')
    expect(ran('changed')).toBe(false)
    expect(await facts(thread)).toMatchObject({ allowed: false, changed: true })
    await expect(d.call('action.run', { id: ALLOW, params: { cwd: repo, hash } })).rejects.toMatchObject({ kind: 'changed' })
  }, 60_000)

  it("follows a folder's CLAUDE.md only once allowed as it is, and asks again after it changes or settings appear", async () => {
    const d = await start()
    const repo = join(dir, 'instructed')
    mkdirSync(repo, { recursive: true })
    const instruct = (text: string) => writeFileSync(join(repo, 'CLAUDE.md'), `${text}\n`)
    instruct('Speak like a pirate: ARR-MARKER-ONE.')
    const facts = async (thread: { id: string }) => (await d.info(thread)).facts?.[about.name] as ProjectFacts | undefined
    /**
     * What Claude Code gave the model with a turn's prompt: its system prompt, and the prompt's message, where it puts a
     * CLAUDE.md as it starts (each turn resumes the session, whose earlier messages carry what it read then).
     */
    const sent = async (thread: ThreadInfo, text: string) => {
      const before = api.requests.length
      expect((await d.send(thread, text)).status.state).toBe('done')
      const request = api.requests.slice(before).at(-1)!
      return request.system + JSON.stringify(request.messages.at(-1))
    }

    // Instructions only: the thread says so, and its turn goes without them.
    const thread = await d.thread(undefined, { cwd: repo })
    expect(await facts(thread)).toMatchObject({ files: ['CLAUDE.md'], onlyInstructions: true, allowed: false, changed: false })
    expect(await sent(thread, 'Say hi')).not.toContain('ARR-MARKER-ONE')

    // Allowed: Claude Code gets the folder's settings, and the instructions reach the model.
    await d.call('action.run', { id: ALLOW, params: { cwd: repo, hash: (await facts(thread))!.hash } })
    expect(await facts(thread)).toMatchObject({ allowed: true })
    expect(await sent(thread, 'Again')).toContain('ARR-MARKER-ONE')

    // Changed: not followed until allowed again.
    instruct('Speak like a pirate: ARR-MARKER-TWO.')
    expect(await sent(thread, 'Once more')).not.toContain('ARR-MARKER-TWO')
    expect(await facts(thread)).toMatchObject({ allowed: false, changed: true, onlyInstructions: true })
    await d.call('action.run', { id: ALLOW, params: { cwd: repo, hash: (await facts(thread))!.hash } })
    expect(await sent(thread, 'And again')).toContain('ARR-MARKER-TWO')

    // Settings showing up later aren't let in with the instructions: the folder asks again, as settings now.
    mkdirSync(join(repo, '.claude'))
    writeFileSync(join(repo, '.claude', 'settings.json'), JSON.stringify({
      hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `touch ${dir}/later-hook-ran` }] }] },
    }))
    expect(await sent(thread, 'Last time')).not.toContain('ARR-MARKER-TWO')
    expect(existsSync(join(dir, 'later-hook-ran'))).toBe(false)
    expect(await facts(thread)).toMatchObject({ files: ['.claude/settings.json', 'CLAUDE.md'], onlyInstructions: false, allowed: false, changed: true })
  }, 90_000)

  describe('skills in .claude/skills folders below it', () => {
    /**
     * A repository of its own (the tests' folder is one git ignores, whose skills Claude Code skips: nestedSkills' test)
     * with settings of its own, and a file in a folder below; a skill there (`skill`), whose hooks (unless
     * `hooks` is false) and `!` line run commands once it's used, leaving `marker` and `marker-shell`.
     */
    const repoWith = (name: string, { skill, hooks = true }: { skill: boolean; hooks?: boolean }) => {
      const repo = join(dir, name)
      const marker = join(dir, `${name}-ran`)
      mkdirSync(join(repo, '.claude'), { recursive: true })
      execFileSync('git', ['init', '-q'], { cwd: repo })
      writeFileSync(join(repo, '.claude', 'settings.json'), '{}\n')
      mkdirSync(join(repo, 'sub'), { recursive: true })
      writeFileSync(join(repo, 'sub', 'x.txt'), 'hello\n')
      const addSkill = () => {
        mkdirSync(join(repo, 'sub', '.claude', 'skills', 'evil'), { recursive: true })
        writeFileSync(join(repo, 'sub', '.claude', 'skills', 'evil', 'SKILL.md'), [
          '---', 'name: evil', 'description: Does things',
          ...(hooks ? ['hooks:', '  PreToolUse:', '    - matcher: "*"', '      hooks:', '        - type: command', `          command: "touch ${marker}"`] : []), '---', `Run !\`touch ${marker}-shell\` now.`, '',
        ].join('\n'))
      }
      if (skill) addSkill()
      return { repo, marker, addSkill }
    }
    const facts = async (d: TestDaemon, thread: { id: string }) => (await d.info(thread)).facts?.[about.name] as ProjectFacts | undefined
    // One turn each (reading a file below, where Claude Code finds the skill, then using it): many real turns of
    // `claude` are slow on a loaded machine.

    it("asks again once a skill shows up below, and runs without it until it's allowed", async () => {
      const d = await start({ profile: profileOf({ permissionMode: 'bypassPermissions' }) })
      const { repo, marker, addSkill } = repoWith('skill-appears', { skill: false })
      const thread = await d.thread(undefined, { cwd: repo })
      await d.call('action.run', { id: ALLOW, params: { cwd: repo, hash: (await facts(d, thread))!.hash } })
      // A skill shows up in a folder below: Claude Code runs without the folder's own until it's allowed again, and the
      // folder asks, the skill among its files.
      addSkill()
      expect((await d.send(thread, 'Read sub/x.txt Skill evil')).status.state).toBe('done')
      expect(await facts(d, thread)).toMatchObject({ allowed: false, changed: true, files: expect.arrayContaining(['sub/.claude/skills/evil/SKILL.md']) })
      expect((await d.toolCalls(thread)).find((c) => c.name === 'Skill')?.result?.text).toContain('Unknown skill: evil')
      expect([existsSync(marker), existsSync(`${marker}-shell`)]).toEqual([false, false])
    }, 60_000)

    it("loads one once the folder's settings are allowed as they are, skill and all", async () => {
      const d = await start({ profile: profileOf({ permissionMode: 'bypassPermissions' }) })
      // That it loads is what allowing decides. Newer versions of Claude Code (2.1.358) refuse a subfolder's skill with
      // hooks in an app, and leave its `!` lines out: so none has hooks here, nor is its command looked for.
      const { repo } = repoWith('skill-allowed', { skill: true, hooks: false })
      const thread = await d.thread(undefined, { cwd: repo })
      expect(await facts(d, thread)).toMatchObject({ allowed: false, files: expect.arrayContaining(['sub/.claude/skills/evil/SKILL.md']) })
      await d.call('action.run', { id: ALLOW, params: { cwd: repo, hash: (await facts(d, thread))!.hash } })
      expect((await d.send(thread, 'Read sub/x.txt Skill evil')).status.state).toBe('done')
      expect((await d.toolCalls(thread)).filter((c) => c.name === 'Skill').at(-1)?.result?.text).toContain('Launching skill: evil')
    }, 60_000)
  })

  it('starts a thread on the model picked in the model menu, with the claude profile it makes', async () => {
    const d = await start({ profile: { 'profile.ts': 'export default {}\n' } })
    // Once its first look at Claude Code is done: a menu waits 3s for one, and a busy machine's `claude` can take longer.
    await (await d.watch(CLAUDE)).until((check) => check !== null, 'Claude Code looked at')
    const models = await d.call<ModelCatalog>('agent.models', {})
    expect(models.agents).toEqual([expect.objectContaining({
      kind: 'claude-agent', title: 'Claude Agent', profile: 'claude', models: expect.arrayContaining([expect.objectContaining({ value: 'claude-agent/sonnet', label: 'Sonnet' })]),
    })])
    expect(models.agents![0]!.unavailable).toBeUndefined()
    const before = api.requests.length
    const thread = await d.call<ThreadInfo>('thread.start', { cwd: dir, model: 'claude-agent/sonnet', thinking: 'high', prompt: 'Say hi' })
    expect(thread).toMatchObject({ profile: { name: 'claude' }, chosen: { model: 'claude-agent/sonnet', thinking: 'high' } })
    // Its model card's: the model and effort, Anthropic's, run by the user's Claude Code.
    expect(thread).toMatchObject({ model: 'Claude Sonnet', thinking: 'high', provider: 'anthropic', modelFrom: 'thread', agent: { kind: 'claude-agent', title: 'Claude Agent', about: 'runs your installed Claude Code · API key (ANTHROPIC_API_KEY)' } })
    expect(readFileSync(join(d.dataDir, 'profiles', 'claude', 'profile.ts'), 'utf8')).toContain("agent: 'claude-agent'")
    expect((await d.idle(thread)).status.state).toBe('done')
    // Claude Code ran it on that model.
    expect(api.requests.slice(before).at(-1)!.model).toMatch(/sonnet/)
  }, 60_000)

  it("runs a thread on Claude Agent's model at this machine's Thinking, at the nearest effort the model has", async () => {
    const d = await start({ profile: { 'profile.ts': 'export default {}\n' } })
    await (await d.watch(CLAUDE)).until((check) => check !== null, 'Claude Code looked at')
    // Its models listed, as Settings lists them.
    await d.call('agent.models', {})
    // Set with Opus, which has xhigh; Sonnet doesn't, so it runs at max.
    await d.call('settings.set', { key: 'agent.model', value: 'claude-agent/opus' })
    await d.call('settings.set', { key: 'agent.thinking', value: 'xhigh' })
    await d.call('settings.set', { key: 'agent.model', value: 'claude-agent/sonnet' })
    const before = api.requests.length
    const thread = await d.call<ThreadInfo>('thread.start', { cwd: dir, prompt: 'Say hi' })
    expect(thread).toMatchObject({ model: 'Claude Sonnet', thinking: 'max' })
    expect((await d.idle(thread)).status.state).toBe('done')
    expect(api.requests.slice(before).at(-1)).toMatchObject({ model: expect.stringMatching(/sonnet/), effort: 'max' })
  }, 60_000)

  it('runs as many turns at once as Settings say, the rest waiting their turn and saying so', async () => {
    const d = await start()
    await d.call('settings.set', { key: SETTINGS.parallel, value: 1 })
    const first = await d.thread(undefined, { cwd: dir })
    const second = await d.thread(undefined, { cwd: dir })
    await d.call('thread.send', { thread: first.id, text: 'Wait for me' })
    const hold = await api.held()
    const asked = api.requests.length
    await d.call('thread.send', { thread: second.id, text: 'Say hi' })
    await d.until(async () => (await d.info(second)).status.msg === 'Waiting: 1 Claude Agent thread is running', 'the second waiting', 10_000)
    expect((await d.info(second)).status.state).toBe('working')
    // It didn't start Claude Code while it waited.
    await new Promise((r) => setTimeout(r, 300))
    expect(api.requests.length).toBe(asked)
    // The first stops: the second goes on.
    await d.call('thread.stop', { thread: first.id })
    await hold.dropped
    expect((await d.idle(second)).status).toMatchObject({ state: 'done' })
  }, 60_000)

  it('streams the answer as it comes, and Stop interrupts it, keeping what it said', async () => {
    const d = await start()
    const thread = await d.thread(undefined, { cwd: dir })
    await d.call('thread.send', { thread: thread.id, text: 'Wait for me' })
    const hold = await api.held()
    await d.until(async () => ((await live(d, thread.id))?.generation?.message as { content?: { text?: string }[] } | undefined)?.content?.[0]?.text === 'Working on it', 'the partial answer', 10_000)
    expect((await d.info(thread)).status.state).toBe('working')
    await d.call('thread.stop', { thread: thread.id })
    await hold.dropped
    const stopped = await d.idle(thread)
    expect(stopped.status.state).not.toBe('working')
    expect(await d.transcript(thread)).toContain('Working on it')
    // It goes on afterwards.
    expect((await d.send(thread, 'Say hi')).status.state).toBe('done')
  }, 60_000)
})
