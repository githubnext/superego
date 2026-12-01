// What Superego tells an agent, as the source defines it: every tool (`defineTool`: name, description, parameters and
// its `execute`), every system-prompt section (`section(name, …)`) and every agent's or MCP server's `instructions`, by
// the extension that brings it and the threads that get it. Shared by the agent-surface, turn-cost, blast-radius and
// tool-paths extractors.
import {aboutOf, evaluate, extensionDirs, files, isStatic, parse, propName, props, resolve, text, textOf, ts, walk} from './superego.mjs'

const SOURCES = /^(packages\/(daemon|cli)\/src|extensions\/[^/]+\/src)\/.*\.ts$/
const SKIP = /(\/test\/|\.test\.ts$|\.d\.ts$|packages\/cli\/src\/starter\.ts$|\/examples\/)/

const calleeName = call => (ts.isIdentifier(call.expression) ? call.expression.text : ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : undefined)

/** A parameter schema (pi-schema's `obj({ … })`), as `{ name, type, optional, description }`; undefined when it isn't one. */
function paramsOf(node, path) {
  const r = resolve(node, path)
  const call = r && ts.isCallExpression(r.node) ? r.node : undefined
  if (!call || calleeName(call) !== 'obj' || !call.arguments[0]) return undefined
  const shape = resolve(call.arguments[0], r.path)
  if (!shape || !ts.isObjectLiteralExpression(shape.node)) return undefined
  const out = []
  for (const p of shape.node.properties) {
    if (ts.isSpreadAssignment(p)) {
      out.push(...(paramsOf(p.expression, shape.path) ?? []))
      continue
    }
    const name = propName(p.name)
    if (!name) continue
    const value = ts.isShorthandPropertyAssignment(p) ? p.name : p.initializer
    const field = resolve(value, shape.path) ?? {node: value, path: shape.path}
    let optional = false
    let description
    let type
    walk(field.node, inner => {
      if (ts.isCallExpression(inner)) {
        const callee = calleeName(inner)
        if (callee === 'opt') optional = true
        else if (!type && callee) type = callee
      }
      if (!description && ts.isObjectLiteralExpression(inner)) {
        const d = props(inner).get('description')
        if (d && ts.isPropertyAssignment(d)) description = textOf(d.initializer, field.path)
      }
    })
    out.push({name, type: type ?? null, optional, description: description ?? null})
  }
  return out
}

const paramLine = p => `- ${p.name}${p.type ? `: ${p.type}` : ''}${p.optional ? ' (optional)' : ''}${p.description ? ` — ${p.description}` : ''}`

/** Which threads get an item: an ordinary thread's agent, Ego's own, or an outside agent (through `superego mcp`). */
const audienceOf = path =>
  /^extensions\/ego\/src\//.test(path) || /^extensions\/mcp-servers\/src\/ego\.ts$/.test(path) ? 'ego' : path.startsWith('packages/cli/') ? 'outside' : 'thread'

let collected
export function collectAgent() {
  if (collected) return collected
  const dirs = new Map(extensionDirs().map(dir => [dir, aboutOf(dir)]))
  const extensionOf = path => {
    const dir = /^extensions\/[^/]+/.exec(path)?.[0]
    if (dir) {
      const about = dirs.get(dir)
      return {name: about?.get('name') ?? dir.split('/').pop(), dir, about}
    }
    return path.startsWith('packages/daemon/') ? {name: 'core', dir: 'packages/daemon', core: true} : {name: path.split('/')[1], dir: path.split('/').slice(0, 2).join('/')}
  }
  const items = []
  for (const path of files().filter(p => SOURCES.test(p) && !SKIP.test(p))) {
    const source = parse(path)
    if (!source || !/defineTool|section\(|instructions/.test(source.text)) continue
    const extension = extensionOf(path)
    const audience = audienceOf(path)
    walk(source, node => {
      if (!ts.isCallExpression(node)) return
      const callee = calleeName(node)
      if (callee === 'defineTool' && node.arguments[0] && ts.isObjectLiteralExpression(node.arguments[0])) {
        const p = props(node.arguments[0])
        const nameNode = p.get('name')
        const name = nameNode && ts.isPropertyAssignment(nameNode) ? evaluate(nameNode.initializer, path) : undefined
        if (typeof name !== 'string') return
        const description = p.get('description') && ts.isPropertyAssignment(p.get('description')) ? textOf(p.get('description').initializer, path) : ''
        const params = (p.get('parameters') && ts.isPropertyAssignment(p.get('parameters')) ? paramsOf(p.get('parameters').initializer, path) : undefined) ?? []
        const execute = p.get('execute')
        items.push({
          kind: 'tool', name, extension, audience, path, node,
          description, params,
          execute: execute && (ts.isMethodDeclaration(execute) || ts.isPropertyAssignment(execute)) ? execute : undefined,
          text: `${description || '(no description)'}\n\nParameters:\n${params.length ? params.map(paramLine).join('\n') : '(none)'}`,
          dynamic: description.includes('${'),
        })
      }
      if (callee === 'section' && node.arguments.length === 2) {
        const name = evaluate(node.arguments[0], path)
        if (typeof name !== 'string') return
        items.push({kind: 'section', name, extension, audience, path, node, text: textOf(node.arguments[1], path), dynamic: !isStatic(node.arguments[1], path)})
      }
    })
    walk(source, node => {
      if (!ts.isPropertyAssignment(node) || propName(node.name) !== 'instructions' || !ts.isObjectLiteralExpression(node.parent)) return
      const siblings = props(node.parent)
      const what = siblings.has('extensions') ? 'agent' : siblings.has('capabilities') ? 'mcp' : undefined
      if (!what) return
      items.push({kind: 'instructions', name: extension.name, what, extension, audience: what === 'mcp' ? 'outside' : audience, path, node, text: textOf(node.initializer, path), dynamic: !isStatic(node.initializer, path)})
    })
  }
  collected = items
  return items
}

/** A stable ID for an item, unique among them: `tool:thread_start@ego`, `section:skills`, `instructions:ego`. */
export function idsOf(items) {
  const seen = new Set()
  return new Map(items.map(item => {
    let id = item.kind === 'tool' ? `tool:${item.name}@${item.extension.name}` : `${item.kind}:${item.name}`
    for (let n = 2; seen.has(id); n++) id = `${id}#${n}`
    seen.add(id)
    return [item, id]
  }))
}

/** A rough count of the tokens a text costs a model: a quarter of its characters, runtime values (`${…}`) left out. */
export const tokensOf = textValue => Math.ceil(textValue.replace(/\$\{[^}]*\}/g, '').length / 4)

export {text}
