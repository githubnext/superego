// Superego's actions, as the source defines them: object literals with an `id`, a `title` and a `run` (what
// `defineAction`, `superego.action` and `router.register` take), in packages/*/src, extensions/*/src and app/src.
// `expose` defaults to ['ui'], as defineAction has it.
import {evaluate, files, literal, parse, props, text, ts, walk} from './superego.mjs'

const SOURCES = /^(packages\/[^/]+\/src|extensions\/[^/]+\/src|app\/src)\/.*\.tsx?$/
const SKIP = /(\/test\/|\.test\.tsx?$|\.d\.ts$|^packages\/sdk\/src\/testing)/

export const ownerOf = path => {
  const [top, dir] = path.split('/')
  if (top === 'extensions') return {id: `owner:extension:${dir}`, label: `extension ${dir}`, directory: `extensions/${dir}`}
  if (top === 'app') return {id: 'owner:app', label: 'app', directory: 'app'}
  return {id: `owner:package:${dir}`, label: dir === 'daemon' ? 'core (daemon)' : `@superego/${dir}`, directory: `packages/${dir}`}
}

/** Where an action runs: the daemon, a window, or the desktop app's main process. */
export const halfOf = path =>
  /\/src\/main\//.test(path) ? 'app main' : /(\/ui[^/]*\.tsx?$|\.tsx$|\/renderer\/|\/window)/.test(path) ? 'window' : 'daemon'

export function collectActions() {
  const actions = []
  const unresolved = []
  for (const path of files().filter(p => SOURCES.test(p) && !SKIP.test(p))) {
    const source = parse(path)
    if (!source || !/\brun\b/.test(source.text) || !/\btitle\b/.test(source.text)) continue
    walk(source, node => {
      if (!ts.isObjectLiteralExpression(node)) return
      const p = props(node)
      if (!p.has('id') || !p.has('title') || !p.has('run')) return
      const idNode = p.get('id')
      if (!ts.isPropertyAssignment(idNode)) return
      const id = evaluate(idNode.initializer, path)
      if (typeof id !== 'string') return void unresolved.push(`${path}: ${text(idNode.initializer)}`)
      if (!/^[a-z][\w-]*(\.[\w-]+)+$/i.test(id)) return
      const value = key => (p.get(key) && ts.isPropertyAssignment(p.get(key)) ? literal(p.get(key).initializer, path) : undefined)
      const exposeNode = p.get('expose')
      let expose = exposeNode ? value('expose') : ['ui']
      const inferred = expose === undefined
      if (inferred) expose = []
      actions.push({
        id, path, node, inferred,
        exposeSource: inferred ? text(exposeNode.initializer) : undefined,
        title: value('title') ?? text(p.get('title').initializer),
        expose: [...expose].sort(),
        consent: value('consent') === true,
        // Consent for some params only (settings.set for a setting that records it).
        consentIn: p.has('consentIn'),
        secret: value('secret') ?? [],
        thread: value('thread') === true,
        keys: value('keys') ?? null,
        params: p.get('params') && ts.isPropertyAssignment(p.get('params')) ? text(p.get('params').initializer) : null,
        half: halfOf(path),
        owner: ownerOf(path),
      })
    })
  }
  return {actions, unresolved}
}
