// A Browser pane as its agent knows it: not read with pane_read or acted in with pane_act (its page has its own tools,
// with the page's rules and the user's takeover), and told so: in the kinds, before the extension is loaded too, and
// in their refusal, which names browser_snapshot.
import { expect, it } from 'vitest'
import type { Pane } from '@superegotools/protocol'
import { callTool, say, testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import browser from '../src/daemon.ts'

/** What a thread's agent was told by its prompt's sections, as they stand. */
async function sections(d: TestDaemon, thread: string) {
  const { value } = await d.call<{ value: { entries: { kind: string; model?: { sections?: Record<string, string | null> }[] }[] } }>('thread.watch', { thread })
  const now: Record<string, string> = {}
  for (const entry of value.entries.filter((e) => e.kind === 'pi.system')) {
    for (const [name, text] of Object.entries(entry.model?.[0]?.sections ?? {})) { if (text === null) delete now[name]; else now[name] = text }
  }
  return now
}

it('says a Browser pane is read with the browser tools instead, in its kind and in pane_read\'s refusal', async () => {
  const daemon = await testDaemon({ onRequest: true, extensions: [browser] })
  try {
    const thread = await daemon.thread()
    const pane = await daemon.call<Pane>('pane.open', { thread: thread.id, kind: 'browser', params: { url: 'http://localhost:5173/?token=s3cret' } })
    await daemon.restart({ model: [callTool('pane_read', { pane: pane.id }), callTool('pane_act', { pane: pane.id, act: 'click', args: {} }), say('Use the browser tools.')] })
    await daemon.send(thread, 'what does the page say?')
    const instead = 'Instead: browser_snapshot reads its page and the other browser_ tools act in it (the browser extension: load_extension browser first if not loaded).'
    expect((await daemon.toolCalls(thread)).map((c) => [c.name, c.result?.isError, c.result?.text])).toEqual([
      ['pane_read', true, expect.stringContaining(`A browser pane can't be read with pane_read. ${instead}`)],
      ['pane_act', true, expect.stringContaining(`A browser pane doesn't take "click": its kind offers no acts. ${instead}`)],
    ])
    const told = await sections(daemon, thread.id)
    expect(told.panes).toContain('optional viewport: { width, height? } in px. Not pane_read: browser_snapshot reads its page and the other browser_ tools act in it (the browser extension: load_extension browser first if not loaded)')
    expect(told.extensions_to_load).toContain('- browser:')
    // Its address isn't told: it may carry a secret.
    expect(await daemon.transcript(thread)).not.toContain('s3cret')
  } finally {
    await daemon.close()
  }
})
