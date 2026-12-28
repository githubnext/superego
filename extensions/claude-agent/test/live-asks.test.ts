// What waits on the user in a Claude Agent thread, live (see live.ts): Stop and a restart while an approval waits, its
// questions, a plan to approve, and bypassing the checks.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ANSWER, SETTINGS, WAITING, type Approval } from '../src/shared.ts'
import { ask, asking, claude, dir, folder, modes, profileOf, start, useClaudeAgent } from './live.ts'

describe.skipIf(!claude)("a Claude Agent thread, on the user's claude against a mock API", () => {
  useClaudeAgent()

  describe('approvals', () => {
    it('Stop withdraws what waits, and closes its call', async () => {
      const d = await start({ profile: asking })
      const cwd = folder()
      const thread = await d.thread(undefined, { cwd })
      const { approval, waiting } = await ask(d, thread, 'Run touch stopped.txt')
      await d.call('thread.stop', { thread: thread.id })
      await waiting.until((list) => list.length === 0, 'the approval withdrawn')
      const stopped = await d.idle(thread)
      expect(stopped.status.state).not.toBe('blocked')
      expect(existsSync(join(cwd, 'stopped.txt'))).toBe(false)
      await expect(d.dispatch(ANSWER, { id: approval.id, choice: 'allow' })).rejects.toMatchObject({ kind: 'not_found' })
      expect((await d.toolCalls(thread))[0]!.result).toMatchObject({ isError: true, text: 'Stopped' })
      // It goes on afterwards.
      expect((await d.send(thread, 'Say hi')).status.state).toBe('done')
    }, 60_000)

    it('after a restart, says to send again, and that the call waiting for approval was not started', async () => {
      const d = await start({ profile: asking })
      const cwd = folder()
      const thread = await d.thread(undefined, { cwd })
      const { approval } = await ask(d, thread, 'Run touch restarted.txt')
      await d.restart()
      const after = await d.idle(thread)
      expect(after.status.state).toBe('error')
      expect(JSON.stringify(after.status)).toContain('Send again')
      expect(existsSync(join(cwd, 'restarted.txt'))).toBe(false)
      const [call] = await d.toolCalls(thread)
      expect(call).toMatchObject({ id: approval.id, result: { isError: true, text: 'bash was not started: Superego stopped while it waited for your answer.' } })
      expect((await d.watch<Approval[]>(WAITING, { scope: thread.id })).value).toEqual([])
    }, 60_000)

    it('asks Claude Code\'s questions through the question card, and answers them as it expects', async () => {
      const d = await start()
      const thread = await d.thread(undefined, { cwd: folder() })
      const questions = await d.watch<{ id: string; tool: string; question: string; options: { label: string }[] }[]>('agent-ui.waiting', { scope: thread.id })
      await d.call('thread.send', { thread: thread.id, text: 'Ask me' })
      const [question] = await questions.until((list) => list.length > 0, 'the question')
      expect(question).toMatchObject({ tool: 'ask_user', options: [{ label: 'Red' }, { label: 'Blue' }] })
      expect(question!.question).toMatch(/Colour[\s\S]*Which colour\?$/)
      expect((await d.info(thread)).status).toMatchObject({ state: 'blocked', kind: 'question' })
      await d.dispatch('agent-ui.answer', { id: question!.id, text: 'Blue' })
      const done = await d.idle(thread)
      expect(done.status.state).toBe('done')
      // Claude Code told its model what was picked, for the question it asked.
      const told = (await d.toolCalls(thread)).find((c) => c.name === 'AskUserQuestion')!
      expect(told.result).toMatchObject({ isError: false })
      expect(told.result!.text).toContain('Which colour?')
      expect(told.result!.text).toContain('Blue')
    }, 60_000)

    it('shows a plan to approve (ExitPlanMode), and goes on once it is', async () => {
      const d = await start({ profile: profileOf({ permissionMode: 'plan' }) })
      const thread = await d.thread(undefined, { cwd: folder() })
      const { approval } = await ask(d, thread, 'Plan it')
      expect(approval).toMatchObject({ tool: 'ExitPlanMode', title: 'Plan: Tidy up', plan: expect.stringContaining('Remove the old file') })
      await d.dispatch(ANSWER, { id: approval.id, choice: 'allow' })
      expect((await d.idle(thread)).status.state).toBe('done')
      expect((await d.toolCalls(thread)).find((c) => c.name === 'ExitPlanMode')!.result).toMatchObject({ isError: false })
    }, 60_000)

    it('bypasses every check only when Settings or the profile says so, not from Claude Code\'s own settings', async () => {
      mkdirSync(join(dir, 'config'), { recursive: true })
      writeFileSync(join(dir, 'config', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'bypassPermissions' } }))
      const d = await start()
      const cwd = folder()
      // Claude Code's own default doesn't apply: Superego's (Auto) does, or what Settings picks.
      expect((await d.send(await d.thread(undefined, { cwd }), 'Say hi')).status.state).toBe('done')
      await d.call('settings.set', { key: SETTINGS.permissionMode, value: 'default' })
      const thread = await d.thread(undefined, { cwd })
      const { approval } = await ask(d, thread, 'Run touch asked.txt')
      expect(approval.tool).toBe('Bash')
      await d.dispatch(ANSWER, { id: approval.id, choice: 'deny' })
      await d.idle(thread)
      expect(existsSync(join(cwd, 'asked.txt'))).toBe(false)

      // Allow all, in Settings: the call goes ahead without asking.
      await d.call('settings.set', { key: SETTINGS.permissionMode, value: 'bypassPermissions' })
      const allowing = await d.thread(undefined, { cwd })
      const allowed = await d.send(allowing, 'Run touch allowed-all.txt')
      expect(allowed.status.state).toBe('done')
      expect(existsSync(join(cwd, 'allowed-all.txt'))).toBe(true)
      await d.close()

      // Or the profile's.
      const bypassing = await start({ profile: profileOf({ permissionMode: 'bypassPermissions' }) })
      const other = await bypassing.thread(undefined, { cwd })
      const done = await bypassing.send(other, 'Run touch bypassed.txt')
      expect(done.status.state).toBe('done')
      expect(existsSync(join(cwd, 'bypassed.txt'))).toBe(true)
      expect(modes()).toEqual(['auto', 'default', 'bypassPermissions', 'bypassPermissions'])
    }, 60_000)
  })
})
