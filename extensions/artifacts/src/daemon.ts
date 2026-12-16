// artifacts, daemon half: `publish_artifact`, for the agent to put something it made before the user (a report, an
// audit, a mock, a page) under Artifacts in the thread header (the UI half draws it). An artifact is a file in the
// thread's folder (HTML, Markdown, an image, a PDF), or a web address. Each is checked, then kept with the thread
// (`superego.state`, published as `artifacts.list` by thread), keyed by its path or address: publishing it again is a
// new version of the same artifact, not another.
import { createHash } from 'node:crypto'
import { open, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { defineExtension, defineTool, section } from '@earendil-works/pi-durable'
import { obj, opt, str } from '@earendil-works/pi-schema'
import { defineDaemonExtension, sniff } from '@superegotools/daemon'
import { about, ARTIFACTS, TOOL, TYPE_LABEL, type Artifact, type ArtifactType } from './shared.ts'

/** How big a file may be published (as Browser serves an HTML page whole). */
export const MAX_BYTES = 16 * 1024 * 1024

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

type Checked = { error: string } | { type: ArtifactType; path?: string; url?: string }

/** The first bytes of a file. */
async function head(file: string, bytes: number): Promise<Uint8Array> {
  const handle = await open(file)
  const buffer = new Uint8Array(bytes)
  const { bytesRead } = await handle.read(buffer, 0, bytes, 0).finally(() => handle.close())
  return buffer.subarray(0, bytesRead)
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

/** What's asked to be published, checked: its type, and where it is. */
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
  if (HTML.test(file)) return { type: 'html', path: inside }
  if (MARKDOWN.test(file)) return { type: 'markdown', path: inside }
  const bytes = await head(file, 64 * 1024)
  if (new TextDecoder().decode(bytes.subarray(0, 5)) === '%PDF-') return { type: 'pdf', path: inside }
  if (sniff(bytes)) return { type: 'image', path: inside }
  return { error: `${path} is not HTML, Markdown (.md), an image or a PDF` }
}

/** An artifact's key: the same for the same path or address, whichever version. */
export const keyOf = (target: { path?: string; url?: string }) =>
  createHash('sha256').update(target.path !== undefined ? `path:${target.path}` : `url:${target.url}`).digest('hex').slice(0, 16)

export default defineDaemonExtension({
  ...about,
  setup(superego) {
    const kept = superego.state<Artifact[]>({ publish: { key: ARTIFACTS, empty: [] } })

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
          + 'same path or url again updates it to a new version.',
        parameters: obj({
          path: opt(str({ description: 'A file in the working folder: relative to it, or absolute.' })),
          url: opt(str({ description: 'An http(s) address, instead of a path: a dev server or a page on the web.' })),
          title: str({ minLength: 1, description: 'What it is, in a line.' }),
          summary: str({ minLength: 1, description: 'What it says or shows, and what the user should look at, in a few sentences of Markdown.' }),
        }),
        replay: 'safe',
        async execute({ path, url, title, summary }, api) {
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
            const now = Date.now()
            const artifact: Artifact = {
              key, type: checked.type, ...(checked.path !== undefined ? { path: checked.path } : {}), ...(checked.url !== undefined ? { url: checked.url } : {}),
              title: title.trim(), summary: summary.trim(), version, at: before?.at ?? now, updated: now,
            }
            await kept.update(thread, (list = []) => [...list.filter((a) => a.key !== key), artifact])
            const where = checked.path ?? checked.url
            const said = before
              ? `Updated “${artifact.title}” (${where}) to version ${version}.`
              : `Published “${artifact.title}” (${where}, ${TYPE_LABEL[checked.type]}) under Artifacts in the thread header.`
            return { output: [{ type: 'text', text: said }], details: artifact }
          })
        },
      })],
      sections: [section('artifacts', () => PROMPT)],
    }))
  },
})
