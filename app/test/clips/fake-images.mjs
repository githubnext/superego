// OpenAI's Images API stood in for in the daemon, for clips that make images (no model asked, nothing spent): loaded
// into it by NODE_OPTIONS (`--import`, set by clip.mjs's `images` option), it answers each image asked of
// api.openai.com/v1/images with a picture of `$CLIP_IMAGES` (fixtures/), the one whose `words` its prompt has, once the
// clip opens that picture's gate (`image-<n>`, in `$CLIP_GATES`). Everything else goes to the real fetch: the processes
// the daemon starts take it too, and nothing else of theirs changes.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Each picture, by what its prompt says (harbor's variants turn writes them so), and its gate. */
export const PICTURES = [
  { file: 'jazz-1.jpg', words: 'midnight blue', gate: 'image-1' },
  { file: 'jazz-2.jpg', words: 'retro', gate: 'image-2' },
  { file: 'jazz-3.jpg', words: 'art deco', gate: 'image-3' },
  { file: 'jazz-4.jpg', words: 'emerald', gate: 'image-4' },
  { file: 'jazz-5.jpg', words: 'burgundy', gate: 'image-5' },
]

const dir = process.env.CLIP_IMAGES
const gates = process.env.CLIP_GATES
const real = globalThis.fetch
if (dir && gates && real) {
  globalThis.fetch = async (input, init) => {
    const url = String(input?.url ?? input)
    if (!url.startsWith('https://api.openai.com/v1/images/')) return real(input, init)
    // Made from a prompt alone (JSON), or from pictures too (a form: an edit).
    const prompt = String((init?.body instanceof FormData ? init.body.get('prompt') : JSON.parse(typeof init?.body === 'string' ? init.body : '{}').prompt) ?? '')
    // The words it's made by, the most particular first (an edit's prompt names the picture it starts from too).
    const picture = [...PICTURES].reverse().find((p) => prompt.toLowerCase().includes(p.words)) ?? PICTURES[0]
    while (!existsSync(join(gates, picture.gate))) {
      if (init?.signal?.aborted) throw init.signal.reason
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    const b64_json = readFileSync(join(dir, picture.file)).toString('base64')
    return new Response(JSON.stringify({ data: [{ b64_json }] }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
}
