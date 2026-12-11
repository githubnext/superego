// A web page in a Browser pane opening a link in an app of this computer's (a scheme that isn't the web's: Okta
// Verify's `com-okta-authenticator:`, `zoommtg:`, `mailto:`, `tel:`), as a browser does: the pane asks "Open <app>?",
// and the user opens it once, always for that site (by origin and scheme, kept until they remove it in Settings → App & CLI →
// Site permissions), or not. Asked in the page's pane and answered there by the user alone, over the IPC; no action grants it.
// Schemes no page should open (`file:`, `javascript:`, the browser's own) are refused outright, and a page of another
// machine's thread is refused too, as the app is that machine's to open, not this computer's: each said in the pane.
// Opening it failing (no app for it) is said on the pane's bar.
import type { AnswerStore } from './site-permissions.ts'
import type { OpenAnswer, OpenAsk, SiteApps } from '../shared/bridge.ts'

/** A link's scheme, lowercased with its colon (`zoommtg:`); none for what isn't a URL. */
export function schemeOf(url: string): string | undefined {
  return /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase().concat(':')
}

/** What the pane itself shows, or Chromium deals with: never opened outside. */
const PAGE = new Set(['http:', 'https:', 'about:', 'data:', 'blob:'])
/**
 * What no page opens outside: the computer's files, scripts, the browser's own pages, network shares, and the schemes
 * browsers deny outright (Chromium's ExternalProtocolHandler's list).
 */
const REFUSED = new Set([
  'file:', 'javascript:', 'vbscript:', 'view-source:', 'chrome:', 'chrome-extension:', 'chrome-untrusted:', 'devtools:', 'filesystem:',
  'superego-artifact:', 'afp:', 'smb:', 'nfs:', 'ftp:', 'disk:', 'disks:', 'hcp:', 'ie.http:', 'ms-help:', 'nntp:', 'res:', 'shell:', 'vnd.ms.radio:',
])

/** How a page sending the user to `url` is taken: the web's (`page`), an app to ask about (`ask`), or refused outright. */
export function outsideKind(url: string): 'page' | 'ask' | 'refuse' {
  const scheme = schemeOf(url)
  if (!scheme || REFUSED.has(scheme)) return 'refuse'
  return PAGE.has(scheme) ? 'page' : 'ask'
}

/** Why a page wasn't let open an app: a scheme no page opens, or a page of another machine's thread. */
export type OpenRefusal = 'unsafe' | 'elsewhere'

export type OutsideAppsOptions<V> = {
  /** The schemes each site opens without asking. */
  store: AnswerStore<SiteApps>
  /** Open `url` in its app; rejects, saying why, when it couldn't. */
  open(url: string): Promise<void>
  /** The app that opens `url` here, by name; none known. */
  appFor(url: string): string | undefined
  /** What `view` asks the user now (none: nothing), as that changes. */
  asking(view: V, ask: OpenAsk | undefined): void
  /** `view`'s page wasn't let open an app (`scheme`). */
  refused(view: V, scheme: string, why: OpenRefusal): void
  /** The kept answers changed (Settings shows them). */
  changed?(): void
}

/** Only what's well formed of a kept file: origins with lists of schemes. */
function cleaned(kept: SiteApps): SiteApps {
  const out: SiteApps = {}
  for (const [origin, schemes] of Object.entries(kept)) {
    const valid = Array.isArray(schemes) ? schemes.filter((s) => typeof s === 'string' && outsideKind(s) === 'ask') : []
    if (valid.length) out[origin] = valid
  }
  return out
}

/** Pages' asks to open apps, one a view at a time (the last it made), and the sites that open a scheme without asking. */
export function createOutsideApps<V>({ store, open, appFor, asking, refused, changed }: OutsideAppsOptions<V>) {
  let kept = cleaned(store.load())
  const waiting = new Map<V, OpenAsk>()

  const show = (view: V, ask: OpenAsk | undefined) => {
    if (ask) waiting.set(view, ask)
    else waiting.delete(view)
    asking(view, ask)
  }
  /** Open what `ask` is for; if it fails, said on the pane's bar. */
  const opening = (view: V, ask: OpenAsk) => {
    void open(ask.url).catch((error: unknown) => {
      console.error(`Opening ${ask.url}${ask.origin ? ` for ${ask.origin}` : ''}:`, error)
      show(view, { ...ask, error: error instanceof Error ? error.message : String(error) })
    })
  }
  const always = (origin: string, scheme: string) => kept[origin]?.includes(scheme) === true

  return {
    /**
     * A page in `view` (at `origin`, if it's a web page's) sends the user to `url`, outside the pane. `here`: it's a page
     * of this computer's threads. Nothing for the web's own (`outsideKind`'s `page`).
     */
    request(view: V, url: string, origin: string | undefined, here: boolean) {
      const kind = outsideKind(url)
      if (kind === 'page') return
      const scheme = schemeOf(url) ?? url
      if (kind === 'refuse' || !here) {
        if (kind === 'refuse') console.error(`A page${origin ? ` of ${origin}` : ''} tried to open ${scheme} ${url.slice(0, 200)}: refused`)
        return refused(view, scheme, kind === 'refuse' ? 'unsafe' : 'elsewhere')
      }
      let app: string | undefined
      try { app = appFor(url) } catch (error) { console.error(`The app for ${scheme} links:`, error) }
      const ask: OpenAsk = { url, scheme, ...(origin ? { origin } : {}), ...(app ? { app } : {}) }
      if (origin && always(origin, scheme)) return opening(view, ask)
      show(view, ask)
    },
    /** The user's answer to what `view` asks now: opened once (`open`), and from then on for its site (`always`), or not. */
    answer(view: V, answer: OpenAnswer) {
      const ask = waiting.get(view)
      if (!ask) return
      show(view, undefined)
      if (answer === 'cancel' || ask.error) return
      if (answer === 'always' && ask.origin && !always(ask.origin, ask.scheme)) {
        kept = { ...kept, [ask.origin]: [...kept[ask.origin] ?? [], ask.scheme] }
        store.save(kept)
        changed?.()
      }
      opening(view, ask)
    },
    /** `view`'s page goes (or `view` itself, `gone`: nobody to tell): what it asked goes, unanswered. */
    drop(view: V, gone = false) {
      if (!waiting.has(view)) return
      if (gone) waiting.delete(view)
      else show(view, undefined)
    },
    /** What `view` asks now. */
    asking: (view: V): OpenAsk | undefined => waiting.get(view),
    /** The schemes each site opens without asking. */
    list: (): SiteApps => kept,
    /** Forget that `origin` opens `scheme` links without asking: it asks again. */
    forget(origin: string, scheme: string) {
      if (!always(origin, scheme)) return
      const left = kept[origin]!.filter((s) => s !== scheme)
      const { [origin]: _gone, ...rest } = kept
      kept = left.length ? { ...rest, [origin]: left } : rest
      store.save(kept)
      changed?.()
    },
  }
}

export type OutsideAppsHandle<V> = ReturnType<typeof createOutsideApps<V>>
