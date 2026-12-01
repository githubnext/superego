// How a thread's status comes to be, and how it shows. `deriveStatus` (packages/protocol/src/status.ts) is a chain of
// rules tried in order, the first that holds deciding the state (OSC 7501's idle, working, done, blocked or error);
// `statusShape` turns a state (and what a blocked one waits on, and whether the thread is quiet) into what the UI shows,
// with its word (STATUS_WORDS). Extensions feed the chain: a status contribution (`superego.status`) puts a thread in
// blocked, on a question, a permission or sign-in, or says what a working one waits on. Precedence is the point: an
// arrow from one rule to the next is "otherwise".
import {aboutOf, emit, evidence, extensionDirs, literal, parse, propName, props, sourcesOf, superegoCalls, text, ts, walk} from '../lib/superego.mjs'

const STATUS = 'packages/protocol/src/status.ts'
const file = parse(STATUS)
if (!file) {
  process.stderr.write(`${STATUS} is missing\n`)
  process.exit(1)
}
const find = (test) => file.statements.find(test)
const named = name => s => (ts.isTypeAliasDeclaration(s) || ts.isFunctionDeclaration(s)) && s.name?.text === name
const constant = name => {
  for (const s of file.statements) if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (d.name.getText(file) === name) return d
}
const unionOf = name => {
  const alias = find(named(name))
  return alias && ts.isUnionTypeNode(alias.type) ? alias.type.types.filter(t => ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal)).map(t => t.literal.text) : []
}

const entities = new Map()
const relationships = []
const relate = (kind, from, to, data) => relationships.push({id: `${kind}:${from}->${to}${data?.when ? `:${data.when}` : ''}`, kind, from, to, ...(data ? {data} : {})})

// States, with how pressing each is and whether it can make a thread unread.
const priorityNode = constant('PRIORITY')?.initializer
const priority = priorityNode ? literal(priorityNode.expression ?? priorityNode, STATUS) ?? {} : {}
const unreadStates = new Set()
const unreadFn = find(named('unread'))
if (unreadFn) walk(unreadFn, node => { if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken && ts.isStringLiteral(node.right)) unreadStates.add(node.right.text) })
for (const state of unionOf('StatusState')) {
  entities.set(`state:${state}`, {id: `state:${state}`, kind: 'state', label: state, data: {priority: priority[state] ?? null, canBeUnread: unreadStates.has(state)}, evidence: evidence(STATUS, find(named('StatusState')))})
}

// Shapes, with their words.
const words = literal(constant('STATUS_WORDS')?.initializer, STATUS) ?? {}
for (const shape of unionOf('StatusShape')) {
  entities.set(`shape:${shape}`, {id: `shape:${shape}`, kind: 'shape', label: words[shape] ? `${shape} · “${words[shape]}”` : shape, data: {word: words[shape] ?? null}, evidence: evidence(STATUS, find(named('StatusShape')))})
}

// The rules of deriveStatus, in order.
const derive = find(named('deriveStatus'))
const returnsIn = node => {
  const out = []
  walk(node, inner => {
    if (!ts.isObjectLiteralExpression(inner)) return
    const p = props(inner)
    const state = p.get('state') && ts.isPropertyAssignment(p.get('state')) ? literal(p.get('state').initializer, STATUS) : undefined
    if (typeof state !== 'string') return
    const kindNode = p.get('kind')
    const kind = kindNode && ts.isPropertyAssignment(kindNode) ? (literal(kindNode.initializer, STATUS) ?? 'any') : undefined
    out.push({state, kind})
  })
  return out
}
const rules = []
for (const statement of derive?.body?.statements ?? []) {
  if (ts.isIfStatement(statement)) rules.push({when: text(statement.expression), yields: returnsIn(statement.thenStatement), node: statement})
  else if (ts.isReturnStatement(statement) && statement.expression) rules.push({when: 'otherwise', yields: returnsIn(statement.expression), node: statement})
}
entities.set('rule:start', {id: 'rule:start', kind: 'start', label: 'deriveStatus', data: {}, evidence: evidence(STATUS, derive)})
let previous = 'rule:start'
const ruleIds = new Set()
for (const rule of rules) {
  const first = rule.yields[0]
  if (!first) continue
  let id = `rule:${first.state}${first.kind && first.kind !== 'any' ? `:${first.kind}` : ''}`
  for (let n = 2; ruleIds.has(id); n++) id = `rule:${first.state}#${n}`
  ruleIds.add(id)
  entities.set(id, {id, kind: 'rule', label: rule.when === 'otherwise' ? 'otherwise' : `if ${rule.when}`, data: {condition: rule.when}, evidence: evidence(STATUS, rule.node)})
  relate(previous === 'rule:start' ? 'first' : 'otherwise', previous, id)
  for (const {state, kind} of new Map(rule.yields.map(y => [`${y.state}:${y.kind}`, y])).values()) {
    if (entities.has(`state:${state}`)) relate('yields', id, `state:${state}`, kind ? {kind} : undefined)
  }
  previous = id
}

// statusShape: a state as it shows.
const shapeFn = find(named('statusShape'))
const shaped = new Set()
const shapeReturns = (node, when, from) => {
  if (ts.isConditionalExpression(node)) {
    shapeReturns(node.whenTrue, text(node.condition), from)
    shapeReturns(node.whenFalse, when ? `not ${when}` : `not ${text(node.condition)}`, from)
  } else if (ts.isStringLiteral(node) && entities.has(`shape:${node.text}`)) {
    relate('shows-as', `state:${from}`, `shape:${node.text}`, when ? {when} : undefined)
  }
}
walk(shapeFn ?? file, node => {
  if (!ts.isCaseClause(node) || !ts.isStringLiteral(node.expression)) return
  shaped.add(node.expression.text)
  for (const statement of node.statements) if (ts.isReturnStatement(statement) && statement.expression) shapeReturns(statement.expression, undefined, node.expression.text)
})
let defaults = false
walk(shapeFn ?? file, node => { if (ts.isDefaultClause(node)) defaults = node.statements.some(s => ts.isReturnStatement(s) && s.expression && /\.state$/.test(text(s.expression))) })
if (defaults) for (const state of unionOf('StatusState')) if (!shaped.has(state) && entities.has(`shape:${state}`)) relate('shows-as', `state:${state}`, `shape:${state}`)

// Extensions' status contributions: what they can put a thread in.
for (const dir of extensionDirs()) {
  const name = aboutOf(dir)?.get('name') ?? dir.split('/').pop()
  const feeds = {blocked: new Set(), working: false, node: undefined, path: undefined}
  for (const path of sourcesOf(dir)) {
    const source = parse(path)
    if (!source?.text.includes('status(')) continue
    for (const {path: call, node} of superegoCalls(source)) {
      if (call !== 'status') continue
      walk(node, inner => {
        if (!ts.isObjectLiteralExpression(inner)) return
        for (const p of inner.properties) {
          const key = propName(p.name)
          if (key === 'working') feeds.working = true
          if (key === 'kind' && ts.isPropertyAssignment(p)) {
            const lits = []
            walk(p.initializer, n => { if (ts.isStringLiteral(n)) lits.push(n.text) })
            for (const l of lits) feeds.blocked.add(l)
            if (!ts.isStringLiteral(p.initializer)) feeds.blocked.add('any')
          }
        }
      })
      feeds.node ??= node
      feeds.path ??= path
    }
  }
  if (!feeds.node) continue
  const ext = `extension:${name}`
  entities.set(ext, {id: ext, kind: 'extension', label: name, data: {}, evidence: evidence(feeds.path, feeds.node)})
  const blockedRule = [...ruleIds].find(id => id === 'rule:blocked')
  const workingRule = [...ruleIds].find(id => id === 'rule:working')
  if (feeds.blocked.size && blockedRule) relate('blocks', ext, blockedRule, {kinds: [...feeds.blocked].sort()})
  if (feeds.working && workingRule) relate('says-what-it-waits-on', ext, workingRule)
}

emit({schema: 'dag/v0', entities: [...entities.values()], relationships, metadata: {analysis: `${STATUS}: StatusState, StatusShape, STATUS_WORDS, PRIORITY, unread(), deriveStatus's rules in order and statusShape's cases; superego.status contributions in extensions.`}})
