// Extensions loaded on request (ExtensionAbout.load): a bundled one that isn't core gives its tools and instructions to a
// thread's agent once it loads it; a core one, or one that says `load: 'always'`, from the start.
import { afterEach, expect, it } from 'vitest'
import { defineDaemonExtension, defineExtension, defineTool, obj, section } from '../src/index.ts'
import { callTool, say, testDaemon, type TestDaemon } from '../src/testing.ts'

let daemon: TestDaemon | undefined
afterEach(async () => { await daemon?.close(); daemon = undefined })

/** A bundled extension with a tool and a section, as `about` says it loads. */
const extension = (name: string, about: { core?: true; load?: 'always' } = {}) => defineDaemonExtension({
  name, version: '1.0.0', api: '^5.70', title: name === 'maps' ? 'Maps' : name, description: `Draw ${name}.`, ...about,
  setup(superego) {
    superego.agent(defineExtension({
      name,
      tools: [defineTool({ name: `${name}_draw`, description: `Draw ${name}.`, parameters: obj({}), async execute() { return { output: [{ type: 'text', text: `drew ${name}` }] } } })],
      sections: [section(`${name}_guide`, () => `How to draw ${name}.`)],
    }))
  },
})

/** What a thread's agent was told by its prompt's sections, as its transcript keeps them: each change, in order. */
async function toldIn(d: TestDaemon, thread: string) {
  const { value } = await d.call<{ value: { entries: { kind: string; model?: { sections?: Record<string, string | null> }[] }[] } }>('thread.watch', { thread })
  return value.entries.filter((e) => e.kind === 'pi.system').map((e) => e.model?.[0]?.sections ?? {})
}

it("gives a thread's agent an on-request extension's tools and instructions once it loads it, and a core or always one's from the start", async () => {
  daemon = await testDaemon({
    onRequest: true,
    extensions: [extension('maps'), extension('notes', { core: true }), extension('tally', { load: 'always' })],
    model: [callTool('maps_draw'), callTool('load_extension', { name: 'maps' }), callTool('maps_draw'), callTool('notes_draw'), callTool('tally_draw'), say('done')],
  })
  const thread = await daemon.thread('Draw a map')
  const calls = await daemon.toolCalls(thread)
  expect(calls.map((c) => [c.name, c.result?.isError, c.result?.text])).toEqual([
    ['maps_draw', true, expect.stringMatching(/not available/)],
    ['load_extension', false, 'Loaded maps: maps_draw.'],
    ['maps_draw', false, 'drew maps'],
    ['notes_draw', false, 'drew notes'],
    ['tally_draw', false, 'drew tally'],
  ])
  const [first, ...after] = await toldIn(daemon, thread.id)
  expect(first!.extensions_to_load).toContain('- maps: Draw maps.')
  expect(first!.maps_guide).toBeUndefined()
  expect(first!.notes_guide).toContain('How to draw notes.')
  expect(first!.tally_guide).toContain('How to draw tally.')
  // Loaded: its instructions told, and no longer offered to load (a change says only what changed: removed, null).
  expect(after.at(-1)!.maps_guide).toContain('How to draw maps.')
  expect(after.at(-1)!.extensions_to_load).toBeNull()
})

it('says why an extension a thread lacks can\'t be loaded, and which there are', async () => {
  daemon = await testDaemon({
    onRequest: true,
    extensions: [extension('maps'), extension('charts')],
    model: [callTool('load_extension', { name: 'nope' }), say('done')],
  })
  await daemon.call('settings.set', { key: 'extensions.charts', value: false })
  const thread = await daemon.thread('Load nothing')
  const [call] = await daemon.toolCalls(thread)
  expect(call!.result).toEqual({ isError: true, text: expect.stringContaining('There is no extension nope to load. Those there are: maps.') })
})

it('loads every extension from the start for a scripted model, unless asked to keep them on request', async () => {
  daemon = await testDaemon({ extensions: [extension('maps')], model: [callTool('maps_draw'), say('done')] })
  const thread = await daemon.thread('Draw a map')
  expect((await daemon.toolCalls(thread)).map((c) => c.result?.text)).toEqual(['drew maps'])
})

it("loads those a thread's profile names in `load` from its first turn, and says which it can't", async () => {
  daemon = await testDaemon({
    onRequest: true,
    extensions: [extension('maps'), extension('charts')],
    profile: { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ load: ['maps', 'nope', 'coding-tools'] })\n` },
    model: [callTool('maps_draw'), callTool('charts_draw'), say('done')],
  })
  const thread = await daemon.thread('Draw')
  expect((await daemon.toolCalls(thread)).map((c) => [c.name, c.result?.isError])).toEqual([['maps_draw', false], ['charts_draw', true]])
  const [listed] = await daemon.call<{ problems?: string[] }[]>('profile.list', { user: true })
  expect(listed!.problems).toEqual(["load: nope isn't an extension here", 'load: coding-tools is in every thread from the start already'])
})
