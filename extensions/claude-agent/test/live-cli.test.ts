// Superego's skill and command line in a Claude Agent thread's Claude Code, live (see live.ts): the skill as a plugin of
// the daemon's, the user's ~/.claude left alone, and `superego` in its Bash running as the thread.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ThreadInfo } from '@superegotools/protocol'
import type { TestDaemon } from '@superegotools/sdk/testing'
import { api, claude, dir, folder, profileOf, SKILL_DIR, start, useClaudeAgent } from './live.ts'

describe.skipIf(!claude)("a Claude Agent thread, on the user's claude against a mock API", () => {
  useClaudeAgent()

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
