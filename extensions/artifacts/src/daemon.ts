// artifacts, daemon half: `publish_artifact`, for the agent to put something it made before the user (a report, an
// audit, a mock, a page) as an Artifact card on the project's deck (the UI half draws it). An artifact is a file in the
// thread's folder (HTML, Markdown, an image, a PDF), or a web address. Each is checked, then kept with the thread
// (`superego.state`, published as `artifacts.list` by thread), keyed by its path or address: publishing it again is a
// new version of the same card (back on the deck if it was done), not another.
//
// Its card's preview: an image is its own (a copy among the thread's files, so History shows it as it was); a web page
// is a still the user's app takes (`pages.capture`, under the agent's rules for pages: a local one, or a site allowed
// in the thread); a Markdown document, its opening. An HTML file gets no still of its own: the app captures only web
// addresses, and serving the thread's folder over one for it isn't worth it. The agent may pass a screenshot it took
// (`preview`) for any of them instead.
import { createHash } from 'node:crypto'
import { mkdir, open, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { defineExtension, defineTool, section } from '@earendil-works/pi-durable'
import { obj, opt, str } from '@earendil-works/pi-schema'
import { defineDaemonExtension, sniff } from '@superegotools/daemon'
import { about, ARTIFACTS, TOOL, TYPE_LABEL, type Artifact, type ArtifactType, type Preview } from './shared.ts'

/** How big a file may be published (as Browser serves an HTML page whole), and a preview image. */
export const MAX_BYTES = 16 * 1024 * 1024
export const MAX_PREVIEW_BYTES = 10 * 1024 * 1024
/** How much of a Markdown document its card shows. */
export const EXCERPT = 600
/** How big a preview is kept: as a card shows it, a column's width at most. */
const PREVIEW_FIT = { maxWidth: 640, maxHeight: 400 }
/** How long a web page's still may take before it's published without one. */
const CAPTURE_MS = 10_000

const PROMPT = `When you've made something for the user to look at as a whole (a report, an audit, a design mock, a page or document of findings), publish it with ${TOOL}: the user can reopen it from Artifacts in the thread header. Not for every file you write or change: only finished pieces meant to be read. Publish the same path again after changing it, rather than a new file: the list shows the latest version.

Follow the user's format, design and brand. Keep simple documents in Markdown. What does the reader need to do? Mix forms or choose another as needed:
- Decide: lead with a recommendation, the strongest evidence and what could change it. "Test uploads first because an early send could omit files. Prioritize schedules if repeats are active."
- Compare: annotate the difference that matters on the visual. Label values with units and cite the source. On a split bar, mark "48% of changed lines won't ship" beside the dev-only share.
- Execute: give verifiable checks. "Press Return during upload. Nothing should send." Count checks left as the reader ticks them off. Never invent results.

When visuals or interaction help, make self-contained HTML. Inline styles, scripts and assets. Pages inherit no app styles. Adapt this starting point:
<style>
:root{color-scheme:light dark;--paper:light-dark(#fff,#1d1d1f);--ink:light-dark(#262628,#e3e4e5);--muted:light-dark(#58595a,#b1b1b2);--blue:light-dark(#1453ad,#83b5ff)}
body{background:var(--paper);color:var(--ink);font:16px/1.5 system-ui;max-width:66ch;margin:auto;padding:clamp(22px,4vw,32px);overflow-wrap:anywhere}
h1{font:620 25px/1.16 system-ui;letter-spacing:-.032em;margin:0 0 20px}
h2{font-size:16px;margin:22px 0 4px}p{margin:0 0 14px}
a,summary{color:var(--blue)}small,figcaption{color:var(--muted)}.num{font-variant-numeric:tabular-nums}
</style>
Use space and sentence-case headings instead of nested cards or all-caps labels. Pick one helpful detail, like a hand-drawn underline on the outlier. Stack columns, scale figures and give visuals a text equivalent. Use labeled native controls with visible keyboard focus.

Before publishing, cite sources beside claims, verify the evidence, flag estimates and read the copy for clarity. Cut repeated labels. When possible, preview in a narrow pane in light and dark modes and try every interaction.`

const HTML = /\.html?$/i
const MARKDOWN = /\.(md|markdown|mdx)$/i

type Checked = { error: string } | { type: ArtifactType; path?: string; url?: string; file?: string; image?: { mimeType: string }; excerpt?: string }

/** The first bytes of a file. */
async function head(file: string, bytes: number): Promise<Uint8Array> {
  const handle = await open(file)
  const buffer = new Uint8Array(bytes)
  const { bytesRead } = await handle.read(buffer, 0, bytes, 0).finally(() => handle.close())
  return buffer.subarray(0, bytesRead)
}

/** A Markdown document's opening: up to `EXCERPT` characters, cut at a paragraph where it can be. */
export function excerptOf(text: string): string | undefined {
  const body = text.replace(/^\uFEFF/, '').replace(/^---\n[\s\S]*?\n---\n/, '').trim()
  if (!body) return undefined
  if (body.length <= EXCERPT) return body
  const cut = body.slice(0, EXCERPT)
  const paragraph = cut.lastIndexOf('\n\n')
  return `${(paragraph > EXCERPT / 3 ? cut.slice(0, paragraph) : cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : EXCERPT)).trimEnd()} …`
}

/** A file in `cwd` (the thread's folder), as `path` names it, or what's wrong with it. */
async function checkFile(path: string, cwd: string, limit: number): Promise<{ error: string } | { file: string; relative: string; size: number }> {
  const asked = resolve(cwd, path.replace(/^~(?=\/|$)/, homedir()))
  const info = await stat(asked).catch(() => undefined)
  if (!info) return { error: `${path}: no such file` }
  if (!info.isFile()) return { error: `${path} is not a file` }
  if (info.size > limit) return { error: `${path} is ${(info.size / 1024 / 1024).toFixed(1)} MB; up to ${limit / 1024 / 1024} MB` }
  // Where it really is, in the folder as it really is: what Browser serves from it (no symlink out of it).
  const [root, file] = await Promise.all([realpath(cwd).catch(() => cwd), realpath(asked)])
  const inside = relative(root, file)
  if (!inside || inside.startsWith(`..${sep}`) || inside === '..' || isAbsolute(inside)) return { error: `${path} isn't in the thread's folder (${cwd}): write or copy it there` }
  return { file, relative: inside.split(sep).join('/'), size: info.size }
}

/** What's asked to be published, checked: its type, where it is, and what its card can show of it. */
export async function check({ path, url }: { path?: string | undefined; url?: string | undefined }, cwd: string): Promise<Checked> {
  if (path !== undefined && url !== undefined) return { error: 'give a path or a url, not both' }
  if (url !== undefined) {
    const parsed = URL.canParse(url) ? new URL(url) : undefined
    if (parsed?.protocol === 'file:') return { error: `${url}: give a file as its path, not a file:// address` }
    if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) return { error: `${url} is not a web address (http or https)` }
    return { type: 'page', url: parsed.href }
  }
  if (!path?.trim()) return { error: 'give the path of a file in the thread’s folder, or a url' }
  const found = await checkFile(path.trim(), cwd, MAX_BYTES)
  if ('error' in found) return found
  const { file, relative: inside } = found
  if (HTML.test(file)) return { type: 'html', path: inside, file }
  if (MARKDOWN.test(file)) {
    const text = new TextDecoder().decode(await head(file, EXCERPT * 8))
    const excerpt = excerptOf(text)
    return { type: 'markdown', path: inside, file, ...(excerpt ? { excerpt } : {}) }
  }
  const bytes = await head(file, 64 * 1024)
  if (new TextDecoder().decode(bytes.subarray(0, 5)) === '%PDF-') return { type: 'pdf', path: inside, file }
  const image = sniff(bytes)
  if (image) {
    if (found.size > MAX_PREVIEW_BYTES) return { error: `${path} is ${(found.size / 1024 / 1024).toFixed(1)} MB; images up to ${MAX_PREVIEW_BYTES / 1024 / 1024} MB` }
    return { type: 'image', path: inside, file, image: { mimeType: image.mimeType } }
  }
  return { error: `${path} is not HTML, Markdown (.md), an image or a PDF` }
}

/** An artifact's key: the same for the same path or address, whichever version. */
export const keyOf = (target: { path?: string; url?: string }) =>
  createHash('sha256').update(target.path !== undefined ? `path:${target.path}` : `url:${target.url}`).digest('hex').slice(0, 16)

export default defineDaemonExtension({
  ...about,
  setup(superego) {
    const kept = superego.state<Artifact[]>({ publish: { key: ARTIFACTS, empty: [] } })

    /**
     * A preview kept among the thread's files, one per version (so a card in History shows what it showed then), fitted
     * to a card's size. One that can't be fitted (an SVG) is kept as it is.
     */
    const keepPreview = async (thread: string, stem: string, bytes: Buffer, mimeType: string): Promise<Preview> => {
      const dir = join(superego.threads.attachments(thread), 'artifacts')
      await mkdir(dir, { recursive: true })
      const fitted = await superego.images.fit({ data: bytes.toString('base64'), mimeType }, PREVIEW_FIT)
      const kept = fitted ? Buffer.from(fitted.data, 'base64') : bytes
      const kind = sniff(kept)
      if (!kind) throw new Error('the preview is not an image')
      const path = join(dir, `${stem}.${kind.ext}`)
      await writeFile(path, kept)
      return { path, ...(kind.width && kind.height ? { width: kind.width, height: kind.height } : {}) }
    }

    // Publishes of one artifact (a thread's path or address) one after another: two at once would read the same
    // version before it and both take the next.
    const publishing = new Map<string, Promise<unknown>>()
    const oneAtATime = <T,>(at: string, work: () => Promise<T>): Promise<T> => {
      const run = (publishing.get(at) ?? Promise.resolve()).then(work, work)
      // The chain only waits on it: its failure goes to this publish's caller through `run`.
      const settled = run.catch(() => {})
      publishing.set(at, settled)
      void settled.then(() => { if (publishing.get(at) === settled) publishing.delete(at) })
      return run
    }

    superego.agent(defineExtension({
      name: 'artifacts',
      tools: [defineTool({
        name: TOOL,
        description: 'Publish something you made for the user to look at (a report, an audit, a mock, a page) to the thread. '
          + 'The user opens it from Artifacts in the thread header. Give a file in the working folder '
          + `(path: an HTML page, Markdown, an image or a PDF, up to ${MAX_BYTES / 1024 / 1024} MB) or a web address (url). Publishing the `
          + 'same path or url again updates it to a new version. preview: a screenshot of it you already have, shown on the card '
          + '(a web page gets one taken for you; an image is its own).',
        parameters: obj({
          path: opt(str({ description: 'A file in the working folder: relative to it, or absolute.' })),
          url: opt(str({ description: 'An http(s) address, instead of a path: a dev server or a page on the web.' })),
          title: str({ minLength: 1, description: 'What it is, in a line.' }),
          summary: str({ minLength: 1, description: 'What it says or shows, and what the user should look at, in a few sentences of Markdown.' }),
          preview: opt(str({ description: 'An image file (a screenshot of it) to show on its card.' })),
        }),
        replay: 'safe',
        async execute({ path, url, title, summary, preview }, api) {
          const thread = superego.threads.of(api.conversationId) ?? String(api.conversationId)
          const cwd = api.env?.cwd ?? (await superego.threads.get(thread).catch(() => undefined))?.cwd ?? homedir()
          if (!title.trim()) throw new Error('Couldn’t publish it: give it a title')
          if (!summary.trim()) throw new Error('Couldn’t publish it: give it a summary')
          const checked = await check({ path, url }, cwd)
          if ('error' in checked) throw new Error(`Couldn’t publish it: ${checked.error}`)
          const key = keyOf(checked)
          return oneAtATime(`${thread}\n${key}`, async () => {
            const before = (await kept.get(thread))?.find((a) => a.key === key)
            const version = (before?.version ?? 0) + 1
            const stem = `${key}-v${version}`
            const notes: string[] = []

            // Its still: the agent's, else an image's own, else a web page's taken by the app.
            let shown: Preview | undefined
            if (preview?.trim()) {
              const found = await checkFile(preview.trim(), cwd, MAX_PREVIEW_BYTES)
              if ('error' in found) throw new Error(`Couldn’t publish it: preview ${found.error}`)
              const image = sniff(await head(found.file, 64 * 1024))
              if (!image) throw new Error(`Couldn’t publish it: preview ${preview} is not an image (PNG, JPEG, GIF, WebP or SVG)`)
              shown = await keepPreview(thread, stem, await readFile(found.file), image.mimeType)
            } else if (checked.image && checked.file) {
              shown = await keepPreview(thread, stem, await readFile(checked.file), checked.image.mimeType)
            } else if (checked.url) {
              try {
                const still = await superego.pages.capture(thread, { url: checked.url, width: 1280, height: 720, timeout: CAPTURE_MS })
                shown = await keepPreview(thread, stem, Buffer.from(still.data, 'base64'), still.mimeType)
              } catch (error) {
                notes.push(`No preview: ${(error as Error).message}`)
              }
            }

            const now = Date.now()
            const artifact: Artifact = {
              key, type: checked.type, ...(checked.path !== undefined ? { path: checked.path } : {}), ...(checked.url !== undefined ? { url: checked.url } : {}),
              title: title.trim(), summary: summary.trim(), version, at: before?.at ?? now, updated: now,
              ...(shown ? { preview: shown } : {}), ...(checked.excerpt ? { excerpt: checked.excerpt } : {}),
            }
            await kept.update(thread, (list = []) => [...list.filter((a) => a.key !== key), artifact])
            const where = checked.path ?? checked.url
            const said = before
              ? `Updated “${artifact.title}” (${where}) to version ${version}.`
              : `Published “${artifact.title}” (${where}, ${TYPE_LABEL[checked.type]}) under Artifacts in the thread header.`
            return { output: [{ type: 'text', text: [said, ...notes].join('\n') }], details: artifact }
          })
        },
      })],
      sections: [section('artifacts', () => PROMPT)],
    }))
  },
})
