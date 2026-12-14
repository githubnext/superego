// Exercise the daemon's TSX preflight, not just an exception from profile.module.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { connectSocket, listen, openDaemon } from '@superegotools/daemon'
import { defineApp, PROTOCOL_VERSION } from '@superegotools/protocol'
import { ensureProfileUi, resetProfileUi, unloadedUis } from '../src/renderer/profile-ui.ts'

it('keeps an approved pane through a real TSX compile error, then replaces it on repair', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ui-repair-'))
  const dir = join(root, '.superego/profiles/notes')
  const profile = { scope: 'project' as const, name: 'notes', dir }
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'profile.ts'), `export default { ui: ['./ui.tsx'] }`)
  const app = defineApp({ name: 'superego', id: 'superego' })
  const daemon = await openDaemon({ app, dataDir: join(root, 'home'), defaultCwd: root, agentsDir: join(root, 'agents') })
  const server = await listen(daemon, join(root, 's.sock'))
  const { peer, socket } = await connectSocket(join(root, 's.sock'))
  try {
    await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
    vi.stubGlobal('window', { superego: { call: (_machine: string, method: string, params: unknown) => peer.call(method, params) } })
    const registry = { installProfile: vi.fn() }
    const reload = async (name: string, jsx: string) => {
      await writeFile(join(dir, 'ui.tsx'), `export default { name: '${name}', setup(api) { api.pane('notes', { component: () => ${jsx} }) } }`)
      await peer.call('profile.allow', { cwd: root, name: profile.name })
      await ensureProfileUi(registry, 'local', profile)
    }
    await reload('first', '<div />')
    expect(registry.installProfile).toHaveBeenCalledWith('local', profile, [expect.objectContaining({ name: 'first' })])
    await reload('broken', '<div>{</div>')
    expect(registry.installProfile).toHaveBeenCalledTimes(1)
    expect([...unloadedUis().values()][0]?.problems[0]).toContain("doesn't compile")
    await reload('fixed', '<div>Fixed</div>')
    expect(registry.installProfile).toHaveBeenLastCalledWith('local', profile, [expect.objectContaining({ name: 'fixed' })])
    expect(unloadedUis().size).toBe(0)
  } finally {
    resetProfileUi()
    vi.unstubAllGlobals()
    socket.destroy()
    server.close()
    await daemon.close()
    await rm(root, { recursive: true, force: true })
  }
})
