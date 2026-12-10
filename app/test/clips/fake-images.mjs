// OpenAI's Images API stood in for in the daemon, for clips that make images (no model asked, nothing spent): loaded
// into it by NODE_OPTIONS (`--import`, set by clip.mjs's `images` option), it answers each image asked of
// api.openai.com/v1/images with one of the clip's pictures (`$CLIP_PICTURES`, JSON: `{ file, words, gate? }`, `file`
// under fixtures/), the last whose `words` its prompt has (the first if none), once the clip opens its `gate` (in
// `$CLIP_GATES`), at once if it has none. Everything else goes to the real fetch: the processes the daemon starts take
// it too, and nothing else of theirs changes.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.env.CLIP_IMAGES
const gates = process.env.CLIP_GATES
const pictures = JSON.parse(process.env.CLIP_PICTURES ?? '[]')
const real = globalThis.fetch
if (dir && gates && pictures.length && real) {
  globalThis.fetch = async (input, init) => {
    const url = String(input?.url ?? input)
    if (!url.startsWith('https://api.openai.com/v1/images/')) return real(input, init)
    // Made from a prompt alone (JSON), or from pictures too (a form: an edit).
    const prompt = String((init?.body instanceof FormData ? init.body.get('prompt') : JSON.parse(typeof init?.body === 'string' ? init.body : '{}').prompt) ?? '').toLowerCase()
    // The most particular words last: an edit's prompt names the picture it starts from too.
    const picture = pictures.findLast((p) => prompt.includes(p.words.toLowerCase())) ?? pictures[0]
    while (picture.gate && !existsSync(join(gates, picture.gate))) {
      if (init?.signal?.aborted) throw init.signal.reason
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    const b64_json = readFileSync(join(dir, picture.file)).toString('base64')
    return new Response(JSON.stringify({ data: [{ b64_json }] }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
}
