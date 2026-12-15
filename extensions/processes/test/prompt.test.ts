// What the agent is told of processes, before and after it loads them: the line under extensions_to_load, then the
// section and the tools, which say a process is a background job and an ordinary command is the shell's.
import { expect, it } from 'vitest'
import { callTool, say, testDaemon } from '@superegotools/sdk/testing'
import { processesExtension } from '../src/daemon.ts'

it('tells the agent processes are for background jobs, before and after it loads them', async () => {
  const daemon = await testDaemon({ extensions: [processesExtension({ shell: '/bin/sh' })], onRequest: true, model: [callTool('load_extension', { name: 'processes' }), say('Loaded.')] })
  const thread = await daemon.thread('load processes')
  type Entry = { kind: string; model?: { sections?: Record<string, string>; tools?: { name: string; description: string }[] }[] }
  const entries: Entry[] = JSON.parse(await daemon.transcript(thread.id))
  const [first, ...changes] = entries.filter((e) => e.kind === 'pi.system').map((e) => e.model?.[0])
  if (process.env.SHOW_PROMPT) console.log(JSON.stringify({ first: first?.sections?.extensions_to_load, changes }, null, 2))
  expect(first?.sections?.processes).toBeUndefined()
  expect(first?.sections?.extensions_to_load).toContain('Background jobs beside the thread')
  const section = changes.find((s) => s?.sections?.processes)?.sections?.processes
  expect(section).toContain('your shell tool with a timeout')
  expect(section).toContain('even one that takes a minute or two')
  expect(section).toContain('Wait on events, never `sleep N` then a check')
  await daemon.close()
})
