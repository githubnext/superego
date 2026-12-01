// What a turn costs: every tool schema and system-prompt section an agent is sent with each request, in each setup
// Superego gives an agent, with a rough token count of each (a quarter of its characters). Setups: an ordinary
// thread with the Core preset of extensions, with the Full preset, and Ego's own thread (Full, without thread-tools,
// with Ego's tools and instructions and the MCP servers' setup part). A preset is what a machine starts with; a user
// may switch any optional extension on or off, and profiles may go without some. The harness's own coding tools
// (read, edit, bash…) aren't in this repository and aren't counted.
import {collectAgent, idsOf, tokensOf} from '../lib/agent.mjs'
import {emit, evidence} from '../lib/superego.mjs'

const items = collectAgent().filter(item => item.audience !== 'outside')
const ids = idsOf(collectAgent())

// An extension's switch as the presets set it (onByDefault in packages/protocol/src/app.ts); required ones are always on.
const onIn = (item, preset) => {
  if (item.extension.core) return true
  const about = item.extension.about
  if (!about) return preset === 'full'
  if (about.get('required')) return true
  const experimental = about.get('experimental')
  if (experimental) return experimental !== 'off'
  return preset === 'full' || Boolean(about.get('core'))
}

const SETUPS = [
  {id: 'core', label: 'A thread · Core preset', about: 'An ordinary thread on a machine with the Core preset: the required extensions and the few a newcomer starts with.',
    takes: item => item.audience === 'thread' && onIn(item, 'core')},
  {id: 'full', label: 'A thread · Full preset', about: 'An ordinary thread on a machine with every optional extension on.',
    takes: item => item.audience === 'thread' && onIn(item, 'full')},
  {id: 'ego', label: "Ego's thread", about: "Ego, Superego's own agent: the Full preset without thread-tools (and the harness's coding tools), the MCP servers' setup part instead of their thread part, and Ego's own tools and instructions.",
    takes: item => item.audience === 'ego' || (item.audience === 'thread' && onIn(item, 'full') && !['thread-tools', 'mcp-servers'].includes(item.extension.name))},
]

const entities = []
for (const setup of SETUPS) {
  entities.push({id: `setup:${setup.id}`, kind: 'setup', label: setup.label, data: {about: setup.about}, ...(setup.id === 'ego' ? {confidence: 'inferred'} : {})})
  for (const item of items.filter(setup.takes)) {
    entities.push({
      id: `part:${setup.id}/${ids.get(item)}`, kind: item.kind === 'tool' ? 'tool' : item.kind === 'section' ? 'section' : 'instructions',
      label: item.name,
      data: {setup: setup.id, extension: item.extension.name, tokens: tokensOf(item.text), dynamic: item.dynamic, text: item.text.trim()},
      evidence: evidence(item.path),
    })
  }
}
emit({entities, metadata: {analysis: 'Tools, prompt sections and instructions as lib/agent.mjs finds them; setups by the extensions\' presets (about.core, required, experimental); tokens ≈ characters ÷ 4 of the text as the model reads it, runtime values (${…}) not counted.'}})
