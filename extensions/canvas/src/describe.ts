// The canvas in words, for the agent (canvas_read): each round, its prompt, cards and frames, then the marks.
import { failure, isCapturing, isRunning } from './model.ts'
import { describeMark, pending, type Canvas, type Frame, type PromptNode } from './shared.ts'

/** A prompt in words, for the agent: what it says, from what, how, and how its last run went. */
function describePrompt(p: PromptNode, hasQuality: (model: string) => boolean): string {
  const said = p.text ? JSON.stringify(p.text) : '(its words not kept)'
  const how = p.variants?.length ? `${p.variants.length} variants: ${p.variants.map((v) => JSON.stringify(v.label || v.prompt)).join(', ')}`
    : `${p.n} image${p.n === 1 ? '' : 's'}${p.n > 1 ? `, ${p.mode === 'alternatives' ? 'alternatives (as written)' : 'variants (fanned out)'}` : ''}`
  const error = failure(p)
  const state = isRunning(p) ? ', making images' : error ? `, last run: ${error}` : ''
  const by = p.model ? `, ${p.model}` : ''
  const quality = !p.model || hasQuality(p.model) ? `, ${p.quality}` : ''
  return `Prompt ${p.id}: ${said}${p.inputs.length ? ` from ${p.inputs.join(', ')}` : ''}, ${how}, ${p.size.width}x${p.size.height}${quality}${by}${state}`
}

/** A frame in words, for the agent: what kind it is, its size, and its current state. */
function describeFrame(f: Frame): string {
  const size = `${f.viewport.width}x${f.viewport.height}`
  const [making, failed, what] = f.added
    ? ['adding', 'not added', `image the user added ${JSON.stringify(f.label)} ${size}`]
    : f.kind === 'image'
    ? ['making', 'not made', `image ${JSON.stringify(f.prompt ?? '')}${f.inputs?.length ? ` from ${f.inputs.join(', ')}` : ''} ${size}`]
    : ['capturing', 'not captured', `${JSON.stringify(f.label)} ${f.url} ${size} ${f.scheme}`]
  const error = failure(f)
  const state = isCapturing(f) ? making : error ? `${failed}: ${error}` : f.snapshot ? 'picture' : 'no picture'
  return `- ${f.id} ${f.letter} ${what}, ${state}${f.pick ? `, ${f.pick}` : ''}`
}

/**
 * The canvas in words, for the agent. `hasQuality`: whether a model has qualities (a prompt's is said only where it does);
 * `models`: the image models set up, said at the end.
 */
export function describeCanvas(canvas: Canvas, { hasQuality = () => true, models }: { hasQuality?: (model: string) => boolean; models?: string } = {}): string {
  if (!canvas.rounds.length) return ['The canvas is empty. Start it with canvas_add (a brief, then a round with frames of pages) or canvas_generate (images from a prompt).', ...(models ? ['', models] : [])].join('\n')
  const out: string[] = [`Canvas: ${canvas.title || '(untitled)'}`]
  for (const round of canvas.rounds) {
    out.push('', round.n ? `Round ${round.n}: ${round.kind}` : 'Brief')
    if (round.ask) out.push(`Ask: ${round.ask}`)
    if (round.from?.length && !round.prompt) out.push(`Builds on: ${round.from.join(', ')}`)
    if (round.prompt) out.push(describePrompt(round.prompt, hasQuality))
    for (const card of round.cards) out.push(`Card ${card.id}: ${card.text.replace(/\n+/g, ' / ')}`)
    for (const f of round.frames) out.push(describeFrame(f))
  }
  if (canvas.marks.length) {
    out.push('', 'Marks:')
    for (const m of canvas.marks) out.push(`- ${m.id} [${m.status}] ${describeMark(canvas, m)}${m.note ? ` → ${m.note}` : ''}`)
  }
  const waiting = pending(canvas).length
  if (waiting) out.push('', `${waiting} not sent yet.`)
  if (models) out.push('', models)
  return out.join('\n')
}
