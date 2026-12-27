// A folder pane as its agent knows it: the kinds it's told say what pane_read gives and what reveal takes (files has
// no tools to load: its kind is told from the start); with no window drawing the pane, a read and a reveal are said not
// done, and args that don't fit the kind's schema are refused before any window is asked.
import { expect, it } from 'vitest'
import type { Pane } from '@superegotools/protocol'
import { callTool, say, testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import files from '../src/daemon.ts'

/** What a thread's agent was told by its prompt's sections, as they stand. */
async function sections(d: TestDaemon, thread: string) {
  const { value } = await d.call<{ value: { entries: { kind: string; model?: { sections?: Record<string, string | null> }[] }[] } }>('thread.watch', { thread })
  const now: Record<string, string> = {}
  for (const entry of value.entries.filter((e) => e.kind === 'pi.system')) {
    for (const [name, text] of Object.entries(entry.model?.[0]?.sections ?? {})) { if (text === null) delete now[name]; else now[name] = text }
  }
  return now
}

it("tells the agent what a folder pane does, and says when no window draws one", async () => {
  const daemon = await testDaemon({ onRequest: true, extensions: [files] })
  try {
    const thread = await daemon.thread()
    const pane = await daemon.call<Pane>('pane.open', { thread: thread.id, kind: 'folder', params: { path: 'src' } })
    await daemon.restart({
      model: [callTool('pane_read', { pane: pane.id }), callTool('pane_act', { pane: pane.id, act: 'reveal', args: { path: 'src/a.ts' } }), callTool('pane_act', { pane: pane.id, act: 'reveal', args: { line: 3 } }), say('No window.')],
    })
    // From a window showing it: what has the agent told of the panes.
    await daemon.call('thread.send', { thread: thread.id, text: 'show me src/a.ts in the tree', view: { visible: [pane.id] } })
    await daemon.idle(thread)
    expect((await daemon.toolCalls(thread)).map((c) => [c.name, c.result?.isError, c.result?.text])).toEqual([
      ['pane_read', true, expect.stringContaining(`No window draws pane ${pane.id} now`)],
      ['pane_act', true, expect.stringContaining(`No window draws pane ${pane.id} now (none open on this thread, or none new enough): nothing was done.`)],
      ['pane_act', true, expect.stringContaining('reveal takes { path }: show a file or folder in it')],
    ])
    const told = await sections(daemon, thread.id)
    expect(told.panes).toContain(`- "folder": { path }: a folder in the working folder ("" for the folder itself), as a tree to open its files from. pane_read: the tree as it's shown (the folders open, files and folders by path), the one selected, and the rows on screen. pane_act reveal { path }: show a file or folder in it (by its path in the working folder), the folders on the way opened, selected and marked; not opened in an editor`)
    expect(await daemon.transcript(thread)).toContain(`${pane.id} folder src`)
  } finally {
    await daemon.close()
  }
})
