// artifacts, UI half: a card for each artifact a thread published (`artifacts.list`, the daemon half's), kind Artifact,
// for its project's deck. Its face: the summary, a preview where there is one (an image, a still of it, or a Markdown
// document's opening), and where it is. Open shows it beside its thread (the thread shown, the pane given the
// keyboard): an HTML page or a web address in Browser, Markdown, an image or a PDF in the pane that shows such a file
// (the editor). Done ends it; a reply goes to the thread as a message. A new version is a new card version: back on
// the deck if it was put off or done.
import { defineUiExtension, fileKind, urlKind, useDispatch, useRegistry, useSelection, useValue, type Block, type Card, type MachineEntry, type ThreadInfo } from '@superegotools/app/ui'
import { BROWSER } from '@superegotools/browser/shared'
import { about, ARTIFACTS, TYPE_LABEL, type Artifact } from './shared.ts'

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.cards(useArtifacts)
  },
})

/** What an artifact's card shows. */
export function faceOf(artifact: Artifact): Block[] {
  const { preview, excerpt } = artifact
  return [
    { type: 'markdown', text: artifact.summary },
    ...(preview ? [{ type: 'image', src: preview.path, alt: `${artifact.title}: a preview` } satisfies Block] : []),
    ...(!preview && excerpt ? [{ type: 'callout', text: excerpt } satisfies Block] : []),
    { type: 'kv', items: [{ label: TYPE_LABEL[artifact.type], value: artifact.path ?? artifact.url ?? '' }] },
  ]
}

/** The pane an artifact opens in, and with what: a page in Browser; any other file where the thread opens such a file. */
export function paneFor(artifact: Artifact, kinds: { file(path: string): string | undefined; url(): string | undefined }): { kind: string; title?: string; params: { path: string } | { url: string } } | undefined {
  if (artifact.url !== undefined) {
    const host = URL.parse(artifact.url)?.host
    return { kind: kinds.url() ?? BROWSER, ...(host ? { title: host } : {}), params: { url: artifact.url } }
  }
  if (artifact.path === undefined) return undefined
  if (artifact.type === 'html') return { kind: BROWSER, params: { path: artifact.path } }
  const kind = kinds.file(artifact.path)
  return kind ? { kind, params: { path: artifact.path } } : undefined
}

function useArtifacts({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }): Card[] {
  const artifacts = useValue<Artifact[]>(machine, ARTIFACTS, { scope: thread.id }) ?? []
  const dispatch = useDispatch()
  const registry = useRegistry()
  const { select } = useSelection()
  const options = { machine: machine.id, source: 'artifact' }

  const open = async (artifact: Artifact) => {
    const where = { machine: machine.id, thread }
    const pane = paneFor(artifact, { file: (path) => fileKind(registry, where, path), url: () => urlKind(registry, where) })
    if (!pane) throw new Error(`Nothing here shows ${artifact.path ?? 'it'}`)
    // Beside its thread: that thread shown (from a project's page, say), the pane opened there and given the keyboard.
    select({ machine: machine.id, thread: thread.id })
    const opened = await dispatch('pane.open', { thread: thread.id, ...pane }, options) as { id?: string } | null
    if (opened?.id) await dispatch('pane.focus', { thread: thread.id, pane: opened.id }, options)
  }

  return artifacts.map((artifact): Card => ({
    key: artifact.key,
    version: String(artifact.version),
    at: artifact.updated,
    kind: 'Artifact',
    tone: 'artifact',
    title: artifact.title,
    face: faceOf(artifact),
    reply: {
      placeholder: 'Reply to the thread…',
      send: async (text) => {
        await dispatch('thread.send', { thread: thread.id, text: `About “${artifact.title}” (${artifact.path ?? artifact.url}): ${text}` }, options)
      },
    },
    actions: [
      { id: 'open', label: 'Open', primary: true, run: () => open(artifact) },
      { id: 'done', label: 'Done', ends: true, run: async () => {} },
    ],
  }))
}
