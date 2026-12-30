// What browser is: its one kind of pane, and the tools that let the agent use a pane's page (its daemon half,
// daemon.ts). The pane is the window's (ui.tsx); the agent's use of its page goes through the app that shows it
// (`superego.pages`). An HTML file's page is served by the core (the app's artifact origin, or Web access's /artifact/).
import type { ExtensionAbout } from '@superegotools/protocol'

/**
 * A web page, given `{ url }` (a dev server on the thread's machine, forwarded to the window when it's elsewhere; any
 * site), or an HTML file in the thread's folder, given `{ path }`, shown sandboxed from an origin of its own (another
 * thread's folder on the same machine, given its id as `thread`: a lane's worktree, shown beside its lead). Given
 * neither, a blank page with its address bar to type in. A site the agent opened beyond this computer and its network
 * loads once the user says so (`asksFirst`). A page another opened in a new window has an `opened` of its own: another
 * pane than one at that address already (`pane.open` finds a pane by its params).
 */
export const BROWSER = 'browser'

/** The page's viewport, set from its toolbar: laid out at that width (and height), centred in the pane. None: the pane's. */
export type Viewport = { width: number; height?: number }

export type BrowserParams = { url?: string; path?: string; thread?: string; viewport?: Viewport; opened?: string }

/**
 * A Browser pane as a mention, `@browser:<pane id>`: the agent's told which page, and to use it with its tools (`pane`).
 * Its name, in the composer and on the header's @: the page's host, or the file's name.
 */
export const MENTION = 'browser'
export const mentionTitle = ({ url, path }: BrowserParams) => (url !== undefined ? URL.parse(url)?.host || url : undefined) ?? path?.split('/').at(-1) ?? 'Blank page'

/** The agent's tools for a Browser pane's page. */
export const TOOLS = {
  snapshot: 'browser_snapshot', click: 'browser_click', type: 'browser_type', press: 'browser_press',
  navigate: 'browser_navigate', screenshot: 'browser_screenshot', select: 'browser_select', hover: 'browser_hover',
  scroll: 'browser_scroll', upload: 'browser_upload', dialog: 'browser_dialog', wait: 'browser_wait',
  console: 'browser_console', network: 'browser_network', eval: 'browser_eval',
} as const
export type BrowserTool = (typeof TOOLS)[keyof typeof TOOLS]
export const TOOL_NAMES: readonly string[] = Object.values(TOOLS)

/** A still kept with a step, among the thread's files (read with `image.read`, as `ImageItem`s are). */
export type StepImage = { path: string; mimeType: string; width?: number; height?: number }

/**
 * What a browser tool's call keeps for the transcript (`details`), not for the model: which pane and page, the element
 * acted on (as the tree names it), a crop of it taken before acting, a still of the page after, and what was read.
 */
export type StepDetails = {
  pane: string
  /** The computer whose app shows the page. */
  host: string
  url: string
  title: string
  target?: string
  crop?: StepImage
  still?: StepImage
  /** A snapshot's: how many elements it read. */
  count?: number
  /** Used where no window showed it (none open, or none drawing its pane). */
  unseen?: boolean
}

/**
 * The page the agent is using in a thread, in its facts (`ThreadInfo.facts.browser[DRIVING]`) while it holds it: which
 * pane, the computer whose app has it (`host`), and whether no window shows it there (`unseen`): the thread's header
 * and its row say so, the header with a way to show it.
 */
export const DRIVING = 'driving'
export type DrivingFact = { pane: string; host: string; unseen: boolean }

/**
 * What the agent waits on, published in the thread's scope (oldest first): may it use a site's pages (`site`), asked
 * before its first step there in the thread, the page it would use at `url`, in `pane` (`also`: other panes whose
 * steps wait on the same answer);
 * or, with `files`, may it put these files (their paths on the thread's machine) into a page on `site`, asked each
 * time. Answered from any window or phone, by the user alone (`ANSWER`): Allow (this thread), Always allow, Don't
 * allow; for files, Allow or Don't allow. Not allowed, with the user's words (`message`) when they said why.
 */
export const ASKS = 'browser.asks'
export type SiteAsk = { id: string; thread: string; site: string; url?: string; pane?: string; also?: string[]; files?: string[]; at: number }
export const ANSWER = 'browser.answer'
export const SITE_ANSWERS = ['allow', 'always', 'deny'] as const
export type SiteAnswer = (typeof SITE_ANSWERS)[number]
/** The question, as the thread's status and the card say it. */
export const askQuestion = (site: string) => `Let the agent use ${site}?`
export const ASK_DETAIL = 'It would act as you there, with your sign-ins.'
/** An upload's question: the files by name (all of them, a few; else how many), and the site. */
export const uploadQuestion = (site: string, files: readonly string[]) => {
  const names = files.map((f) => f.split(/[\\/]/).at(-1) || f)
  return `Let the agent upload ${names.length <= 3 ? names.join(', ') : `${names.length} files`} to ${site}?`
}
/** What an ask asks, said as a line. */
export const askLine = (ask: Pick<SiteAsk, 'site' | 'files'>) => ask.files ? uploadQuestion(ask.site, ask.files) : askQuestion(ask.site)

export const about = {
  name: 'browser', version: '1.17.0', api: '^5.104', title: 'Browser', group: 'beside', description: 'Web pages and HTML files in a pane, which the agent can read and use.',
  panes: {
    // An address can carry what's secret (a token in its query): only an HTML file's path is told of an open one.
    // Its page is read and driven by the browser's own tools (the page's rules, the user's takeover), not pane_read.
    [BROWSER]: {
      shares: ['path'], instead: `${TOOLS.snapshot} reads its page and the other browser_ tools act in it (the browser extension: load_extension browser first if not loaded)`,
      about: '{ url } (a web page: a dev server here at its localhost address, or any site, loaded once the user says so) or { path } (an HTML file you wrote in the working folder; in another thread\'s folder, a lane\'s worktree: also { thread }, its id, the path relative to that folder); optional viewport: { width, height? } in px',
    },
  },
} satisfies ExtensionAbout

/** `work`, given up on after `ms` (the error `late` makes); `Infinity`: waited on as long as it takes. */
export async function within<T>(work: Promise<T>, ms: number, late: () => Error): Promise<T> {
  if (ms === Infinity) return work
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(late()), Math.max(0, ms)) })])
  } finally { clearTimeout(timer) }
}
