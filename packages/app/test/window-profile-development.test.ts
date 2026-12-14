import { mkdir, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { PROTOCOL_VERSION } from '@superegotools/protocol'
import { callTool, mountUi, say, testDaemon, type TestWindow } from '../../sdk/src/testing.ts'

vi.mock('../../daemon/src/profile-confirm.ts', () => ({ confirmDevelopment: async () => true }))

it('updates an open project pane from verified edits and asks in place after an external change', async () => {
  const path = '.superego/profiles/default/scratches/ui.tsx'
  const options = { appId: 'development-test', model: [callTool('edit', { path, edits: [{ oldText: 'First', newText: 'Second' }] }), say('Done')] }
  const daemon = await testDaemon(options)
  let ui: TestWindow | undefined
  try {
    const { peer } = daemon
    await peer.call('hello', { client: `${options.appId}-app`, version: PROTOCOL_VERSION, label: hostname() })
    const cwd = join(daemon.dataDir, 'work')
    const dir = join(cwd, '.superego/profiles/default')
    await mkdir(join(dir, 'scratches'), { recursive: true })
    await writeFile(join(dir, 'profile.ts'), `export default { ui: ['./scratches/ui.tsx'] }`)
    const source = (text: string) => `export default { name: 'scratches', setup(api) { api.pane('scratches', { title: 'Scratches', component: () => <div className="scratch">${text}</div> }) } }`
    await writeFile(join(cwd, path), source('First'))
    const { hash } = await peer.call<{ hash: string }>('profile.allow', { cwd, name: 'default' })
    const { id: thread } = await daemon.thread(undefined, { cwd, profile: 'default' })
    await peer.call('pane.open', { thread, kind: 'scratches' })
    ui = await mountUi({ window: true, machines: [daemon], select: { thread } })
    const pane = () => document.querySelector('.scratch')?.textContent
    await ui.until(() => pane() === 'First', 'approved pane')
    await ui.registry.router.dispatch('profile.develop', { dir, hash, start: true }, { machine: 'local', source: 'profiles' })
    await peer.call('thread.send', { thread, text: 'Edit' })
    await daemon.idle(thread)
    await ui.until(() => pane() === 'Second', 'agent edit after the run')
    const { sub } = await peer.call<{ sub: string }>('file.watch', { thread, path })
    const save = (before: string, text: string) => peer.call('file.saveEditor', { thread, path, sub, before: source(before), content: source(text) })
    expect(await save('Second', 'Third')).toBe(true)
    await ui.until(() => pane() === 'Third', 'verified editor save')
    const broken = '<span>'
    expect(await save('Third', broken)).toBe(true)
    const issue = () => document.querySelector('.pane-issue')?.textContent
    await ui.until(() => !!issue()?.includes("doesn't compile"), 'compile error beside the working pane')
    expect(pane()).toBe('Third')
    await expect(peer.call('profile.module', { scope: 'project', dir, name: 'default', path: 'scratches/ui.tsx' })).rejects.toMatchObject({ kind: 'busy' })
    expect(await save(broken, 'Fixed')).toBe(true)
    await ui.until(() => pane() === 'Fixed' && !issue(), 'verified repair without approval')
    expect(await save('Fixed', broken)).toBe(true)
    await ui.until(() => !!issue()?.includes("doesn't compile"), 'another verified compile error')
    await writeFile(join(cwd, path), source('External'))
    await expect(peer.call('profile.reload', { cwd, name: 'default' })).rejects.toMatchObject({ kind: 'profile_not_allowed' })
    const allow = () => [...document.querySelectorAll<HTMLButtonElement>('.missing-pane button')].find(b => b.textContent === 'Allow profile')
    await ui.until(() => !!allow(), 'approve in pane')
    expect(pane()).toBeUndefined()
    allow()!.click()
    await ui.until(() => pane() === 'External', 'approved without another send')
  } finally { await ui?.unmount(); await daemon.close() }
})
