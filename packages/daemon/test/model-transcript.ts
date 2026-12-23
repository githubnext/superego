// What reaches a thread's model, as a test reads it from its transcript.
import type { RpcPeer } from '@superegotools/protocol'

/**
 * What reaches a thread's model, as its transcript keeps it: its system prompt's sections and its tools (`pi.system`
 * entries: each says what changed, a section gone as null), folded to how they stand; and the model messages.
 */
export async function transcript(peer: RpcPeer, id: string) {
  type System = { sections?: Record<string, string | null>; toolsAdded?: { name: string }[]; toolsRemoved?: string[] }
  const { value } = await peer.call<{ value: { entries: { kind: string; model?: { role: string; content: unknown }[] }[] } }>('thread.watch', { thread: id })
  const sections: Record<string, string> = {}
  const tools = new Set<string>()
  for (const entry of value.entries) {
    if (entry.kind !== 'pi.system') continue
    const system = entry.model![0] as System
    for (const [name, text] of Object.entries(system.sections ?? {})) { if (text === null) delete sections[name]; else sections[name] = text }
    for (const tool of system.toolsAdded ?? []) tools.add(tool.name)
    for (const name of system.toolsRemoved ?? []) tools.delete(name)
  }
  const instructions = Object.values(sections).join('\n\n')
  return { agent: { instructions, sections, tools: [...tools].map((name) => ({ name })) }, messages: value.entries.filter((e) => e.kind !== 'pi.system').flatMap((e) => e.model ?? []) }
}
/** A message's text blocks. */
export const textsOf = (content: unknown) => Array.isArray(content) ? (content as { type: string; text?: string }[]).flatMap((b) => b.type === 'text' ? [b.text!] : []) : [String(content)]
