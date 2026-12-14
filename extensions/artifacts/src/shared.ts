// What both halves agree on: what artifacts is, the tool's name, the live value of a thread's artifacts, and what one is.
import type { ExtensionAbout } from '@superegotools/protocol'

export const about = {
  name: 'artifacts', version: '1.0.0', api: '^5.82', title: 'Artifacts', group: 'agent', experimental: 'off',
  description: 'Publish a report, audit, mock or page as an Artifact card. Open it from the project’s Cards section to view it beside the thread.',
} satisfies ExtensionAbout

export const TOOL = 'publish_artifact'

/** A thread's artifacts (`Artifact[]`, oldest first), by thread: the daemon's state, published as a live value. */
export const ARTIFACTS = 'artifacts.list'

/** What an artifact is: an HTML page, a Markdown document, an image or a PDF in the thread's folder; or a web page. */
export type ArtifactType = 'html' | 'markdown' | 'image' | 'pdf' | 'page'

export const TYPE_LABEL: Record<ArtifactType, string> = { html: 'HTML page', markdown: 'Markdown', image: 'Image', pdf: 'PDF', page: 'Web page' }

/** A still shown on its card: a copy among the thread's files (read with `image.read`), and its size when known. */
export type Preview = { path: string; width?: number; height?: number }

/** One artifact a thread published, at its latest version. */
export type Artifact = {
  /** Stable across versions: from its path or address. */
  key: string
  type: ArtifactType
  /** A file's, in the thread's folder (relative to it), as Browser and the editor open it. */
  path?: string
  url?: string
  title: string
  /** Markdown. */
  summary: string
  /** 1, then one more each time it's published again. */
  version: number
  /** When it was first published, and last (ms). */
  at: number
  updated: number
  preview?: Preview
  /** A Markdown document's opening, shown on its card. */
  excerpt?: string
}
