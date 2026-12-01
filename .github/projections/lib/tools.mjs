// Facts about each agent tool, for the blast-radius and tool-paths projections: how far it reaches and what stands
// between the agent and its effect (a person's review, .github/projections/tool-surface/review.json, checked against
// what the code says), what its `execute` calls on the services it closes over, which prompt sections and other tools'
// descriptions teach it, and which extension draws its row in the transcript.
import {readFileSync} from 'node:fs'
import {collectAgent, idsOf} from './agent.mjs'
import {aboutOf, evaluate, exists, extensionDirs, parse, propName, readJson, resolve, sourcesOf, superegoCalls, ts, walk} from './superego.mjs'

export const REVIEW = '.github/projections/tool-surface/review.json'
export const REACH = ['thread', 'machine', 'threads', 'machines', 'world']
export const GATES = ['none', 'scoped', 'asks', 'consent']

const GLOBALS = new Set(['text', 'JSON', 'Math', 'Object', 'Array', 'Promise', 'String', 'Number', 'Boolean', 'Date', 'console', 'Buffer', 'Error', 'Map', 'Set', 'process', 'path', 'URL', 'Symbol', 'Reflect'])

/** Names an `execute` declares itself (its parameters and locals): what it calls on them is its own business. */
function ownNames(fn) {
  const names = new Set()
  const bind = name => {
    if (!name) return
    if (ts.isIdentifier(name)) names.add(name.text)
    else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) for (const e of name.elements) if (!ts.isOmittedExpression(e)) bind(e.name)
  }
  walk(fn, node => {
    if (ts.isParameter(node) || ts.isVariableDeclaration(node) || ts.isBindingElement(node)) bind(node.name)
    if (ts.isFunctionDeclaration(node) && node.name) names.add(node.name.text)
  })
  return names
}

/** What an `execute` calls on the services it closes over (`host.wait`, `superego.threads.start`), in order, and the actions it dispatches. */
function callsOf(execute, path) {
  const fn = execute && (ts.isMethodDeclaration(execute) ? execute : execute.initializer)
  if (!fn) return {calls: [], dispatches: []}
  const own = ownNames(fn)
  const calls = []
  const dispatches = []
  walk(fn, node => {
    if (!ts.isCallExpression(node)) return
    const names = []
    let callee = node.expression
    while (ts.isPropertyAccessExpression(callee)) {
      names.unshift(callee.name.text)
      callee = callee.expression
    }
    if (names.at(-1) === 'dispatch' && node.arguments[0]) {
      const id = evaluate(node.arguments[0], path)
      if (typeof id === 'string') dispatches.push(id)
    }
    if (!ts.isIdentifier(callee) || own.has(callee.text) || GLOBALS.has(callee.text)) return
    const call = [callee.text, ...names].join('.')
    if (!calls.includes(call)) calls.push(call)
  })
  return {calls, dispatches: [...new Set(dispatches)]}
}

/**
 * The tool names a `superego.tool(name, …)` registers: a constant, or each key of the object a loop walks
 * (`for (const [name, row] of Object.entries(rows())) superego.tool(name, row)`).
 */
function toolNames(arg, path) {
  const name = evaluate(arg, path)
  if (typeof name === 'string') return [name]
  if (!ts.isIdentifier(arg)) return []
  for (let node = arg.parent; node; node = node.parent) {
    if (!ts.isForOfStatement(node)) continue
    const entries = node.expression
    if (!ts.isCallExpression(entries) || entries.expression.getText() !== 'Object.entries' || !entries.arguments[0]) return []
    let target = entries.arguments[0]
    let found = ts.isCallExpression(target) ? resolve(target.expression, path) : resolve(target, path)
    if (!found) return []
    let object = found.node
    if (ts.isFunctionDeclaration(object) || ts.isArrowFunction(object)) {
      object = undefined
      walk(found.node, inner => { if (ts.isReturnStatement(inner) && inner.expression && ts.isObjectLiteralExpression(inner.expression)) object = inner.expression })
    }
    if (!object || !ts.isObjectLiteralExpression(object)) return []
    return object.properties
      .map(p => (p.name && ts.isComputedPropertyName(p.name) ? evaluate(p.name.expression, found.path) : propName(p.name)))
      .filter(k => typeof k === 'string')
  }
  return []
}

/** Which extension's UI half draws a tool's row in the transcript (`superego.tool(name, view)`), by tool name. */
function rowsByTool() {
  const rows = new Map()
  for (const dir of extensionDirs()) {
    const name = aboutOf(dir)?.get('name') ?? dir.split('/').pop()
    for (const path of sourcesOf(dir)) {
      const source = parse(path)
      if (!source?.text.includes('tool(')) continue
      for (const {path: call, node} of superegoCalls(source)) {
        if (call !== 'tool' || !node.arguments[0]) continue
        for (const tool of toolNames(node.arguments[0], path)) rows.set(tool, {extension: name, path})
      }
    }
  }
  return rows
}

const mentions = (text, name) => new RegExp(`(^|[^\\w])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\w]|$)`).test(text)

let facts
export function toolFacts() {
  if (facts) return facts
  const items = collectAgent()
  const ids = idsOf(items)
  // The examined revision's review; for one from before the review existed, the one beside this projection's code (the
  // definition's), so history before it is placed the same way rather than all unreviewed.
  const review = exists(REVIEW) ? readJson(REVIEW) : JSON.parse(readFileSync(new URL('../tool-surface/review.json', import.meta.url), 'utf8'))
  const rows = rowsByTool()
  const tools = items.filter(item => item.kind === 'tool')
  const teachers = items.filter(item => item.kind === 'section' || item.kind === 'instructions' || item.kind === 'tool')
  const out = tools.map(tool => {
    const key = `${tool.name}@${tool.extension.name}`
    const reviewed = review.tools?.[key]
    const signals = []
    const params = tool.params.map(p => p.name)
    if (params.includes('machine')) signals.push({fact: 'takes `machine`', atLeast: 'machines'})
    if (params.includes('url')) signals.push({fact: 'takes `url`'})
    if (params.includes('command')) signals.push({fact: 'takes `command`', atLeast: 'machine'})
    const conflicts = reviewed
      ? signals.filter(s => s.atLeast && REACH.indexOf(reviewed.reach) < REACH.indexOf(s.atLeast)).map(s => `${s.fact}, so it reaches at least ${review.levels?.reach?.[s.atLeast] ?? s.atLeast}, but it's reviewed as ${review.levels?.reach?.[reviewed.reach] ?? reviewed.reach}`)
      : []
    const {calls, dispatches} = callsOf(tool.execute, tool.path)
    const taughtBy = teachers
      .filter(other => other !== tool && other.audience !== 'outside' && mentions(other.text, tool.name))
      .filter(other => other.audience === tool.audience || other.extension.name === 'core' || tool.extension.name === 'core')
      .map(other => ids.get(other))
    return {
      id: ids.get(tool), key, tool, params, reviewed: reviewed ?? null, signals, conflicts, calls, dispatches,
      row: rows.get(tool.name) ?? null, taughtBy,
    }
  })
  const stale = Object.keys(review.tools ?? {}).filter(key => !out.some(t => t.key === key))
  facts = {tools: out, items, ids, review, stale}
  return facts
}
