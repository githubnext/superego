// What extensions add to the composer: the word a provider completes, what taking an item does to the text, what's
// read out of a sent message, and whose providers and readers a thread sees.
import { describe, expect, it, vi } from 'vitest'
import { defineApp, type ThreadInfo } from '@superegotools/protocol'
import { askFor, complete, completing, menuFor, readSent, sentWords, type Completion, type CompletionProvider, type CompletionWord, type Offered, type SentWith } from '../src/renderer/composer.ts'
import { defineUiExtension } from '../src/renderer/extension-api.ts'
import { createRegistry } from '../src/renderer/registry.tsx'
import { completionsIn, mentionSourcesIn, sentWithIn } from '../src/renderer/lookups.ts'
import type { MentionSource } from '../src/renderer/composer.ts'

const hash: CompletionProvider = {
  title: 'Tags',
  word(text, caret) {
    const match = /(?:^|\s)#(\w*)$/.exec(text.slice(0, caret))
    return match ? { start: caret - match[1]!.length - 1, query: match[1]! } : undefined
  },
  items: (word) => [{ label: `#${word.query}x`, insert: `#${word.query}x ` }],
}
const at: CompletionProvider = { title: 'People', word: (text, caret) => text[caret - 1] === '@' ? { start: caret - 1, query: '' } : undefined, items: () => [] }

describe('composer completions', () => {
  it('completes the word at the caret by the first provider that finds one, with those finding a word at the same place', () => {
    expect(completing([hash, at], 'see #wo', 7)).toEqual([{ provider: hash, word: { start: 4, query: 'wo' } }])
    expect(completing([hash, at], 'ask @', 5).map((f) => f.provider)).toEqual([at])
    expect(completing([hash, at], 'plain', 5)).toEqual([])
    // Two that find the same word (`/` opening the message: commands and skills) complete it together, in order; one
    // finding a word starting elsewhere doesn't join.
    const slash = (title: string, from = 0): CompletionProvider => ({ title, word: (text, caret) => text.startsWith('/') ? { start: from, query: text.slice(1, caret) } : undefined, items: () => [] })
    const [commands, skills, elsewhere] = [slash('Commands'), slash('Skills'), slash('Other', 1)]
    expect(completing([commands, elsewhere, skills], '/cl', 3).map((f) => f.provider.title)).toEqual(['Commands', 'Skills'])
  })
  it('puts an item in place of the word, the caret after it, without doubling the space after', () => {
    expect(complete('see #wo now', 7, 4, '#work ')).toEqual({ text: 'see #work now', caret: 10 })
    expect(complete('see #wo', 7, 4, '#work ')).toEqual({ text: 'see #work ', caret: 10 })
    expect(complete('see #wo.', 7, 4, '#work')).toEqual({ text: 'see #work.', caret: 9 })
  })
})

describe('what went with a sent message', () => {
  const marks: SentWith<string> = {
    read: (blocks) => ({ items: blocks.flatMap((b) => b.text?.startsWith('<mark ') ? [b.text.slice(6, -1)] : []), blocks: blocks.flatMap((b, i) => b.text?.startsWith('<mark ') ? [i] : []) }),
    component: () => null,
  }
  const nothing: SentWith = { read: () => undefined, component: () => null }
  it("finds each reader's items and leaves the blocks none claimed for the message's text", () => {
    const blocks = [{ type: 'text', text: 'hello' }, { type: 'text', text: '<mark a>' }, { type: 'image', data: 'x', mimeType: 'image/png' }, { type: 'text', text: '<mark b>' }]
    const { found, rest } = readSent([nothing, marks], blocks)
    expect(found).toEqual([{ reader: marks, items: ['a', 'b'] }])
    expect(rest).toEqual([blocks[0], blocks[2]])
  })
  it("draws the message's words as each reader that found something says, and as they are past one that throws", () => {
    const upper: SentWith<string> = { read: () => undefined, words: (text, items) => `${text.toUpperCase()} (${items.join(',')})` }
    const broken: SentWith<string> = { read: () => undefined, words: () => { throw new Error('no') } }
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const where = { machine: { id: 'local', label: 'local', state: 'connected' as const }, thread: { id: '1' } as ThreadInfo }
    expect(sentWords([{ reader: upper, items: ['a'] }, { reader: marks, items: ['b'] }, { reader: broken, items: ['c'] }], 'hi', where)).toBe('HI (a)')
    expect(error).toHaveBeenCalledOnce()
    error.mockRestore()
  })
})

describe('composer registrations', () => {
  const app = defineApp({ name: 'superego', id: 'superego' })
  const thread = (without?: string[]): ThreadInfo => ({
    id: '1', title: 't', cwd: '/', createdAt: 0, activeAt: 0, project: { root: '/', name: '/' }, status: { state: 'idle' }, ...(without ? { without } : {}),
  })
  const sent: SentWith = { read: () => undefined, component: () => null }
  const tags = defineUiExtension({ name: 'tags', setup(superego) { superego.composer.complete(hash); superego.composer.sentWith(sent) } })
  it("offers an extension's completions only where the thread has it, and draws what it sent with messages everywhere", () => {
    const registry = createRegistry(app, [tags], () => {})
    expect(completionsIn(registry, { machine: 'local', thread: thread() }).map((p) => p.title)).toEqual(['Tags'])
    expect(completionsIn(registry, { machine: 'local', thread: thread(['tags']) })).toEqual([])
    // A message it sent with went then; it's still drawn after the thread (or machine) does without it.
    expect(sentWithIn(registry, { machine: 'local', thread: thread(['tags']) })).toHaveLength(1)
  })
  it("keeps a profile's to that profile's threads, and takes them away when it's installed again", () => {
    const registry = createRegistry(app, [], () => {})
    const profile = { scope: 'user' as const, name: 'default', dir: '/p' }
    registry.installProfile('box', profile, [tags])
    const there = { machine: 'box', thread: { ...thread(), profile } }
    expect(completionsIn(registry, there)).toHaveLength(1)
    expect(sentWithIn(registry, there)).toHaveLength(1)
    expect(completionsIn(registry, { machine: 'box', thread: thread() })).toEqual([])
    expect(sentWithIn(registry, { machine: 'local', thread: { ...thread(), profile } })).toEqual([])
    registry.installProfile('box', profile, [])
    expect(completionsIn(registry, there)).toEqual([])
  })
})

describe('asking a provider as the word is typed', () => {
  const where = { machine: { id: 'local', label: 'local', state: 'connected' as const }, cwd: '/p', thread: { id: '1' } as ThreadInfo }
  /** A provider whose answers come when the test says, one per ask; its word carries a field of its own (`trigger`). */
  const slow = () => {
    const asked: { word: CompletionWord & { trigger: string }; answer: (items: Completion[]) => void }[] = []
    const provider: CompletionProvider<CompletionWord & { trigger: string }> = {
      title: 'Skills',
      word: (text, caret) => {
        const match = /(\$|\/skill:)(\w*)$/.exec(text.slice(0, caret))
        return match ? { start: match.index, query: match[2]!, trigger: match[1]! } : undefined
      },
      items: (word) => new Promise((answer) => asked.push({ word, answer })),
    }
    return { provider, asked }
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  const item = (label: string): Completion => ({ label, insert: `${label} ` })

  it('keeps the menu while the word grows, drops a late answer for an older word, and stays closed once dismissed', async () => {
    const { provider, asked } = slow()
    let offered: Offered | undefined
    const offer = (o: Offered) => { offered = o }
    const at = (text: string) => completing([provider], text, text.length)
    const co = at('$co')
    askFor(co, where, offer)
    asked[0]!.answer([item('$commit'), item('$code')])
    await settle()
    expect(menuFor(co, offered)?.map((i) => i.label)).toEqual(['$commit', '$code'])
    // Typed further: asked again, and until it answers, the menu is what the shorter word had.
    const com = at('$com')
    const stopCom = askFor(com, where, offer)
    expect(menuFor(com, offered)?.map((i) => i.label)).toEqual(['$commit', '$code'])
    // Typed further again before that answer came: it's dropped, and only the newest word's counts.
    stopCom()
    const comm = at('$comm')
    askFor(comm, where, offer)
    asked[1]!.answer([item('$stale')])
    asked[2]!.answer([item('$commit')])
    await settle()
    expect(menuFor(comm, offered)?.map((i) => i.label)).toEqual(['$commit'])
    // Esc where the word starts closes it; another word at the same place, by another trigger, isn't the same word.
    expect(menuFor(comm, offered, comm[0]!.word.start)).toBeUndefined()
    expect(menuFor(at('/skill:comm'), offered)).toBeUndefined()
    // Nothing offered: no menu.
    expect(menuFor(comm, { ...offered!, items: [] })).toBeUndefined()
  })

  it('offers nothing when the provider fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const offers: Offered[] = []
    const throws: CompletionProvider = { title: 'x', word: () => ({ start: 0, query: '' }), items: () => { throw new Error('no') } }
    const rejects: CompletionProvider = { title: 'y', word: () => ({ start: 0, query: '' }), items: async () => { throw new Error('no') } }
    const fine: CompletionProvider = { title: 'z', word: () => ({ start: 0, query: '' }), items: () => [{ label: 'ok', insert: 'ok' }] }
    askFor([{ provider: throws, word: { start: 0, query: '' } }], where, (o) => offers.push(o))
    askFor([{ provider: rejects, word: { start: 0, query: '' } }], where, (o) => offers.push(o))
    // Beside another, it leaves the menu to that one's.
    askFor([throws, fine].map((provider) => ({ provider, word: { start: 0, query: '' } })), where, (o) => offers.push(o))
    await settle()
    expect(offers.map((o) => o.items.map((i) => i.label))).toEqual([[], [], ['ok']])
    expect(offers[2]!.title).toBe('z')
    vi.restoreAllMocks()
  })
})

describe('offering again as late answers come', () => {
  const where = { machine: { id: 'local', label: 'local', state: 'connected' as const }, cwd: '/p' }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  it("offers a provider's update after its answer, with the others', and aborts what it was asked with once cancelled", async () => {
    let asked: Parameters<CompletionProvider['items']>[2] | undefined
    const late: CompletionProvider = { title: 'Late', word: () => ({ start: 0, query: '' }), items: (_w, _where, ask) => { asked = ask; return [{ label: 'a', insert: 'a' }] } }
    const other: CompletionProvider = { title: 'Other', word: () => ({ start: 0, query: '' }), items: async () => [{ label: 'o', insert: 'o' }] }
    const offers: string[][] = []
    const cancel = askFor([late, other].map((provider) => ({ provider, word: { start: 0, query: '' } })), where, (o) => offers.push(o.items.map((i) => i.label)))
    await settle()
    expect(offers).toEqual([['a', 'o']])
    asked!.update([{ label: 'a', insert: 'a' }, { label: 'b', insert: 'b' }])
    expect(offers.at(-1)).toEqual(['a', 'b', 'o'])
    expect(asked!.signal.aborted).toBe(false)
    cancel()
    expect(asked!.signal.aborted).toBe(true)
    asked!.update([{ label: 'stale', insert: 'stale' }])
    expect(offers).toHaveLength(2)
  })
})

describe('mention sources', () => {
  const app = defineApp({ name: 'superego', id: 'superego' })
  const thread = (extra: Partial<ThreadInfo> = {}): ThreadInfo => ({
    id: '1', title: 't', cwd: '/work', createdAt: 0, activeAt: 0, project: { root: '/work', name: 'work' }, status: { state: 'idle' }, ...extra,
  })
  const source = (kind: string, extra: Partial<MentionSource> = {}): MentionSource => ({ kind, title: kind, list: () => [], ...extra })
  const ext = (name: string, ...sources: MentionSource[]) => defineUiExtension({ name, setup(superego) { for (const s of sources) superego.composer.mention(s) } })
  const kinds = (list: readonly MentionSource[]) => list.map((s) => `${(s as { owner?: { extension: string } }).owner?.extension}:${s.kind}`)

  it("offers an app extension's in every thread but those going without it, and before there's a thread", () => {
    const registry = createRegistry(app, [ext('canvas', source('canvas'))], () => {})
    expect(kinds(mentionSourcesIn(registry, { machine: 'local', thread: thread() }))).toEqual(['canvas:canvas'])
    expect(mentionSourcesIn(registry, { machine: 'local', thread: thread({ without: ['canvas'] }) })).toEqual([])
    expect(kinds(mentionSourcesIn(registry, { machine: 'local' }))).toEqual(['canvas:canvas'])
  })

  it("keeps a profile's to its threads, a project's profile's to its project, an installed extension's everywhere, each gone with its own", () => {
    const registry = createRegistry(app, [], () => {})
    const mine = { scope: 'user' as const, name: 'notes', dir: '/home/me/.superego/profiles/notes' }
    const project = { scope: 'project' as const, name: 'default', dir: '/work/.superego/profiles/default' }
    const installed = { scope: 'user' as const, name: 'ink', dir: '/home/me/.superego/user-extensions/ink', extension: true as const }
    registry.installProfile('local', mine, [ext('notes', source('note'))])
    registry.installProfile('local', project, [ext('boards', source('board'))])
    registry.installProfile('local', installed, [ext('ink', source('ink'))], { installed: true })
    const at = (t: ThreadInfo) => kinds(mentionSourcesIn(registry, { machine: 'local', thread: t }))
    expect(at(thread({ profile: mine }))).toEqual(['notes:note', 'boards:board', 'ink:ink'])
    // Another profile in the project: the project's and the installed one's.
    expect(at(thread({ profile: { ...mine, name: 'other', dir: '/other' } }))).toEqual(['boards:board', 'ink:ink'])
    // Another project: the installed one's alone; as in the New thread dialog.
    expect(at(thread({ project: { root: '/elsewhere', name: 'elsewhere' } }))).toEqual(['ink:ink'])
    expect(kinds(mentionSourcesIn(registry, { machine: 'local' }))).toEqual(['ink:ink'])
    registry.installProfile('local', mine, [])
    registry.installProfile('local', project, [])
    registry.installProfile('local', installed, [], { installed: true })
    expect(at(thread({ profile: mine }))).toEqual([])
  })

  it("takes a thread's profile's kind before the app's, and refuses a kind that can't be one", () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const registry = createRegistry(app, [ext('canvas', source('canvas')), ext('copy', source('canvas'))], () => {})
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('mention kind canvas is already drawn by canvas'))
    const profile = { scope: 'user' as const, name: 'p', dir: '/p' }
    registry.installProfile('local', profile, [ext('mine', source('canvas'))])
    expect(kinds(mentionSourcesIn(registry, { machine: 'local', thread: thread({ profile }) }))).toEqual(['mine:canvas'])
    const failed = (s: MentionSource) => registry.installProfile('local', { ...profile, dir: '/q' }, [ext('bad', s)])[0]?.error
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(String(failed(source('Canvas')))).toMatch(/must be lowercase/)
    expect(String(failed(source('thread')))).toMatch(/Mentions extension's own/)
    expect(String(failed({ kind: 'x', title: 'x' }))).toMatch(/needs a list or a search/)
    expect(String(failed(source('x', { search: () => [] })))).toMatch(/needs a list or a search/)
    vi.restoreAllMocks()
  })

  it('answers what a UI half sees through composer.mentionSources', () => {
    let seen: readonly MentionSource[] = []
    const reader = defineUiExtension({ name: 'reader', setup(superego) { superego.composer.mention(source('note')); seen = superego.composer.mentionSources({ machine: { id: 'local', label: 'l', state: 'connected' }, cwd: '/' }) } })
    createRegistry(app, [reader], () => {})
    expect(seen.map((s) => s.kind)).toEqual(['note'])
  })
})

describe('words put in from elsewhere (a pane\'s mention)', async () => {
  const { insertWords } = await import('../src/renderer/composer-items.ts')
  it('goes where the caret was, a space either side, the caret after', () => {
    expect(insertWords('', 0, 0, '@pr:acme/app#7')).toEqual({ text: '@pr:acme/app#7 ', caret: 15 })
    expect(insertWords('Look at', 7, 7, '@a.ts')).toEqual({ text: 'Look at @a.ts ', caret: 14 })
    expect(insertWords('Look at  and fix', 8, 8, '@a.ts')).toEqual({ text: 'Look at @a.ts and fix', caret: 14 })
    expect(insertWords('Look at and fix', 7, 7, '@a.ts')).toEqual({ text: 'Look at @a.ts and fix', caret: 14 })
    expect(insertWords('Lookat', 4, 4, '@a.ts')).toEqual({ text: 'Look @a.ts at', caret: 11 })
  })
  it('replaces what was selected', () => {
    expect(insertWords('Look at this one', 8, 12, '@a.ts')).toEqual({ text: 'Look at @a.ts one', caret: 14 })
  })
})

describe("a pane's mention as the composer writes it", async () => {
  const { paneMentionRef } = await import('../src/renderer/panes.tsx')
  it("writes an extension's kind, and the Mentions extension's own as @ does", () => {
    expect(paneMentionRef({ kind: 'pr', id: 'acme/app#7' }, '/work')).toEqual({ ref: '@pr:acme/app#7' })
    expect(paneMentionRef({ kind: 'file', id: 'src/a.ts' }, '/work')).toEqual({ ref: '@src/a.ts' })
    expect(paneMentionRef({ kind: 'file', id: 'my notes/plan.md' }, '/work')).toEqual({ ref: '@"my notes/plan.md"' })
    expect(paneMentionRef({ kind: 'thread', id: '42' }, '/work')).toEqual({ ref: '@thread:42' })
  })
  it("names a file in the thread's folder by its path there, and none outside it", () => {
    expect(paneMentionRef({ kind: 'file', id: '/work/src/a.ts' }, '/work/')).toEqual({ ref: '@src/a.ts' })
    expect(paneMentionRef({ kind: 'folder', id: '/work/src' }, '/work')).toEqual({ ref: '@src' })
    expect(paneMentionRef({ kind: 'file', id: '/etc/hosts' }, '/work')).toBeUndefined()
  })
  it("says why an id can't be mentioned", () => {
    expect(paneMentionRef({ kind: 'note', id: 'say "hi"' }, '/work')).toEqual({ problem: expect.stringContaining("can't name") })
  })
})
