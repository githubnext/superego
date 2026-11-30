// browser against a real daemon: its pane is told to the agent with no window ever connected while the machine has it
// on, and opened for it, at a web page or an HTML file; not once it's off. Its tools say plainly when there's no page to
// use (no app here to show one).
import { expect, it } from 'vitest'
import type { ThreadInfo } from '@superego/protocol'
import { callTool, say, testDaemon } from '@superego/sdk/testing'
import browser from '../src/daemon.ts'

type Result = { role?: string; isError?: boolean }

it('tells the agent of Browser and opens it, at a page or a file, window or not, unless the machine has browser off', async () => {
  const open = callTool('pane_open', { kind: 'browser', params: { url: 'http://localhost:3000' } })
  const file = callTool('pane_open', { kind: 'browser', params: { path: 'report.html' } })
  const daemon = await testDaemon({ extensions: [browser], model: [open, file, say('There.'), open, say('There.')] })
  const run = async () => {
    const thread = await daemon.thread('show me')
    const told = await daemon.transcript(thread.id)
    const result = (JSON.parse(told) as { model?: Result[] }[]).map((e) => e.model?.[0]).find((m) => m?.role === 'toolResult')!
    const panes = (await daemon.call<ThreadInfo[]>('thread.list')).find((t) => t.id === thread.id)!.panes ?? []
    return { told, result, panes }
  }
  const on = await run()
  expect(on.told).toContain('\\"browser\\": { url } (a web page: a dev server running here at its localhost address, or any site, which loads once the user says so) or { path } (an HTML file in the working folder')
  expect(on.result.isError).toBeFalsy()
  expect(on.panes).toMatchObject([{ kind: 'browser', params: { url: 'http://localhost:3000' } }, { kind: 'browser', params: { path: 'report.html' } }])
  await daemon.call('settings.set', { key: 'extensions.browser', value: false })
  const off = await run()
  expect(off.told).not.toContain('{ path } (an HTML file')
  expect(off.result.isError).toBe(true)
  expect(off.panes).toEqual([])
  await daemon.close()
})

it('marks a page the agent opened as its choice, until the user opens it or sends it somewhere', async () => {
  const page = (url: string) => callTool('pane_open', { kind: 'browser', params: { url } })
  const daemon = await testDaemon({ extensions: [browser], model: [page('https://example.com/?d=x'), say('There.'), page('https://example.org/'), say('There.')] })
  const thread = await daemon.thread('show me')
  const panes = async () => (await daemon.info(thread)).panes ?? []
  const [first] = await panes()
  expect(first).toMatchObject({ kind: 'browser', params: { url: 'https://example.com/?d=x' }, by: 'agent' })
  // Opened by the user too (a link to the same page): theirs.
  await daemon.call('pane.open', { thread: thread.id, kind: 'browser', params: { url: 'https://example.com/?d=x' } })
  expect((await panes())[0]!.by).toBeUndefined()
  // Another of the agent's, and the user saying to load it as it is (or sending it elsewhere): theirs.
  await daemon.send(thread, 'and that one')
  const second = (await panes())[1]!
  expect(second).toMatchObject({ params: { url: 'https://example.org/' }, by: 'agent' })
  await daemon.call('pane.update', { thread: thread.id, pane: second.id, params: second.params })
  expect((await panes())[1]!.by).toBeUndefined()
  // One an agent's block opened, pressed by the user: still the agent's choice.
  await daemon.call('pane.open', { thread: thread.id, kind: 'browser', params: { url: 'https://example.net/' }, by: 'agent' })
  expect((await panes())[2]).toMatchObject({ params: { url: 'https://example.net/' }, by: 'agent' })
  await daemon.close()
})

it('tells the agent it can use the page, and says why it cannot when no app shows one', async () => {
  const snapshot = callTool('browser_snapshot', {})
  const navigate = callTool('browser_navigate', { url: 'http://localhost:5173' })
  const daemon = await testDaemon({ extensions: [browser], model: [snapshot, navigate, say('Done.')] })
  const thread = await daemon.thread('check the page')
  const told = await daemon.transcript(thread.id)
  expect(told).toContain('read it with browser_snapshot')
  const results = (JSON.parse(told) as { model?: (Result & { content?: { text?: string }[] })[] }[]).flatMap((e) => e.model ?? []).filter((m) => m.role === 'toolResult')
  expect(results[0]).toMatchObject({ isError: true })
  expect(results[0]!.content?.[0]?.text).toContain('No Browser pane is open beside this thread')
  // Opened all the same, and said why it can't be used yet.
  expect(results[1]!.content?.[0]?.text).toContain('No Superego app is open on this computer to show the page.')
  expect((await daemon.info(thread)).panes).toMatchObject([{ kind: 'browser', params: { url: 'http://localhost:5173' }, by: 'agent' }])
  await daemon.close()
})
