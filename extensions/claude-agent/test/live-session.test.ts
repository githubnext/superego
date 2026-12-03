// A Claude Agent thread's Claude Code over its life, live (see live.ts): one per thread, images, the context, compacting,
// the plan's limits, subagents, and Superego's tools, skill and command line in it.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ThreadInfo } from '@superego/protocol'
import type { TestDaemon } from '@superego/sdk/testing'
import { about, KEPT, LIMIT, limitNote, type Kept, type Limit } from '../src/shared.ts'
import { api, claude, dir, folder, profileOf, SKILL_DIR, spawns, start, useClaudeAgent } from './live.ts'

describe.skipIf(!claude)("a Claude Agent thread, on the user's claude against a mock API", () => {
  useClaudeAgent()

  describe('one Claude Code per thread', () => {
    it('keeps Claude Code running between turns, and starts another, resuming, once it went idle', async () => {
      const d = await start({ idleMs: 1500 })
      const thread = await d.thread(undefined, { cwd: dir })
      const saw = (msg: string | undefined) => Number(/^OK \(mock saw (\d+) messages\)$/.exec(msg ?? '')?.[1])
      const first = saw((await d.send(thread, 'Say hi')).status.msg)
      const second = saw((await d.send(thread, 'Again')).status.msg)
      expect(spawns()).toBe(1)
      expect(second).toBeGreaterThan(first + 1)
      // Idle for longer than it waits: it went, and the next turn's resumes the session.
      await new Promise((r) => setTimeout(r, 2500))
      const third = saw((await d.send(thread, 'Once more')).status.msg)
      expect(spawns()).toBe(2)
      expect(third).toBeGreaterThan(second + 1)
    }, 60_000)

    it('gives Claude Code a message sent mid-turn at once, answering it in the same turn', async () => {
      const d = await start({ profile: profileOf({ permissionMode: 'bypassPermissions' }) })
      const thread = await d.thread(undefined, { cwd: dir })
      await d.call('thread.send', { thread: thread.id, text: 'Run sleep 2' })
      await d.until(async () => (await d.toolCalls(thread)).length === 1, 'the call running', 20_000)
      await d.call('thread.send', { thread: thread.id, text: 'Also say hi', whenBusy: 'steer' })
      const done = await d.idle(thread)
      expect(done.status.state).toBe('done')
      // In the request after the call, as Claude Code puts what's said mid-turn; one Claude Code, one run.
      const asked = api.requests.findIndex((r) => JSON.stringify(r.messages).includes('Also say hi'))
      expect(asked).toBeGreaterThan(0)
      expect(JSON.stringify(api.requests[asked]!.messages)).toContain('tool_result')
      expect(spawns()).toBe(1)
      const transcript = await d.transcript(thread)
      expect(transcript.indexOf('Also say hi')).toBeLessThan(transcript.lastIndexOf(done.status.msg!))
    }, 60_000)

    it('Stop interrupts the turn and keeps Claude Code for the next', async () => {
      const d = await start()
      const thread = await d.thread(undefined, { cwd: dir })
      await d.call('thread.send', { thread: thread.id, text: 'Wait for me' })
      const hold = await api.held()
      await d.call('thread.stop', { thread: thread.id })
      await hold.dropped
      expect((await d.idle(thread)).status.state).not.toBe('working')
      expect((await d.send(thread, 'Say hi')).status.state).toBe('done')
      expect((await d.send(thread, 'Again')).status.state).toBe('done')
      expect(spawns()).toBe(1)
    }, 60_000)

    it('ends Claude Code with its thread archived', async () => {
      const d = await start()
      const thread = await d.thread('Say hi', { cwd: dir })
      expect(thread.status.state).toBe('done')
      await d.call('thread.archive', { thread: thread.id })
      await d.call('thread.unarchive', { thread: thread.id })
      expect((await d.send(thread, 'Again')).status.state).toBe('done')
      expect(spawns()).toBe(2)
    }, 60_000)
  })

  it("gives Claude Code the images sent with a message as image blocks, and other files by their path", async () => {
    const d = await start()
    const thread = await d.thread(undefined, { cwd: dir })
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    await d.call('thread.send', {
      thread: thread.id, text: 'Look at these',
      attachments: [{ name: 'dot.png', mimeType: 'image/png', data: png }, { name: 'data.bin', mimeType: 'application/octet-stream', data: Buffer.from([0, 1, 2]).toString('base64') }],
    })
    expect((await d.idle(thread)).status.state).toBe('done')
    const said = api.requests.at(-1)!.messages.findLast((m) => m.role === 'user' && JSON.stringify(m).includes('Look at these'))!
    const blocks = said.content as { type: string; source?: { type: string; media_type: string; data: string }; text?: string }[]
    expect(blocks.find((b) => b.type === 'image')?.source).toEqual({ type: 'base64', media_type: 'image/png', data: png })
    expect(blocks.some((b) => b.type === 'text' && /<attachment name="data.bin" type="application\/octet-stream" path="[^"]+data.bin" \/>/.test(b.text ?? ''))).toBe(true)
  }, 60_000)

  it("says how full the context is, and what it runs on, from Claude Code's own count", async () => {
    const d = await start()
    const thread = await d.thread(undefined, { cwd: dir })
    expect(await d.info(thread)).toMatchObject({ agent: { kind: 'claude-agent', title: 'Claude Agent', about: 'runs your Claude Code' }, model: "Claude Code's default", provider: 'anthropic' })
    expect((await d.info(thread)).context).toBeUndefined()
    await d.send(thread, 'Say hi')
    await d.until(async () => (await d.info(thread)).context !== undefined, 'the context', 10_000)
    const { context, model } = await d.info(thread)
    expect(context!.tokens).toBeGreaterThan(0)
    expect(context!.max).toBeGreaterThan(context!.tokens)
    expect(model).toMatch(/^claude-/)
  }, 60_000)

  it('says Claude Code compacted the conversation, as asked with /compact', async () => {
    const d = await start()
    const thread = await d.thread(undefined, { cwd: dir })
    await d.send(thread, 'Say hi')
    await d.call('thread.send', { thread: thread.id, text: '/compact' })
    expect((await d.idle(thread)).status.state).toBe('done')
    expect(await d.transcript(thread)).toMatch(/Claude Code compacted the conversation as asked \(it was [\dk.M]+ tokens\)\./)
  }, 60_000)

  it('compacts as asked from the window (thread.compact), by its own /compact with the instructions', async () => {
    const d = await start()
    const thread = await d.thread(undefined, { cwd: dir })
    await d.send(thread, 'Say hi')
    expect(await d.call('thread.compact', { thread: thread.id, instructions: 'keep the greeting' })).toEqual({ submission: expect.any(String) })
    expect((await d.idle(thread)).status.state).toBe('done')
    const transcript = await d.transcript(thread)
    expect(transcript).toContain('/compact keep the greeting')
    expect(transcript).toMatch(/Claude Code compacted the conversation as asked/)
  }, 60_000)

  describe("the plan's limits, as Claude Code reports them", () => {
    const inject = (info: object) => writeFileSync(join(dir, 'inject'), `${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: info, uuid: '00000000-0000-4000-8000-000000000000', session_id: 'mock' })}\n`)
    const resetsAt = Math.floor(Date.now() / 1000) + 3 * 3600

    it('notes a limit Claude Code warns of, for the threads on its machine', async () => {
      const d = await start({ inject: true })
      const thread = await d.thread(undefined, { cwd: dir })
      const limit = await d.watch<Limit | null>(LIMIT)
      inject({ status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.8, resetsAt })
      expect((await d.send(thread, 'Say hi')).status.state).toBe('done')
      const said = await limit.until((value) => value !== null, 'the limit')
      expect(said).toEqual({ status: 'allowed_warning', type: 'five_hour', utilization: 0.8, resetsAt: resetsAt * 1000 })
      expect(limitNote(said, Date.now(), () => '14:20')).toBe('5-hour limit 80% used, resets 14:20')
    }, 60_000)

    it('fails a turn refused for a limit, saying which and when it resets', async () => {
      const d = await start({ inject: true })
      const thread = await d.thread(undefined, { cwd: dir })
      inject({ status: 'rejected', rateLimitType: 'five_hour', utilization: 1, resetsAt })
      api.refuse = { 'anthropic-ratelimit-unified-status': 'rejected' }
      const failed = await d.send(thread, 'Say hi')
      expect(failed.status.state).toBe('error')
      expect(failed.status.msg).toMatch(/^5-hour limit reached, resets \S+/)
    }, 60_000)
  })

  it("nests a subagent's steps under its Agent call", async () => {
    // Not in Auto: its check of the Agent call is a verdict Anthropic's API sends back, which the mock can't give.
    const d = await start({ profile: profileOf({ permissionMode: 'default' }) })
    const cwd = folder()
    const thread = await d.thread(undefined, { cwd })
    const done = await d.send(thread, `Delegate Read ${join(cwd, 'notes.txt')}`)
    expect(done.status.state).toBe('done')
    const calls = await d.toolCalls(thread)
    // The subagent's Read isn't a step of the thread's own…
    expect(calls.map((c) => c.name)).toEqual(['Agent'])
    // …but of its Agent call's, kept with the thread (it may run on after its call returned).
    const kept = await d.watch<Kept>(KEPT, { scope: thread.id })
    const { steps, results: stepResults, status } = (await kept.until((all) => all.subagents?.[calls[0]!.id]?.status === 'completed', 'the subagent done')).subagents![calls[0]!.id]!
    expect(status).toBe('completed')
    const read = steps.find((s) => s.type === 'toolCall')
    expect(read).toMatchObject({ type: 'toolCall', name: 'read', arguments: { path: join(cwd, 'notes.txt') } })
    expect(stepResults[(read as { id: string }).id]!.text).toContain('The answer is 42.')
  }, 60_000)

  describe("Superego's tools, bound to the thread", () => {
    it('thread_start starts a child of the calling thread, whose report comes back to it', async () => {
      const d = await start()
      const parent = await d.thread(undefined, { cwd: folder() })
      const done = await d.send(parent, 'Use thread_start {"prompt":"Say hi","title":"Its child"}')
      expect(done.status.state).toBe('done')
      const child = (await d.call<ThreadInfo[]>('thread.list', {})).find((t) => t.title === 'Its child')
      expect(child).toMatchObject({ parent: parent.id, cwd: parent.cwd })
      // Its row is thread_start's, as a Superego thread's is, with its result.
      const call = (await d.toolCalls(parent)).find((c) => c.name === 'thread_start')!
      expect(call.result!.text).toContain(`thread:${child!.id}`)
      // The child's report comes back to its parent, as its next message.
      await d.until(async () => (await d.transcript(parent)).includes(`From [Its child](thread:${child!.id}):\\n\\nFinished.`), 'the report', 20_000)
    }, 60_000)

    it('pane_open opens a pane beside the calling thread', async () => {
      const d = await start()
      const thread = await d.thread(undefined, { cwd: folder() })
      const done = await d.send(thread, 'Use pane_open {"kind":"editor","params":{"path":"notes.txt"}}')
      expect(done.status.state).toBe('done')
      expect((await d.info(thread)).panes).toMatchObject([{ kind: 'editor', params: { path: 'notes.txt' } }])
    }, 60_000)

    it("appends Superego's prompt to Claude Code's: its tools a line each, its sections and the profile's instructions", async () => {
      const d = await start({ profile: profileOf(undefined, 'Always answer in haiku.') })
      const before = api.requests.length
      await d.thread('Say hi', { cwd: folder() })
      const system = api.requests.slice(before).map((r) => r.system).find((s) => s.includes('superego_tools'))
      expect(system).toBeDefined()
      // Claude Code's own prompt is kept, with Superego's after it.
      expect(system!.indexOf('Claude')).toBeLessThan(system!.indexOf('superego_tools'))
      expect(system).toContain('mcp__superego__<name>')
      expect(system).toMatch(/^- thread_start: Start a thread of its own/m)
      expect(system).toMatch(/^- pane_open: /m)
      expect(system).toMatch(/^- ask_user: /m)
      expect(system).toContain('<panes>')
      expect(system).toContain('<threads>')
      expect(system).toContain('<instructions>\nAlways answer in haiku.\n</instructions>')
    }, 60_000)
  })

  describe("Superego's skill and command line", () => {
    const bypass = profileOf({ permissionMode: 'bypassPermissions' })
    /** The messages of a thread's that came from another thread (`from`, its id), by their text. */
    const fromOf = async (d: TestDaemon, thread: string) => {
      const { sub, value } = await d.call<{ sub: string; value: { entries: { data?: { from?: string } }[] } }>('thread.watch', { thread })
      await d.call('unwatch', { sub })
      return value.entries.flatMap((e) => e.data?.from ? [e.data.from] : [])
    }

    it("gives Claude Code the superego skill, as a plugin of the daemon's", async () => {
      const d = await start({ cli: true })
      const before = api.requests.length
      expect((await d.thread('Say hi', { cwd: folder() })).status.state).toBe('done')
      const said = JSON.stringify(api.requests.slice(before).map((r) => [r.system, r.messages]))
      // Claude Code tells its model of the skill (by its plugin's name), and Superego's prompt of the command line.
      expect(said).toContain('superego:superego')
      expect(said).toContain('superego_cli')
      // The plugin is the daemon's, linking the skill of the build it runs.
      expect(realpathSync(join(d.dataDir, 'claude-agent', 'plugin', 'skills', 'superego'))).toBe(realpathSync(SKILL_DIR))
    }, 60_000)

    it("leaves the user's ~/.claude alone", async () => {
      const home = mkdtempSync(join(dir, 'home-'))
      mkdirSync(join(home, '.claude'), { recursive: true })
      writeFileSync(join(home, '.claude', 'settings.json'), '{"theme":"dark"}\n')
      const d = await start({ cli: true, home })
      const cwd = folder()
      const before = api.requests.length
      expect((await d.thread('Say hi', { cwd })).status.state).toBe('done')
      // It had the skill, with its own config at ~/.claude (its sessions are there)…
      expect(JSON.stringify(api.requests.slice(before).map((r) => [r.system, r.messages]))).toContain('superego:superego')
      expect(existsSync(join(home, '.claude', 'projects'))).toBe(true)
      // …without Superego writing a skill or a plugin there, or in the thread's folder.
      expect(readFileSync(join(home, '.claude', 'settings.json'), 'utf8')).toBe('{"theme":"dark"}\n')
      expect(existsSync(join(home, '.claude', 'skills'))).toBe(false)
      // (Its sessions are kept by the folder's path, which may say superego: the tests' folders are in this checkout.)
      const written = readdirSync(join(home, '.claude'), { recursive: true }).map(String).filter((path) => !path.startsWith('projects'))
      expect(JSON.stringify(written)).not.toMatch(/superego/)
      expect(existsSync(join(cwd, '.claude'))).toBe(false)
    }, 60_000)

    it('`superego` in its Bash runs as the thread: a child of it with --parent "$SUPEREGO_THREAD", what it starts and sends signed from it', async () => {
      const d = await start({ cli: true, profile: bypass })
      const parent = await d.thread(undefined, { cwd: folder() })
      const marked = await d.send(parent, 'Run echo "thread=$SUPEREGO_THREAD"')
      expect(marked.status.state).toBe('done')
      expect((await d.toolCalls(parent)).at(-1)!.result!.text).toContain(`thread=${parent.id}`)

      const child = await d.send(parent, 'Run superego do thread.start --parent "$SUPEREGO_THREAD" --title "Its child" --prompt "Say hi"')
      expect(child.status.state).toBe('done')
      const made = (await d.call<ThreadInfo[]>('thread.list', {})).find((t) => t.title === 'Its child')
      expect(made).toMatchObject({ parent: parent.id })
      expect(await fromOf(d, made!.id)).toEqual([parent.id])

      const started = await d.send(parent, 'Run superego start -p "Say hello"')
      expect(started.status.state).toBe('done')
      const other = (await d.call<ThreadInfo[]>('thread.list', {})).find((t) => t.id !== parent.id && t.id !== made!.id)!
      expect(await fromOf(d, other.id)).toEqual([parent.id])

      await d.idle(made!)
      const sent = await d.send(parent, `Run superego send ${made!.id} Hello again`)
      expect(sent.status.state).toBe('done')
      await d.until(async () => (await fromOf(d, made!.id)).length === 2, 'the message, signed', 20_000)
    }, 120_000)
  })
})
