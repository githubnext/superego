// Where a command lands in a page, followed through its frames, for pages.ts's rules: the frame a point is in (into
// frames run apart, each drawn at its `<iframe>`'s content box), where the focus is (through frames and shadow roots),
// and whether a screenshot's area shows a frame not to drive. All through DevTools commands to the page and its frames
// run apart (`FramedPage`), sent without the session's rules.
import { attributesOf, RpcError, secretField } from '@superegotools/protocol'
import { overlaps, type Box } from './pages-rules.ts'

/** The world the app reads the page from itself (where the focus is): never a session's. */
export const APP_WORLD = 'superego-pages'
/** How deep frames run apart are followed into one another (a point, the focus, a screenshot). */
const NESTED_MAX = 8
/** How far a frame's view may differ from its `<iframe>`'s content box (its scroll bars) before it's taken as drawn scaled. */
const SCROLLBARS = 24

/**
 * A frame of the page's (DevTools' `Page.getFrameTree`, the page's and each frame run apart's) as the rules see it: where
 * it is, whether it's one to act in, and the frame run apart whose process it's in (`target`; none: the page's).
 */
export type FrameInfo = { id: string; url: string; ok: boolean; local: boolean; target?: string }
/** A DOM node as DevTools describes it (the parts read here). */
export type DomNode = {
  backendNodeId: number; nodeName: string; attributes?: string[]; frameId?: string; documentURL?: string
  children?: DomNode[]; shadowRoots?: (DomNode & { shadowRootType?: string })[]; contentDocument?: DomNode
}

/** A page as the checks here reach it. */
export type FramedPage = {
  /** A command to the page (or to its frame run apart `frame`), the app's own: no rules. */
  command(method: string, params: Record<string, unknown> | undefined, frame?: string): Promise<unknown>
  /** Its frames, by id. */
  frames(): Promise<Map<string, FrameInfo>>
  /** Why a frame not to drive is refused (`what` it is: "That point is in"), by its address if it's known. */
  refused(url: string | undefined, what: string): RpcError
  /** How many frames in it aren't to be driven. */
  foreign(): number
  /** The frame whose `<iframe>` frame run apart `target` is in. */
  parentOf(target: string): string | undefined
}

/** How far the view of the page (`frame` none) or of a frame run apart is scrolled, and how big it is. */
async function viewOf(page: FramedPage, frame: string | undefined) {
  const metrics = await page.command('Page.getLayoutMetrics', {}, frame) as Record<'cssVisualViewport' | 'cssLayoutViewport', { pageX: number; pageY: number; clientWidth: number; clientHeight: number }>
  // A frame's own is its layout viewport (its visual one is the page's).
  return frame === undefined ? metrics.cssVisualViewport : metrics.cssLayoutViewport
}

/**
 * Where frame run apart `frame` is drawn in the view of `parent` (the page, or the frame run apart it's in), its
 * `<iframe>` being `owner` there: its content box's corner. None if it's drawn scaled or turned (a CSS transform):
 * not one a point can be followed into.
 */
async function frameOrigin(page: FramedPage, parent: string | undefined, owner: number, frame: string): Promise<{ x: number; y: number } | undefined> {
  const { model } = await page.command('DOM.getBoxModel', { backendNodeId: owner }, parent) as { model: { content: number[] } }
  const [x1, y1, x2, y2, x3, y3, x4, y4] = model.content as [number, number, number, number, number, number, number, number]
  const view = await viewOf(page, frame)
  const square = Math.abs(y1 - y2) < 0.5 && Math.abs(x2 - x3) < 0.5 && Math.abs(y3 - y4) < 0.5 && Math.abs(x4 - x1) < 0.5
  const sized = Math.abs(x2 - x1 - view.clientWidth) <= SCROLLBARS && Math.abs(y4 - y1 - view.clientHeight) <= SCROLLBARS
  return square && sized ? { x: x1, y: y1 } : undefined
}

/**
 * A mouse event at (x, y) in the view lands in a frame to drive: the element there, and the frame inside it if it's a
 * frame's, followed into frames run apart (another site's, in a process of their own) and what's there in them.
 * DevTools looks at a point in a document, so its view's scroll is added.
 */
export async function checkPoint(page: FramedPage, x: number, y: number): Promise<{ x: number; y: number }[]> {
  const frames = await page.frames()
  let frame: string | undefined
  let at = { x, y }
  const points = [at]
  for (let depth = 0; depth < NESTED_MAX; depth++) {
    const view = await viewOf(page, frame)
    const point = { x: Math.round(at.x + view.pageX), y: Math.round(at.y + view.pageY) }
    const { backendNodeId, frameId } = await page.command('DOM.getNodeForLocation', { ...point, includeUserAgentShadowDOM: true }, frame).catch((error: unknown) => {
      // Nothing there (off the page): nowhere to land, nothing to refuse.
      if (error instanceof RpcError && error.kind === 'command_failed' && /No node found/.test(error.message)) return { backendNodeId: undefined, frameId: undefined }
      throw error
    }) as { backendNodeId?: number; frameId?: string }
    if (backendNodeId === undefined) return points
    const where = frameId ? frames.get(frameId) : undefined
    if (!where?.ok) throw page.refused(where?.url, 'That point is in')
    const { node } = await page.command('DOM.describeNode', { backendNodeId }, frame) as { node: DomNode }
    if (!node.frameId) return points
    // A frame itself: of a site not to drive, or run apart from the page (one unknown is another site's).
    const inner = frames.get(node.frameId)
    if (!inner?.ok) throw page.refused(inner?.url, 'That point is in')
    // One run apart: the point followed into it, to what's there.
    if (inner.target !== node.frameId || inner.target === frame) return points
    const origin = await frameOrigin(page, frame, backendNodeId, node.frameId)
    if (!origin) throw new RpcError('not_allowed', 'That point is in a frame drawn scaled or turned, which the agent can\'t aim into.', { hint: 'Ask the user to use it.' })
    at = { x: at.x - origin.x, y: at.y - origin.y }
    points.push(at)
    frame = node.frameId
  }
  throw new RpcError('not_allowed', 'That point is in frames within frames too deep to check.')
}

/**
 * Where the page's focus is, followed into frames (those run apart too) and shadow roots (closed ones too, and a
 * `delegatesFocus` host's): refused if it's in a frame of another site's, or in a secret field. Read from a world of
 * the app's own.
 */
export async function checkFocus(page: FramedPage) {
  const frames = await page.frames()
  const main = [...frames.values()][0]
  if (!main) return
  const group = { objectGroup: APP_WORLD }
  const read = new Set<string | undefined>()
  let frame: string | undefined
  const worldOf = async (frameId: string) => {
    read.add(frame)
    return (await page.command('Page.createIsolatedWorld', { frameId, worldName: APP_WORLD }, frame) as { executionContextId: number }).executionContextId
  }
  const focused = async (context: number) => (await page.command('Runtime.evaluate', { expression: 'document.activeElement', contextId: context, ...group }, frame) as { result?: { objectId?: string } }).result
  try {
    let context = await worldOf(main.id)
    let result = await focused(context)
    for (let depth = 0; depth < 32 && result?.objectId; depth++) {
      const { node } = await page.command('DOM.describeNode', { objectId: result.objectId, depth: 1, pierce: true }, frame) as { node: DomNode }
      if (secretField(attributesOf(node.attributes))) {
        throw new RpcError('not_allowed', 'The focus is in a password, one-time code or card field, which the agent doesn\'t type into.', { hint: 'Ask the user to fill it in: they can take over the page (ask_user). Or click another field first.' })
      }
      if (node.frameId) {
        const inner = frames.get(node.frameId)
        if (!inner?.ok) throw page.refused(inner?.url, 'The focus is in')
        // In the process the frame is in: the page's, or its own (run apart).
        frame = inner.target
        context = await worldOf(inner.id)
        result = await focused(context)
        continue
      }
      const shadow = node.shadowRoots?.find((root) => root.shadowRootType !== 'user-agent')
      if (!shadow) return
      const { object } = await page.command('DOM.resolveNode', { backendNodeId: shadow.backendNodeId, executionContextId: context, ...group }, frame) as { object: { objectId: string } }
      ;({ result } = await page.command('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function () { return this.activeElement }', ...group }, frame) as { result?: { objectId?: string } })
    }
  } finally {
    for (const where of read) {
      await page.command('Runtime.releaseObjectGroup', group, where).catch((error: unknown) => {
        // A frame run apart gone meanwhile took its objects with it.
        if (!(error instanceof RpcError && error.kind === 'command_failed' && where !== undefined)) console.error('Letting go of the focus read:', error)
      })
    }
  }
}

/**
 * A screenshot of `params`'s area shows no frame of another site's: else it's refused. Looked for in the page, and in
 * the frames run apart drawn there (where each is drawn in the page).
 */
export async function checkShot(page: FramedPage, params: Record<string, unknown> | undefined) {
  if (!page.foreign()) return
  const frames = await page.frames()
  const clip = params?.clip as Box | undefined
  const view = await viewOf(page, undefined)
  const area: Box = clip ? { x: clip.x - view.pageX, y: clip.y - view.pageY, width: clip.width, height: clip.height }
    : params?.captureBeyondViewport ? { x: -Infinity, y: -Infinity, width: Infinity, height: Infinity }
    : { x: 0, y: 0, width: view.clientWidth, height: view.clientHeight }
  /** Whether a frame run apart holds a frame not to drive, however deep. */
  const holdsForeign = (frame: string) => [...frames.values()].some((info) => {
    if (info.ok) return false
    for (let at = info.target; at; at = frames.get(page.parentOf(at) ?? '')?.target) if (at === frame) return true
    return false
  })
  const boxesOf = async (backendNodeId: number, frame: string | undefined, offset: { x: number; y: number }): Promise<Box[]> => {
    const quads = await page.command('DOM.getContentQuads', { backendNodeId }, frame).then((r) => (r as { quads: number[][] }).quads, (error: unknown) => {
      if (error instanceof RpcError && error.kind === 'timeout') throw error
      // Not drawn (hidden, of no size): nothing of it shows.
      return [] as number[][]
    })
    return quads.map((quad) => {
      const xs = [quad[0]!, quad[2]!, quad[4]!, quad[6]!], ys = [quad[1]!, quad[3]!, quad[5]!, quad[7]!]
      return { x: Math.min(...xs) + offset.x, y: Math.min(...ys) + offset.y, width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) }
    }).filter((box) => box.width > 0 && box.height > 0)
  }
  // Where each frame not to drive is drawn, in the page's view. (Reading the whole document anew drops the node ids
  // DevTools handed out before; a session goes by backend ids.)
  const look = async (frame: string | undefined, offset: { x: number; y: number }, depth: number): Promise<void> => {
    const { root } = await page.command('DOM.getDocument', { depth: -1, pierce: true }, frame) as { root: DomNode }
    const owners: { id: number; url: string }[] = []
    const apart: { id: number; frame: string }[] = []
    const walk = (node: DomNode) => {
      if (node.frameId && node.nodeName !== '#document') {
        const info = frames.get(node.frameId)
        if (!info?.ok) return void owners.push({ id: node.backendNodeId, url: info?.url ?? node.contentDocument?.documentURL ?? '' })
        if (info.target === node.frameId && info.target !== frame) apart.push({ id: node.backendNodeId, frame: node.frameId })
        else if (node.contentDocument) walk(node.contentDocument)
      }
      for (const child of [...node.children ?? [], ...node.shadowRoots ?? []]) walk(child)
    }
    walk(root)
    for (const owner of owners) {
      if ((await boxesOf(owner.id, frame, offset)).some((box) => overlaps(box, area))) throw page.refused(owner.url || undefined, 'The screenshot would show')
    }
    for (const inner of apart) {
      if (!holdsForeign(inner.frame) || !(await boxesOf(inner.id, frame, offset)).some((box) => overlaps(box, area))) continue
      const origin = depth < NESTED_MAX ? await frameOrigin(page, frame, inner.id, inner.frame) : undefined
      // Drawn scaled or turned (or too deep to follow): what's in it may show anywhere in it.
      if (!origin) throw page.refused(undefined, 'The screenshot would show')
      await look(inner.frame, { x: offset.x + origin.x, y: offset.y + origin.y }, depth + 1)
    }
  }
  await look(undefined, { x: 0, y: 0 }, 0)
}