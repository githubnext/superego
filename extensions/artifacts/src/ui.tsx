// A thread’s published artifacts, independent of card status. The header and project cards share the live
// list and open each artifact beside its thread, in Browser for a page or the registered pane for a file.
import { defineUiExtension, Dialog, HeaderChip, ThreadMenuItem, fileKind, urlKind, useDispatch, useRegistry, useSelection, useValue, type Block, type Card, type SlotProps } from '@superegotools/app/ui'
import { BROWSER } from '@superegotools/browser/shared'
import { about, ARTIFACTS, TYPE_LABEL, type Artifact } from './shared.ts'

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.cards(useCards)
    // A phone closes the thread sheet before opening the pane. Keep failures visible after it closes.
    const problem = superego.store<string | null>('problem', null)
    superego.slot('overlay', function OpenProblem() {
      const message = problem.use()
      return message && <Dialog title="Couldn’t open artifact" size="small" onClose={() => problem.set(null)}><p role="alert">{message}</p></Dialog>
    })
    superego.slot('header.chips', (props) => <Artifacts {...props} failed={problem.set} />)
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

type Where = SlotProps['header.chips']

function Artifacts({ failed, ...where }: Where & { failed(message: string): void }) {
  const { artifacts, open } = useArtifacts(where)
  if (!artifacts.length) return null
  // The daemon appends each publish, including a new version of an existing path.
  const menu = artifacts.toReversed().map((artifact) => (
    <ThreadMenuItem key={artifact.key} onClick={() => void open(artifact).catch((error) => {
      console.error('Opening artifact', artifact.title, error)
      failed(`${artifact.title}: ${error instanceof Error ? error.message : String(error)}`)
    })}>
      <span title={artifact.path ?? artifact.url} style={{ display: 'block', maxWidth: 'min(36ch, 70vw)', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{artifact.title}</span>
      <span style={{ fontSize: 'var(--superego-text-xs)', opacity: 0.75 }}>{TYPE_LABEL[artifact.type]} · v{artifact.version}</span>
    </ThreadMenuItem>
  ))
  return <HeaderChip menu={menu}>Artifacts {artifacts.length}</HeaderChip>
}

function useArtifacts({ machine, thread }: Where) {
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

  return { artifacts, open, dispatch, options }
}

function useCards(where: Where): Card[] {
  const { artifacts, open, dispatch, options } = useArtifacts(where)
  const { thread } = where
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
