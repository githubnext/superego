// What the agent is told: every tool Superego gives an agent (`defineTool`: its name, description and parameters, as
// the model reads them) and every section of its system prompt (`section(name, …)`, and an agent's `instructions`), by
// the extension that brings it. Text is resolved from the source (constants, templates, prompt-building functions);
// what is only known when the agent runs stays as `${…}`. Each is an `output` the text-diff renderer diffs line by line.
import {collectAgent, idsOf} from '../lib/agent.mjs'
import {emit} from '../lib/superego.mjs'

const items = collectAgent()
const ids = idsOf(items)
const labelOf = item =>
  item.kind === 'tool' ? `Tool ${item.name} · ${item.extension.name}`
    : item.kind === 'section' ? `Prompt section ${item.name} · ${item.extension.name}${item.dynamic ? ' (built at run time)' : ''}`
      : `${item.what === 'mcp' ? 'MCP server instructions (outside agents)' : 'Agent instructions'} · ${item.extension.name}`
emit({
  entities: items.map(item => ({id: ids.get(item), kind: 'output', label: labelOf(item), data: {text: item.text.trim() + '\n', presentation: 'prose'}, evidence: [{kind: 'file', source: item.path}]})),
  metadata: {analysis: 'defineTool, section(name, …) and instructions in packages/daemon, packages/cli and extensions/*/src; text resolved from constants, templates and prompt-building functions, runtime values as ${…}.'},
})
