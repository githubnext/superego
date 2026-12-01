// A tool's whole path: what teaches the agent to use it (prompt sections, instructions and other tools' descriptions
// that name it), the tool itself, what its `execute` calls on the services it closes over and the actions it
// dispatches, what stands between it and its effect (the review's gate), and which extension draws its row in the
// transcript (or none: the window's plain row). A lane left empty is the finding.
import {REVIEW, toolFacts} from '../lib/tools.mjs'
import {emit, evidence} from '../lib/superego.mjs'

const {tools, items, ids} = toolFacts()
const byId = new Map(items.map(item => [ids.get(item), item]))
const teachers = new Set(tools.flatMap(t => t.taughtBy))
const toolIds = new Set(tools.map(t => t.id))

const entities = tools.map(t => ({
  id: t.id, kind: 'tool', label: t.tool.name,
  data: {
    extension: t.tool.extension.name,
    audience: t.tool.audience,
    params: t.params,
    calls: t.calls.slice(0, 8),
    dispatches: t.dispatches,
    gate: t.reviewed?.gate ?? 'unreviewed',
    reach: t.reviewed?.reach ?? 'unreviewed',
    row: t.row?.extension ?? null,
  },
  evidence: [...evidence(t.tool.path, t.tool.node), ...(t.row ? [{kind: 'file', source: t.row.path}] : [])],
}))
for (const id of teachers) {
  if (toolIds.has(id)) continue
  const item = byId.get(id)
  entities.push({id, kind: item.kind, label: item.name, data: {extension: item.extension.name, audience: item.audience}, evidence: evidence(item.path)})
}
const relationships = tools.flatMap(t => t.taughtBy.map(from => ({id: `teaches:${from}->${t.id}`, kind: 'teaches', from, to: t.id})))
emit({entities, relationships, metadata: {analysis: `Tools as lib/agent.mjs finds them; teachers by name mentioned in their text; calls in execute on names it doesn't declare itself; gate and reach from ${REVIEW}; rows from superego.tool in UI halves.`}})
