// Claude Agent's approvals, live (see live.ts): Auto, asking, Allow, Deny and Always (live-asks.test.ts has the rest).
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PROTOCOL_VERSION } from '@superegotools/protocol'
import { ALWAYS, ANSWER, REVOKE, type FolderRules } from '../src/shared.ts'
import { CLASSIFIER } from './mock-anthropic.ts'
import { answerer, api, ask, asking, claude, folder, live, modes, start, useClaudeAgent } from './live.ts'

describe.skipIf(!claude)("a Claude Agent thread, on the user's claude against a mock API", () => {
  useClaudeAgent()

  describe('approvals', () => {
    it('runs in Auto when neither the profile nor Settings picks a mode, not asking for the call', async () => {
      const d = await start()
      const cwd = folder()
      const thread = await d.thread(undefined, { cwd })
      const done = await d.send(thread, 'Run touch auto.txt')
      expect(done.status.state).toBe('done')
      expect(existsSync(join(cwd, 'auto.txt'))).toBe(true)
      expect(modes()).toEqual(['auto'])
      // Superego's own tools go ahead without Claude Code asking its classifier, a model request of its own.
      const before = api.requests.length
      expect((await d.send(thread, 'Use thread_list {}')).status.state).toBe('done')
      expect((await d.toolCalls(thread)).find((c) => c.name === 'thread_list')!.result).toMatchObject({ isError: false })
      expect(api.requests.slice(before).filter((r) => r.system.includes(CLASSIFIER))).toEqual([])
    }, 60_000)

    it('blocks the thread on a permission while Claude Code asks, and Allow lets the call run', async () => {
      const d = await start({ profile: asking })
      const cwd = folder()
      const thread = await d.thread(undefined, { cwd })
      const { approval, waiting } = await ask(d, thread, 'Run touch allowed.txt')
      expect(approval).toMatchObject({ tool: 'Bash', title: 'Bash: touch allowed.txt', thread: thread.id })
      expect((await d.info(thread)).status).toEqual({ state: 'blocked', kind: 'permission', msg: 'Bash: touch allowed.txt' })
      // Its row is there while it waits, drawn as running.
      const [call] = await d.toolCalls(thread)
      expect(call).toMatchObject({ id: approval.id, name: 'bash', args: { command: 'touch allowed.txt' } })
      expect(call!.result).toBeUndefined()
      expect((await live(d, thread.id))?.tools?.map((s) => s.callId)).toEqual([approval.id])

      await expect(d.dispatch(ANSWER, { id: 'nope', choice: 'allow' })).rejects.toMatchObject({ kind: 'not_found' })
      await d.dispatch(ANSWER, { id: approval.id, choice: 'allow' })
      await waiting.until((list) => list.length === 0, 'nothing waiting')
      const done = await d.idle(thread)
      expect(done.status.state).toBe('done')
      expect(existsSync(join(cwd, 'allowed.txt'))).toBe(true)
      expect((await d.toolCalls(thread))[0]!.result).toMatchObject({ isError: false })
    }, 60_000)

    it('Deny refuses the call, with what the user said', async () => {
      const d = await start({ profile: asking })
      const cwd = folder()
      const thread = await d.thread(undefined, { cwd })
      const { approval } = await ask(d, thread, 'Run touch denied.txt')
      await d.dispatch(ANSWER, { id: approval.id, choice: 'deny', message: 'not in this folder' })
      expect((await d.idle(thread)).status.state).toBe('done')
      expect(existsSync(join(cwd, 'denied.txt'))).toBe(false)
      const [call] = await d.toolCalls(thread)
      expect(call!.result).toMatchObject({ isError: true })
      expect(call!.result!.text).toContain('not in this folder')
    }, 60_000)

    it('"Always" allows it, and Superego remembers it for the folder: the same call goes ahead next time without asking', async () => {
      const d = await start({ profile: asking, extensions: [answerer] })
      const cwd = folder()
      const thread = await d.thread(undefined, { cwd })
      const { approval, waiting } = await ask(d, thread, 'Run touch always.txt')
      expect(approval.always).toMatch(/^Always allow /)
      // Only the user answers: not an agent's command line (this thread's own, or another's), nor an extension.
      for (const from of [thread.id, (await d.thread()).id]) {
        const shell = await d.connect()
        await shell.peer.call('hello', { client: 'superego-cli', version: PROTOCOL_VERSION, from })
        await expect(shell.peer.call('action.run', { id: ANSWER, params: { id: approval.id, choice: 'always' } })).rejects.toMatchObject({ kind: 'consent' })
        shell.close()
      }
      await expect(d.call('answerer.answer', { id: approval.id })).rejects.toMatchObject({ kind: 'consent' })
      expect(waiting.value.map((a) => a.id)).toEqual([approval.id])
      expect(existsSync(join(cwd, 'always.txt'))).toBe(false)
      await d.dispatch(ANSWER, { id: approval.id, choice: 'always' })
      expect((await d.idle(thread)).status.state).toBe('done')
      expect(existsSync(join(cwd, 'always.txt'))).toBe(true)
      // Superego keeps it, not the folder's own settings (which load only once allowed, and would change by it).
      expect(existsSync(join(cwd, '.claude'))).toBe(false)
      rmSync(join(cwd, 'always.txt'))
      const again = await d.send(thread, 'Run touch always.txt')
      expect(again.status.state).toBe('done')
      expect(existsSync(join(cwd, 'always.txt'))).toBe(true)
    }, 60_000)

    it('asks again from the next turn once a rule is revoked, with no restart, in the Claude Code that was told to allow it too', async () => {
      const d = await start({ profile: asking })
      const cwd = folder()
      const thread = await d.thread(undefined, { cwd })
      const { approval } = await ask(d, thread, 'Run touch revoked.txt')
      await d.dispatch(ANSWER, { id: approval.id, choice: 'always' })
      await d.idle(thread)
      rmSync(join(cwd, 'revoked.txt'))
      // Revoked with no turn since: that Claude Code, started without the rule, was told it in the turn, and still runs.
      const [remembered] = await d.dispatch(ALWAYS) as FolderRules[]
      expect(remembered!.folder).toBe(cwd)
      for (const rule of remembered!.rules) await d.dispatch(REVOKE, { folder: cwd, rule })
      expect(await d.dispatch(ALWAYS)).toEqual([])
      const again = await ask(d, thread, 'Run touch revoked.txt')
      expect(again.approval.title).toBe('Bash: touch revoked.txt')
      expect(existsSync(join(cwd, 'revoked.txt'))).toBe(false)
      await d.dispatch(ANSWER, { id: again.approval.id, choice: 'deny' })
      expect((await d.idle(thread)).status.state).toBe('done')
    }, 60_000)
  })
})
