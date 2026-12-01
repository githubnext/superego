// Blast radius: every agent tool, by how far it reaches (this thread, this machine, other threads, other machines,
// the outside world) and what stands between the agent and its effect (nothing, only what you point it at, an ask,
// your consent), and whether it reads or changes something. Placement is a person's review
// (.github/projections/tool-surface/review.json): a tool missing from it is unreviewed, and one whose code says more
// than its review (a `machine` parameter on a tool reviewed below other machines) carries the conflict.
import {REVIEW, toolFacts} from '../lib/tools.mjs'
import {emit, evidence} from '../lib/superego.mjs'

const {tools, review, stale} = toolFacts()
if (stale.length) process.stderr.write(`${REVIEW} reviews tools no longer defined: ${stale.join(', ')}\n`)
emit({
  entities: tools.map(t => ({
    id: t.id, kind: 'tool', label: t.tool.name,
    ...(t.reviewed ? {} : {confidence: 'inferred'}),
    data: {
      extension: t.tool.extension.name,
      audience: t.tool.audience,
      reach: t.reviewed?.reach ?? 'unreviewed',
      gate: t.reviewed?.gate ?? 'unreviewed',
      effect: t.reviewed?.effect ?? 'unreviewed',
      why: t.reviewed?.why ?? null,
      signals: t.signals.map(s => s.fact),
      conflicts: t.conflicts,
    },
    evidence: [...evidence(t.tool.path, t.tool.node), {kind: 'file', source: REVIEW}],
  })),
  metadata: {analysis: `Tools as lib/agent.mjs finds them; reach, gate and effect from ${REVIEW}, checked against parameters the code declares.`, levels: review.levels ?? {}},
})
