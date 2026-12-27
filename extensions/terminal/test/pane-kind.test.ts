// A terminal pane as its agent knows it (shared.ts' private kind, with what reads one instead): the kinds it's told say
// what reads it (terminal_read) and that nothing types in it, before the extension is loaded too; an open one is told by
// its id and kind alone; pane_read and pane_act on it are refused, saying what instead; and what the user's shell
// printed reaches the model through none of it.
import { expect, it } from 'vitest'
import { Channels, type Pane } from '@superegotools/protocol'
import { callTool, say, testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import { terminalExtension } from '../src/daemon.ts'
import { Framing, IO } from '../src/shared.ts'

/** What a thread's agent was told by its prompt's sections, as they stand. */
async function sections(d: TestDaemon, thread: string) {
  const { value } = await d.call<{ value: { entries: { kind: string; model?: { sections?: Record<string, string | null> }[] }[] } }>('thread.watch', { thread })
  const now: Record<string, string> = {}
  for (const entry of value.entries.filter((e) => e.kind === 'pi.system')) {
    for (const [name, text] of Object.entries(entry.model?.[0]?.sections ?? {})) { if (text === null) delete now[name]; else now[name] = text }
  }
  return now
}

it("keeps a terminal's output the user's: told what reads it instead, pane_read and pane_act refused", async () => {
  const daemon = await testDaemon({ onRequest: true, extensions: [terminalExtension({ shell: () => ({ file: '/bin/bash', args: ['--norc', '--noprofile'] }) })] })
  try {
    const thread = await daemon.thread()
    const pane = await daemon.call<Pane>('pane.open', { thread: thread.id, kind: 'terminal' })
    // The user's shell prints something of theirs.
    const channel = await Channels.of(daemon.peer).open(IO, { thread: thread.id, pane: pane.id, cols: 80, rows: 24 })
    const framing = new Framing()
    let seen = ''
    channel.onData((bytes) => { const { replayed, live } = framing.split(bytes); seen += new TextDecoder().decode(replayed) + new TextDecoder().decode(live) })
    channel.write(new TextEncoder().encode("echo 'hunter'2\n"))
    await daemon.until(() => seen.includes('hunter2'), 'the shell printing', 10_000)

    await daemon.restart({ model: [callTool('pane_read', { pane: pane.id }), callTool('pane_act', { pane: pane.id, act: 'reveal', args: { line: 1 } }), say('I can’t read it.')] })
    // From a window showing it: what has the agent told of the panes.
    await daemon.call('thread.send', { thread: thread.id, text: 'what does my terminal say?', view: { visible: [pane.id] } })
    await daemon.idle(thread)
    const instead = 'Instead: terminal_read reads one only if you opened it or the user mentions it; nothing types in it for you.'
    expect((await daemon.toolCalls(thread)).map((c) => [c.name, c.result?.isError, c.result?.text])).toEqual([
      ['pane_read', true, expect.stringContaining(`Pane ${pane.id} is a terminal pane, which is private: what it shows is the user's. ${instead}`)],
      ['pane_act', true, expect.stringContaining(`Pane ${pane.id} is a terminal pane, which is private: what it shows is the user's. ${instead}`)],
    ])
    // Told of the kind (not loaded yet: on request), and of the pane by its id and kind alone.
    const told = await sections(daemon, thread.id)
    expect(told.panes).toContain('- "terminal": {}: a shell in the working folder, for the user ({ n: 2 } for another beside it). Not pane_read: terminal_read reads one only if you opened it or the user mentions it; nothing types in it for you')
    expect(told.extensions_to_load).toContain('- terminal:')
    const transcript = await daemon.transcript(thread)
    expect(transcript).toContain(`${pane.id} terminal · private`)
    expect(transcript).not.toContain('hunter2')
  } finally {
    await daemon.close()
  }
})
