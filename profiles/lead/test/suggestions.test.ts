// Lead's say in its suggestions: never to archive or start over, its work told as ongoing; and a lead of yours that
// extends it says the same.
import { expect, it } from 'vitest'
import { testDaemon } from 'superego/testing'
import worktrees from '@superegotools/worktrees/daemon'
import agentUi from '@superegotools/agent-ui/daemon'
import threadTools from '@superegotools/thread-tools/daemon'
import suggestions from '@superegotools/suggestions/daemon'
import { NEXT, type Suggested } from '@superegotools/suggestions/shared'

it('never suggests archiving or starting over a lead, yours extending it too', async () => {
  const daemon = await testDaemon({
    profileName: 'lead', profile: { 'profile.ts': "export default { extends: 'app:lead', prompt: 'Merge with a rebase.' }\n" },
    model: 'echo', extensions: [worktrees, agentUi, threadTools, suggestions],
  })
  try {
    const thread = await daemon.thread()
    const listed = await daemon.call<{ name: string; scope: string; brings?: Record<string, string[]> }[]>('profile.list', {})
    expect(listed.find((p) => p.name === 'lead' && p.scope === 'user')!.brings).toEqual({ 'Prompt suggestions': ['no /archive', 'no /clear', 'own guidance'] })
    const next = await daemon.watch<Suggested | null>(NEXT, { scope: thread.id })
    await daemon.send(thread.id, '["/archive", "/clear", "Plan the next wave"]')
    expect((await next.until((value) => value !== null, 'the suggestions'))!.prompts).toEqual([{ text: 'Plan the next wave' }])
  } finally {
    await daemon.close()
  }
})
