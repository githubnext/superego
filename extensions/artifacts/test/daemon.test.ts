// artifacts against a real daemon: publish_artifact checks what it's given, keeps it with the thread (published as
// artifacts.list), a new version for the same path, with a preview where it can show one, and says what it couldn't.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { Json } from '@superegotools/protocol'
import { callTool, callTools, say, testDaemon } from '@superegotools/sdk/testing'
import { png } from '@superegotools/daemon/image-fixtures'
import artifacts, { EXCERPT, excerptOf, keyOf } from '../src/daemon.ts'
import { ARTIFACTS, type Artifact } from '../src/shared.ts'

let dir: string
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const publish = (id: string, args: Record<string, Json>) => callTool('publish_artifact', args, id)
type Result = { role?: string; toolCallId?: string; isError?: boolean; content?: { text?: string }[]; details?: Artifact }

/** A daemon whose model makes `calls` in a thread in `dir/project`; each call's result, and the thread's artifacts. */
async function run(calls: ReturnType<typeof callTools>[], options: Parameters<typeof testDaemon>[0] = {}) {
  const daemon = await testDaemon({ extensions: [artifacts], dataDir: join(dir, 'home'), model: [...calls, say('There.')], ...options })
  const thread = await daemon.thread('publish it', { cwd: join(dir, 'project') })
  const results = new Map((JSON.parse(await daemon.transcript(thread.id)) as { model?: Result[] }[]).map((e) => e.model?.[0])
    .filter((m): m is Result => m?.role === 'toolResult').map((m) => [m.toolCallId!, m]))
  const list = await daemon.watch<Artifact[]>(ARTIFACTS, { scope: thread.id })
  return { daemon, thread, results, list: list.value }
}
const text = (r: Result | undefined) => r?.content?.map((c) => c.text).join('') ?? ''

it('gives the agent publishing and authoring guidance only after it loads Artifacts', async () => {
  dir = await mkdtemp(join(tmpdir(), 'superego-artifacts-'))
  await mkdir(join(dir, 'project'))
  const { daemon, thread } = await run([callTool('load_extension', { name: 'artifacts' })], { onRequest: true })
  try {
    type Entry = { kind: string; model?: { sections?: { artifacts?: string } }[] }
    const entries: Entry[] = JSON.parse(await daemon.transcript(thread.id))
    const [first, ...changes] = entries.filter((e) => e.kind === 'pi.system').map((e) => e.model?.[0]?.sections)
    expect(first).toBeDefined()
    expect(first?.artifacts).toBeUndefined()
    const prompt = changes.find((s) => s?.artifacts)?.artifacts
    expect(prompt).toContain('publish_artifact')
    expect(prompt).toContain('Publish the same path again')
    expect(prompt).toContain('Markdown')
    expect(prompt).toContain('self-contained')
    expect(prompt).toContain('what could change it')
    expect(prompt).toContain('annotate the difference')
    expect(prompt).toContain('Count checks left')
    expect(prompt).toContain('Never invent results')
    const css = prompt?.match(/<style>([\s\S]+?)<\/style>/)?.[1]
    for (const token of ['paper', 'ink', 'muted', 'blue']) {
      expect(css).toContain(`--${token}:light-dark(`)
      expect(css).toContain(`var(--${token})`)
    }
    expect(css).toContain('16px/1.5 system-ui')
    expect(css).toContain('max-width:66ch')
    expect(css).toContain('25px/1.16')
    expect(css).toContain('tabular-nums')
    expect(prompt).toContain('narrow pane in light and dark')
    expect(prompt).toContain('try every interaction')
    expect(prompt).toContain('keyboard focus')
  } finally {
    await daemon.close()
  }
})

it('publishes files and pages, one card each, a new version for the same path', async () => {
  dir = await mkdtemp(join(tmpdir(), 'superego-artifacts-'))
  await mkdir(join(dir, 'project/out'), { recursive: true })
  await writeFile(join(dir, 'project/out/audit.html'), '<h1>Audit</h1>')
  await writeFile(join(dir, 'project/notes.md'), `---\ntitle: x\n---\n# Findings\n\n${'All good. '.repeat(100)}`)
  await writeFile(join(dir, 'project/mock.png'), png(40, 30))
  await writeFile(join(dir, 'project/shot.png'), png(12, 8))
  await writeFile(join(dir, 'project/spec.pdf'), '%PDF-1.7\n…')
  const captured: string[] = []
  const { daemon, thread, results, list } = await run([
    publish('html', { path: 'out/audit.html', title: 'Accessibility audit', summary: 'Three **contrast** problems.' }),
    publish('md', { path: join(dir, 'project/notes.md'), title: 'Findings', summary: 'What I found.' }),
    publish('image', { path: 'mock.png', title: 'Mock', summary: 'The new header.' }),
    publish('pdf', { path: 'spec.pdf', title: 'Spec', summary: 'As printed.', preview: 'shot.png' }),
    publish('page', { url: 'http://localhost:5173/deck', title: 'The deck', summary: 'Live.' }),
    publish('again', { path: './out/audit.html', title: 'Accessibility audit, fixed', summary: 'None left.' }),
  ], { pages: { capture: (t, { url, width, height }) => { captured.push(`${t} ${url} ${width}x${height}`); return { data: Buffer.from(png(width, height)).toString('base64'), mimeType: 'image/png', width, height, url } } } })

  expect(text(results.get('html'))).toBe('Published “Accessibility audit” (out/audit.html, HTML page) under Artifacts in the thread header.')
  expect(text(results.get('again'))).toBe('Updated “Accessibility audit, fixed” (out/audit.html) to version 2.')
  // One each, the HTML page at its second version (first published when it was), newest last.
  expect(list.map((a) => [a.type, a.path ?? a.url, a.version])).toEqual([
    ['markdown', 'notes.md', 1], ['image', 'mock.png', 1], ['pdf', 'spec.pdf', 1], ['page', 'http://localhost:5173/deck', 1], ['html', 'out/audit.html', 2],
  ])
  const html = list.at(-1)!
  expect(html).toMatchObject({ key: keyOf({ path: 'out/audit.html' }), title: 'Accessibility audit, fixed', summary: 'None left.' })
  expect(html.at).toBeLessThan(html.updated)
  expect(html.preview).toBeUndefined()

  // Markdown: its opening, front matter left out, cut at a word.
  const md = list[0]!
  expect(md.excerpt!.startsWith('# Findings\n\nAll good.')).toBe(true)
  expect(md.excerpt!.length).toBeLessThanOrEqual(EXCERPT + 2)
  // An image is its own preview, a PDF the agent's screenshot, a page a still the app took: copies among the thread's
  // files, fitted to a card (the still, 1280×720, to 640×360).
  const [, image, pdf, page] = list
  expect(image!.preview).toMatchObject({ width: 40, height: 30 })
  expect(pdf!.preview).toMatchObject({ width: 12, height: 8 })
  expect(page!.preview).toMatchObject({ width: 640, height: 360 })
  expect(captured).toEqual([`${thread.id} http://localhost:5173/deck 1280x720`])
  for (const a of [image!, pdf!, page!]) expect(a.preview!.path.startsWith(join(daemon.dataDir, 'attachments', thread.id, 'artifacts'))).toBe(true)
  expect((await readFile(image!.preview!.path)).equals(await readFile(join(dir, 'project/mock.png')))).toBe(true)
  await daemon.close()
})

it('gives two publishes of the same page at once a version each', async () => {
  dir = await mkdtemp(join(tmpdir(), 'superego-artifacts-'))
  await mkdir(join(dir, 'project'), { recursive: true })
  const page = { url: 'http://localhost:5173/', summary: 'Live.' }
  // Its still taking a while: the two would overlap there.
  const { daemon, results, list } = await run([callTools(
    { name: 'publish_artifact', id: 'one', args: { ...page, title: 'One' } },
    { name: 'publish_artifact', id: 'two', args: { ...page, title: 'Two' } },
  )], { pages: { capture: async (_t, { url, width, height }) => {
    await new Promise((r) => setTimeout(r, 50))
    return { data: Buffer.from(png(width, height)).toString('base64'), mimeType: 'image/png', width, height, url }
  } } })
  const versions = ['one', 'two'].map((id) => results.get(id)?.details?.version).sort()
  expect(versions).toEqual([1, 2])
  expect(list.map((a) => a.version)).toEqual([2])
  await daemon.close()
})

it('publishes a page without a preview when no app can take one, and says why', async () => {
  dir = await mkdtemp(join(tmpdir(), 'superego-artifacts-'))
  await mkdir(join(dir, 'project'), { recursive: true })
  const { daemon, results, list } = await run([publish('page', { url: 'https://example.com/report', title: 'Report', summary: 'Online.' })])
  expect(results.get('page')!.isError).toBeFalsy()
  expect(text(results.get('page'))).toContain('No preview: No Superego app is open')
  expect(list).toMatchObject([{ type: 'page', url: 'https://example.com/report' }])
  expect(list[0]!.preview).toBeUndefined()
  await daemon.close()
})

it('says clearly what it couldn’t publish, and publishes none of it', async () => {
  dir = await mkdtemp(join(tmpdir(), 'superego-artifacts-'))
  await mkdir(join(dir, 'project'), { recursive: true })
  await writeFile(join(dir, 'outside.html'), '<p>')
  await writeFile(join(dir, 'project/data.csv'), 'a,b')
  await writeFile(join(dir, 'project/page.html'), '<p>')
  const { daemon, results, list } = await run([
    publish('gone', { path: 'missing.html', title: 'T', summary: 'S' }),
    publish('outside', { path: '../outside.html', title: 'T', summary: 'S' }),
    publish('kind', { path: 'data.csv', title: 'T', summary: 'S' }),
    publish('both', { path: 'page.html', url: 'https://example.com', title: 'T', summary: 'S' }),
    publish('neither', { title: 'T', summary: 'S' }),
    publish('file-url', { url: 'file:///etc/hosts', title: 'T', summary: 'S' }),
    publish('blank', { path: 'page.html', title: ' ', summary: 'S' }),
    publish('preview', { path: 'page.html', title: 'T', summary: 'S', preview: 'data.csv' }),
  ])
  const error = (id: string) => { const r = results.get(id)!; expect(r.isError).toBe(true); return text(r) }
  expect(error('gone')).toContain('missing.html: no such file')
  expect(error('outside')).toContain("../outside.html isn't in the thread's folder")
  expect(error('kind')).toContain('data.csv is not HTML, Markdown (.md), an image or a PDF')
  expect(error('both')).toContain('give a path or a url, not both')
  expect(error('neither')).toContain('give the path of a file in the thread’s folder, or a url')
  expect(error('file-url')).toContain('give a file as its path, not a file:// address')
  expect(error('blank')).toContain('give it a title')
  expect(error('preview')).toContain('preview data.csv is not an image')
  expect(list).toEqual([])
  await daemon.close()
})

it('cuts a Markdown opening at a paragraph, else a word', () => {
  expect(excerptOf('')).toBeUndefined()
  expect(excerptOf('# Short')).toBe('# Short')
  const long = `${'a'.repeat(300)}\n\n${'b '.repeat(400)}`
  expect(excerptOf(long)).toBe(`${'a'.repeat(300)} …`)
  expect(excerptOf('word '.repeat(300))!.endsWith('word …')).toBe(true)
})
