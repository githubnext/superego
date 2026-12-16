// Editable sibling handoff drafts (`thread.handoffDraft`): deterministic, read-only, zero inference, preserves the
// original thread untouched, works across Superego and external agent kinds, strips attachments/images/hidden agent
// context, respects `at` and `cleared`, refuses hidden/extension-owned threads, and keeps external agent fork refused.
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { AssistantEntry, defineTask, type EntryId, type EntryRecord } from '@earendil-works/pi-durable'
import { defineAction, defineApp, MESSAGE_ENTRY, NOTE_ENTRY, obj, PROTOCOL_VERSION, type HandoffDraftResult, type RpcPeer, type ThreadInfo } from '@superegotools/protocol'
import { contentOf } from '../src/attachments.ts'
import { buildSiblingHandoff } from '../src/handoff.ts'
import { connectSocket, defineDaemonExtension, listen, openDaemon, type ThreadState } from '../src/index.ts'
import { until } from './until.ts'

const SUPEREGO = defineApp({ name: 'superego', id: 'superego' })
let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-handoff-draft-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

/** External agent task that answers deterministically without any LLM/provider call. */
const VendorTurn = defineTask<Record<string, never>, { phase: 'run' }, { entryId: EntryId }>({
  name: 'vendor-agent.turn', version: 1, initial: () => ({ phase: 'run' }),
  phases: {
    run: async (_task, runtime, context) => {
      await runtime.commit(async (tx) => {
        const entry = await tx.appendEntry(AssistantEntry, runtime.conversationId, {
          model: [{
            role: 'assistant',
            content: [
              { type: 'toolCall', id: 'tc-1', name: 'edit', arguments: { path: 'src/server.ts' } },
              { type: 'text', text: 'Updated src/server.ts to bind the health endpoint.' },
            ],
            api: 'x', provider: 'x', model: 'vendor-1',
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            stopReason: 'stop', timestamp: Date.now(),
          }] as never,
        })
        return { status: 'terminal', outcome: { status: 'completed', result: { entryId: entry.id } } }
      }, context)
    },
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(async () => ({ status: 'terminal', outcome: { status: 'aborted' } }), context)
  },
})

async function open() {
  process.env.SUPEREGO_MODEL = 'faux'
  mkdirSync(join(dir, 'home', 'profiles', 'vendor'), { recursive: true })
  writeFileSync(join(dir, 'home', 'profiles', 'vendor', 'profile.ts'), "export default { agent: 'vendor-agent' }\n")
  let extState: ThreadState<{ session: string }> | undefined
  const vendor = defineDaemonExtension({
    name: 'vendor-agent', title: 'Vendor Agent', description: 'Test external agent',
    setup(superego) {
      extState = superego.state<{ session: string }>()
      superego.agentKind({
        name: 'vendor-agent',
        runner: VendorTurn,
      })
      superego.thread({
        async started(thread) {
          if (thread.agent?.kind === 'vendor-agent') await extState!.set(thread.id, { session: `sess-${thread.id}` })
        },
      })
    },
  })
  const own = defineDaemonExtension({
    name: 'own', title: 'Own', description: 'Hidden thread owner',
    setup(superego) {
      superego.action(defineAction({
        id: 'own.hidden', title: 'Start hidden', runs: 'machine', expose: ['ui'], params: obj({}),
        run: () => superego.threads.start({ cwd: dir, title: 'Secret', hidden: true }),
      }))
    },
  })
  const daemon = await openDaemon({
    app: SUPEREGO, dataDir: join(dir, 'home'), defaultCwd: dir, agentsDir: join(dir, 'agents'),
    extensions: [vendor, own],
  })
  const server = await listen(daemon, join(dir, 'home', 'daemon.sock'))
  const { peer, socket } = await connectSocket(join(dir, 'home', 'daemon.sock'))
  await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
  const close = async () => { socket.destroy(); server.close(); await daemon.close(); delete process.env.SUPEREGO_MODEL }
  return { peer, daemon, extState: () => extState!, close }
}

const idle = (peer: RpcPeer, id: string) => until(async () => {
  const list = await peer.call<ThreadInfo[]>('thread.list', {})
  return list.find((t) => t.id === id)?.status.state === 'done'
})

it('buildSiblingHandoff deterministically strips attachments, images, notes, and trailing agent context', () => {
  const entries = [
    { id: 1 as EntryId, kind: NOTE_ENTRY, data: { text: 'System notice' }, model: [] },
    {
      id: 2 as EntryId, kind: MESSAGE_ENTRY, data: { context: 1 },
      model: [{
        role: 'user',
        content: [
          { type: 'text', text: 'Fix the login route.' },
          { type: 'text', text: '<attachment name="spec.txt" type="text/plain" path="/tmp/spec.txt">secret</attachment>' },
          { type: 'image', data: 'BASE64DATA', mimeType: 'image/png' },
          { type: 'text', text: 'HIDDEN_AGENT_ONLY_SKILL_CONTEXT' },
        ],
      }],
    },
    {
      id: 3 as EntryId, kind: 'pi.assistant', data: {},
      model: [{
        role: 'assistant',
        content: [
          { type: 'toolCall', id: 'c1', name: 'edit', arguments: { path: 'src/auth.ts' } },
          { type: 'text', text: 'Updated src/auth.ts and verified the redirect.' },
        ],
      }],
    },
  ] as unknown as EntryRecord[]

  const result = buildSiblingHandoff(entries, { title: 'Login fix', runtime: 'Claude Agent' })
  expect(result.omitted).toEqual({ attachments: 1, images: 1, truncated: false })
  expect(result.prompt).toContain('Continuing from "Login fix" (previously on Claude Agent).')
  expect(result.prompt).toContain('## Files touched\n- src/auth.ts')
  expect(result.prompt).toContain('User:\nFix the login route.')
  expect(result.prompt).toContain('Assistant:\nUpdated src/auth.ts and verified the redirect.')
  expect(result.prompt).not.toContain('spec.txt')
  expect(result.prompt).not.toContain('BASE64DATA')
  expect(result.prompt).not.toContain('HIDDEN_AGENT_ONLY_SKILL_CONTEXT')
  expect(result.prompt).not.toContain('System notice')
})

it('counts real contentOf image attachments once alongside file attachments and inline images without transferring contents', async () => {
  const realImageData = Buffer.from('FAKE_PNG_BYTES_12345').toString('base64')
  const fileData = Buffer.from('TOP_SECRET_FILE_CONTENTS_98765').toString('utf8')
  const content = await contentOf(join(dir, 'attachments'), 'Compare these assets.', [
    { name: 'screenshot.png', mimeType: 'image/png', data: realImageData },
    { name: 'notes.txt', mimeType: 'text/plain', data: Buffer.from(fileData).toString('base64') },
  ])
  expect(Array.isArray(content)).toBe(true)
  const blocks = [...(content as { type: string; text?: string; data?: string; mimeType?: string }[]), {
    type: 'image', data: 'STANDALONE_INLINE_IMAGE_DATA', mimeType: 'image/webp',
  }]
  const entries = [{
    id: 1 as EntryId, kind: MESSAGE_ENTRY, data: {},
    model: [{ role: 'user', content: blocks }],
  }] as unknown as EntryRecord[]

  const result = buildSiblingHandoff(entries, { title: 'Asset review', runtime: 'Superego' })
  // Real contentOf image counts once (not as both attachment and image), plus 1 text file and 1 standalone inline image.
  expect(result.omitted).toEqual({ attachments: 1, images: 2, truncated: false })
  expect(result.prompt).toContain('User:\nCompare these assets.')
  expect(result.prompt).not.toContain('screenshot.png')
  expect(result.prompt).not.toContain('notes.txt')
  expect(result.prompt).not.toContain('TOP_SECRET_FILE_CONTENTS_98765')
  expect(result.prompt).not.toContain(realImageData)
  expect(result.prompt).not.toContain('STANDALONE_INLINE_IMAGE_DATA')
})

it('counts real sent image and file attachments accurately end-to-end in thread.handoffDraft', async () => {
  const { peer, close } = await open()
  try {
    const pngBase64 = Buffer.from('REAL_PNG_PAYLOAD').toString('base64')
    const txtBase64 = Buffer.from('PRIVATE_SPEC_BODY').toString('base64')
    const source = await peer.call<ThreadInfo>('thread.start', {
      cwd: dir, title: 'Design check', profile: 'vendor', prompt: 'Inspect attached files',
      attachments: [
        { name: 'mock.png', mimeType: 'image/png', data: pngBase64 },
        { name: 'spec.md', mimeType: 'text/markdown', data: txtBase64 },
      ],
    })
    await idle(peer, source.id)

    const draft = await peer.call<HandoffDraftResult>('thread.handoffDraft', { thread: source.id })
    expect(draft.omitted).toEqual({ attachments: 1, images: 1, truncated: false })
    expect(draft.prompt).toContain('Inspect attached files')
    expect(draft.prompt).not.toContain('PRIVATE_SPEC_BODY')
    expect(draft.prompt).not.toContain(pngBase64)
    expect(draft.prompt).not.toContain('mock.png')
    expect(draft.prompt).not.toContain('spec.md')
  } finally { await close() }
})

it('builds an exact editable sibling handoff for an external agent thread without mutating it, transferring state, or calling any model', async () => {
  const { peer, extState, close } = await open()
  try {
    const source = await peer.call<ThreadInfo>('thread.start', {
      cwd: dir, title: 'API health', profile: 'vendor', prompt: 'Add /healthz endpoint',
    })
    await idle(peer, source.id)
    // Add a child thread to prove children are NOT reparented.
    const child = await peer.call<ThreadInfo>('thread.start', { cwd: dir, title: 'Subtask', parent: source.id })
    const beforeThreads = await peer.call<ThreadInfo[]>('thread.list', {})

    const draft = await peer.call<HandoffDraftResult>('thread.handoffDraft', { thread: source.id })
    expect(draft.title).toBe('API health (handoff)')
    expect(draft.cwd).toBe(dir)
    expect(draft.source).toEqual({ thread: source.id, title: 'API health', runtime: 'Vendor Agent' })
    expect(draft.omitted).toEqual({ attachments: 0, images: 0, truncated: false })
    expect(draft.prompt).toContain('Continuing from "API health" (previously on Vendor Agent).')
    expect(draft.prompt).toContain('## Files touched\n- src/server.ts')
    expect(draft.prompt).toContain('User:\nAdd /healthz endpoint')
    expect(draft.prompt).toContain('Assistant:\nUpdated src/server.ts to bind the health endpoint.')

    // Full isolation: no new thread created, source untouched, child untouched, vendor session state untouched.
    const afterThreads = await peer.call<ThreadInfo[]>('thread.list', {})
    expect(afterThreads.map((t) => t.id)).toEqual(beforeThreads.map((t) => t.id))
    const afterSource = afterThreads.find((t) => t.id === source.id)!
    expect(afterSource.continuedIn).toBeUndefined()
    expect(afterSource.continues).toBeUndefined()
    expect(afterThreads.find((t) => t.id === child.id)!.parent).toBe(source.id)
    expect(await extState().get(source.id)).toEqual({ session: `sess-${source.id}` })

    // No pretend fork on external agent threads.
    await expect(peer.call('thread.fork', { thread: source.id, at: 1 })).rejects.toThrow(/can't be forked/)
    // Destructive replacement handoff also stays refused for external agent threads.
    await expect(peer.call('thread.handoff', { thread: source.id })).rejects.toThrow(/can't be continued/)
  } finally { await close() }
})

it('respects `at` entry boundary and rejects hidden/extension-owned threads or missing entries', async () => {
  const { peer, close } = await open()
  try {
    const source = await peer.call<ThreadInfo>('thread.start', { cwd: dir, title: 'Multi-turn', prompt: 'first question' })
    await idle(peer, source.id)
    await peer.call('thread.send', { thread: source.id, text: 'second question' })
    await idle(peer, source.id)

    const { entries } = await peer.call<{ entries: { id: number; model?: { role?: string; content?: unknown }[] }[] }>('thread.history', { thread: source.id, before: 999999 })
    const firstUser = entries.find((e) => e.model?.[0]?.role === 'user' && JSON.stringify(e.model[0].content).includes('first question'))!
    const bounded = await peer.call<HandoffDraftResult>('thread.handoffDraft', { thread: source.id, at: firstUser.id })
    expect(bounded.source.at).toBe(firstUser.id)
    expect(bounded.prompt).toContain('first question')
    expect(bounded.prompt).not.toContain('second question')

    await expect(peer.call('thread.handoffDraft', { thread: source.id, at: 999999 })).rejects.toThrow(/No entry/)

    const hidden = await peer.call<ThreadInfo>('own.hidden', {})
    await expect(peer.call('thread.handoffDraft', { thread: hidden.id })).rejects.toThrow(/extension's own thread/)
  } finally { await close() }
})
