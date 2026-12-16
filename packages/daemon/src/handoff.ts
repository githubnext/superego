// Starting a fresh thread from one that can't go on (`thread.handoff`): its request grew too large for its provider,
// say. The new thread starts with a handoff: what the old one was doing, decided and left open, written by its model
// from a plain-text transcript of what it saw (images named, long tool output cut), small enough for any provider.
import type { Message } from '@earendil-works/pi-ai'
import type { EntryRecord } from '@earendil-works/pi-durable'
import { MESSAGE_ENTRY, NOTE_ENTRY } from '@superegotools/protocol'
import { imageName } from './request-budget.ts'

/** How much of the transcript the handoff is written from, newest kept: about 40k tokens. */
const TRANSCRIPT_CHARS = 160_000
/** How much of a tool call's arguments, and of its result, the transcript keeps. */
const ARGS_CHARS = 400
const RESULT_CHARS = 1200
/** How much of the transcript goes in the handoff itself, when no summary could be written. */
const FALLBACK_CHARS = 24_000
/** How much conversation text an editable sibling handoff draft keeps by default. */
const SIBLING_HANDOFF_CHARS = 8_000
/** Maximum touched file paths listed in a sibling handoff draft. */
const SIBLING_FILES_MAX = 15
const ATTACHMENT_TAG = /^<attachment name="[^"]*" type="([^"]*)" path="[^"]*"/

/** What the model is told to write. */
export const HANDOFF_PROMPT = [
  'You write handoff notes. The transcript below is of an agent\'s conversation with its user, which can\'t go on:',
  'it grew too large for its model. A fresh agent continues the work in the same folder from your note alone.',
  '',
  'Write the note in Markdown, with these sections:',
  '## Goal: what the user wants, in their terms.',
  '## Done: what was built or found, with the files and paths involved.',
  '## Decisions: choices made and why, and what the user asked for or ruled out.',
  '## Open: what was in progress or left to do, the last request first, and anything unanswered.',
  '',
  'Be specific (names, paths, commands, numbers); leave out chatter. Don\'t address the user.',
].join('\n')

const clip = (text: string, max: number) => text.length <= max ? text : `${text.slice(0, max)}… (${(text.length - max).toLocaleString('en')} more characters)`
const words = (content: Message['content'], messages: readonly Message[], index: number) => typeof content === 'string' ? content
  : content.map((block) => block.type === 'text' ? block.text : block.type === 'image' ? `[image: ${imageName(messages, index)}]` : '').filter(Boolean).join('\n')

/** A conversation as plain text, for its handoff to be written from: its newest `max` characters. */
export function transcriptOf(messages: readonly Message[], max = TRANSCRIPT_CHARS) {
  const lines: string[] = []
  messages.forEach((message, index) => {
    if (message.role === 'user') lines.push(`USER:\n${words(message.content, messages, index)}`)
    else if (message.role === 'toolResult') lines.push(`RESULT (${message.toolName})${message.isError ? ' error' : ''}:\n${clip(words(message.content, messages, index), RESULT_CHARS)}`)
    else if (message.role === 'assistant') {
      for (const block of message.content) {
        if (block.type === 'text' && block.text.trim()) lines.push(`AGENT:\n${block.text}`)
        else if (block.type === 'toolCall') lines.push(`CALL ${block.name} ${clip(JSON.stringify(block.arguments), ARGS_CHARS)}`)
      }
    }
  })
  const text = lines.join('\n\n')
  return text.length <= max ? text : `(earlier part left out)\n\n${text.slice(-max)}`
}

/**
 * The first message of the thread that continues `from` (a link to it): the handoff its model wrote, or, when none
 * could be written (`failed`, why), the end of its transcript.
 */
export function handoffMessage(from: string, handoff: { summary: string } | { failed: string; transcript: string }) {
  const intro = `This thread continues ${from}, which grew too large for its model to go on. Carry on from where it left off: what's open first.`
  if ('summary' in handoff) return `${intro}\n\n${handoff.summary.trim()}`
  const tail = handoff.transcript.length <= FALLBACK_CHARS ? handoff.transcript : `(earlier part left out)\n\n${handoff.transcript.slice(-FALLBACK_CHARS)}`
  return `${intro}\n\nIts handoff couldn't be written (${handoff.failed}), so here's the end of its transcript instead:\n\n<transcript>\n${tail}\n</transcript>`
}

/**
 * Build a deterministic, editable plain-text handoff draft from committed transcript entries.
 * Never calls a model, never copies attachment contents or images, and strips agent-only trailing context blocks.
 */
export function buildSiblingHandoff(
  entries: readonly Pick<EntryRecord, 'id' | 'kind' | 'data' | 'model'>[],
  source: { title: string; runtime: string; at?: number },
  maxChars = SIBLING_HANDOFF_CHARS,
): { prompt: string; omitted: { attachments: number; images: number; truncated: boolean } } {
  const turns: string[] = []
  const files = new Set<string>()
  const omitted = { attachments: 0, images: 0, truncated: false }

  for (const entry of entries) {
    if (entry.kind === NOTE_ENTRY) continue
    const contextCount = entry.kind === MESSAGE_ENTRY
      ? Math.max(0, Number((entry.data as { context?: number } | undefined)?.context ?? 0))
      : 0
    for (const message of (entry.model ?? []) as Message[]) {
      if (message.role === 'user') {
        if (typeof message.content === 'string') {
          if (ATTACHMENT_TAG.test(message.content)) {
            omitted.attachments++
          } else if (message.content.trim()) {
            turns.push(`User:\n${message.content.trim()}`)
          }
          continue
        }
        const visible = contextCount > 0
          ? message.content.slice(0, Math.max(0, message.content.length - contextCount))
          : message.content
        const parts: string[] = []
        for (let i = 0; i < visible.length; i++) {
          const block = visible[i]!
          if (block.type === 'image') {
            omitted.images++
          } else if (block.type === 'text') {
            const match = ATTACHMENT_TAG.exec(block.text)
            if (match) {
              const next = visible[i + 1]
              // `contentOf` pairs each image attachment tag with its inline image block; count it once as an image.
              if (match[1]!.startsWith('image/') && next?.type === 'image') {
                omitted.images++
                i++
              } else {
                omitted.attachments++
              }
            } else if (block.text.trim()) {
              parts.push(block.text.trim())
            }
          }
        }
        if (parts.length) turns.push(`User:\n${parts.join('\n')}`)
      } else if (message.role === 'assistant') {
        const parts: string[] = []
        for (const block of message.content) {
          if (block.type === 'text' && block.text.trim()) parts.push(block.text.trim())
          else if (block.type === 'toolCall' && (block.name === 'write' || block.name === 'edit')) {
            const path = block.arguments?.path
            if (typeof path === 'string' && path.trim()) files.add(path.trim())
          }
        }
        if (parts.length) turns.push(`Assistant:\n${parts.join('\n')}`)
      }
    }
  }

  const kept: string[] = []
  let used = 0
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]!
    const sep = kept.length ? 2 : 0
    if (used + sep + turn.length <= maxChars) {
      kept.unshift(turn)
      used += sep + turn.length
    } else {
      omitted.truncated = true
      if (!kept.length && maxChars > 0) {
        kept.unshift(clip(turn, maxChars))
      }
      break
    }
  }

  const intro = source.at !== undefined
    ? `Continuing from an earlier point in "${source.title}" (previously on ${source.runtime}).`
    : `Continuing from "${source.title}" (previously on ${source.runtime}).`

  const sections: string[] = [intro]
  if (files.size > 0) {
    const listed = [...files].slice(0, SIBLING_FILES_MAX)
    const more = files.size > SIBLING_FILES_MAX ? `\n- (${files.size - SIBLING_FILES_MAX} more files)` : ''
    sections.push(`## Files touched\n${listed.map((f) => `- ${f}`).join('\n')}${more}`)
  }
  if (kept.length > 0) {
    const prefix = omitted.truncated ? '(earlier messages omitted)\n\n' : ''
    sections.push(`## Context\n\n${prefix}${kept.join('\n\n')}`)
  }
  sections.push('## Next steps\n')

  return { prompt: sections.join('\n\n'), omitted }
}
