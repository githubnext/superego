// Clip 2's turns: the quick model asked for three directions for "poster for a jazz night" (Canvas's variants), each
// naming what fake-images.mjs draws it from (`words`).
import { side, text } from './turns.mjs'

export const PROMPT = 'poster for a jazz night'

export const turns = [
  side(`Request: ${PROMPT}`, [text(JSON.stringify([
    { label: 'Midnight blue', prompt: 'A jazz night poster in midnight blue: a saxophone against a golden moon, bold modern type, "JAZZ NIGHT".' },
    { label: 'Retro stripes', prompt: 'A retro jazz night poster: warm stripes and overlapping circles, an italic serif "Jazz night", a line for the band.' },
    { label: 'Art deco', prompt: 'An art deco jazz night poster, black and gold: a radiating sunburst, thin double frame, high-contrast serif type.' },
  ]))]),
]
