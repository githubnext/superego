// The agent's shell against a real daemon: its commands run with ssh and git kept from prompting, and a server run in it is noted for process_start.
import { expect, it } from 'vitest'
import { callTool, say, testDaemon } from '../src/testing.ts'

it.skipIf(process.platform === 'win32')("runs the agent's commands with ssh kept from prompting, and notes a server for process_start", async () => {
  const daemon = await testDaemon({
    model: [
      callTool('bash', { command: 'printf "askpass=[%s] git_ssh=[%s]" "${SSH_ASKPASS-unset}" "$GIT_SSH_COMMAND"' }),
      callTool('bash', { command: 'true || pnpm dev' }),
      say('Done.'),
    ],
  })
  try {
    const thread = await daemon.thread('look around')
    const [env, server] = await daemon.toolCalls(thread)
    const own = process.env.GIT_SSH_COMMAND || process.env.GIT_SSH
    expect(env!.result!.text).toContain('askpass=[]')
    if (!own) expect(env!.result!.text).toContain('git_ssh=[ssh -o BatchMode=yes -o ConnectTimeout=10]')
    expect(server!.result!.text).toContain('`pnpm dev` looks like a server or watcher')
  } finally {
    await daemon.close()
  }
})
