import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { RpcError } from '@superegotools/protocol'

// Socket hello is self-reported. Require a decision on this computer, outside the RPC channel.
// Pass the path as data, never as part of the program or shell syntax.
export async function confirmDevelopment(dir: string, start: boolean) {
  const button = start ? 'Start' : 'Stop'
  const path = JSON.stringify(dir).replace(/[\u202a-\u202e\u2066-\u2069]/g, '\uFFFD')
  const message = start ? `Run editor and agent edits to this profile without asking again for one hour?\n\n${path}` : `Stop profile development?\n\n${path}`
  const run = promisify(execFile)
  const options = { timeout: 60_000 }
  if (process.platform === 'darwin') {
    const script = `on run argv
      set choice to item 2 of argv
      set answer to display dialog (item 1 of argv) with title "Profile development" buttons {"No", choice} default button "No" giving up after 55
      return button returned of answer
    end run`
    const { stdout } = await run('/usr/bin/osascript', ['-e', script, '--', message, button], options)
    return stdout.trim() === button
  }
  if (process.platform === 'linux') {
    try {
      await run('/usr/bin/zenity', ['--question', '--no-markup', '--default-cancel', '--title=Profile development', `--text=${message}`, `--ok-label=${button}`], options)
      return true
    } catch (error) {
      if ((error as { code?: number }).code === 1) return false
      throw error
    }
  }
  throw new RpcError('not_supported', 'Local confirmation is unavailable on this platform')
}
