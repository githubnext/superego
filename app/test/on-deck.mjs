// Screenshots of On deck (run by `test/look.sh <dir> on-deck`): an installed extension's cards in Hamster Farm's
// threads (a proof to land, a decision and a question waiting on you, a stalled lane) and one in another project's, and
// the Artifact Leaderboard health publishes (its audit page, served here, with the still the app took of it:
// showcase/on-deck-setup.mjs): Hamster Farm's page with its deck, a Proof open, then the Decision opened from its line;
// the Artifact, then opened in Browser beside its thread; the sidebar's On deck group; the Questions filter; History
// after one's answered; Seed Garden's page from the group. Light and dark, into $SUPEREGO_SHOWCASE_OUT.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { experiment, openApp, projectPages } from './harness.mjs'

const home = process.env.SUPEREGO_HOME
const farm = process.env.SUPEREGO_SHOWCASE_PROJECT
const garden = join(home, 'seed-garden')
mkdirSync(garden, { recursive: true })

// The audit page Leaderboard health publishes, where its turn says it is.
const audit = join(home, 'audit')
const server = createServer((_, response) => response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(readFileSync(join(audit, 'index.html'))))
const AUDIT = readFileSync(join(audit, 'prompt'), 'utf8')
await new Promise((resolve) => server.listen(Number(readFileSync(join(audit, 'port'), 'utf8')), resolve))

// The cards, by thread title, made when the window first draws them.
const deck = join(home, 'user-extensions', 'deckhand')
mkdirSync(deck, { recursive: true })
writeFileSync(join(deck, 'ui.tsx'), `import { defineUiExtension, type Card } from 'superego/ui'
const now = Date.now()
const min = 60_000
const said = (what: string) => async () => { console.log('deckhand:', what) }
const CARDS: Record<string, Omit<Card, 'key' | 'version'>[]> = {
  'Retry the save sync': [{
    at: now - 6 * min, kind: 'Proof', tone: 'proof', title: 'Saves retry three times before they give up, with the backoff the server asks for',
    face: [
      { type: 'markdown', text: 'The sync now retries a failed save up to **3** times, waiting what \`Retry-After\` says (or 1s, 2s, 4s). A save that still fails is kept and tried again on the next launch.' },
      { type: 'kv', items: [{ label: 'Checks', value: '✓ typecheck · ✓ save-sync tests · ✓ smoke saves' }, { label: 'Diff', value: '+214 −31 · 9 files' }, { label: 'Branch', value: 'retry-the-save-sync' }] },
    ],
    reply: { placeholder: 'Send back with a note…', send: said('sent back') },
    actions: [{ id: 'land', label: 'Land', primary: true, ends: true, run: said('landed') }],
  }],
  'Tune the seed economy': [{
    at: now - 9 * min, kind: 'Decision', tone: 'decision', waits: true, title: 'Where do rare seeds come from: the shop, or only the wheel?',
    face: [{ type: 'markdown', text: 'Today the shop sells every seed. Rare ones there make the wheel pointless; rare ones only on the wheel make them feel earned.' }],
    options: [
      { label: 'Only the wheel', description: 'The shop keeps commons; rares are a reason to spin.' },
      { label: 'Both, rares priced high', description: 'Nothing is out of reach for a saver.' },
      { label: 'The shop, once a week', description: 'A rotating rare in the shop, the rest on the wheel.' },
    ],
    pick: said('picked'), reply: { placeholder: 'Or answer in your own words…', send: said('replied') },
  }],
  'Sprite sheet for the wheel': [{
    at: now - 12 * min, kind: 'Question', tone: 'ask', waits: true, title: 'Which frame rate for the wheel?',
    face: [{ type: 'markdown', text: 'The sheet has 24 frames a turn.' }],
    options: [{ label: '12 fps', description: 'Chunky, like the rest of the farm.' }, { label: '24 fps', description: 'Smooth, every frame.' }],
    pick: said('picked'), reply: { placeholder: 'Or answer in your own words…', send: said('replied') },
  }],
  'Fix the pricing copy': [{
    at: now - 22 * min, kind: 'Stalled', tone: 'problem', title: 'No progress for 22 minutes',
    face: [{ type: 'markdown', text: 'It is in \`pnpm test\`; the last line was 14 minutes ago.' }],
    reply: { placeholder: 'Tell the lane…', send: said('told') },
    actions: [{ id: 'fine', label: 'It’s fine', ends: true, run: said('fine') }],
  }],
  'Water the beds': [{
    at: now - 3 * min, kind: 'Question', tone: 'ask', waits: true, title: 'Water at dawn or at dusk?', face: [],
    options: [{ label: 'Dawn' }, { label: 'Dusk' }], pick: said('picked'),
  }],
}
export default defineUiExtension({
  name: 'deckhand',
  setup(superego) {
    superego.cards(({ thread }) => (CARDS[thread.title] ?? []).map((card, i) => ({ ...card, key: \`\${thread.id}-\${i}\`, version: '1' }) as Card))
  },
})
`)

await openApp({ name: 'on-deck', timeout: 240_000 }, async (t) => {
  const { until, call, run } = t
  await t.resize(1240, 1000)
  // On deck is Project pages': experimental, off until turned on.
  await projectPages(t)
  await experiment(t, 'artifacts', true)
  const action = (id, params) => call('action.run', { id, params })
  const project = await action('project.create', { path: farm, name: 'Hamster Farm', icon: '🐹' })
  const conversation = await call('thread.start', { cwd: farm, title: 'Hamster Farm', noProfile: true })
  await action('project.update', { id: project.id, conversation: conversation.id })
  for (const title of ['Tune the seed economy', 'Retry the save sync', 'Leaderboard health', 'Sprite sheet for the wheel', 'Fix the pricing copy']) {
    await call('thread.start', { cwd: farm, title, noProfile: true, ...(title === 'Tune the seed economy' ? {} : { parent: conversation.id }), ...(title === 'Leaderboard health' ? { prompt: AUDIT } : {}) })
  }
  await action('project.pin', { id: project.id, kind: 'diff' })
  const other = await action('project.create', { path: garden, name: 'Seed Garden', icon: '🌱' })
  await call('thread.start', { cwd: garden, title: 'Water the beds', noProfile: true })

  await run(`document.querySelector('.psb [data-project="${project.id}"]').click()`)
  await until(`document.querySelector('.project-page')?.dataset.project === ${JSON.stringify(project.id)}`, 'the page')
  await until(`document.querySelectorAll('.on-deck .deck-row').length === 4`, 'five cards on deck', 60_000)
  await until(`document.querySelectorAll('.psb-deck .psb-deck-row').length === 2`, 'the sidebar group')
  // The proof, whole: not waiting, so after the two waiting ones; opened from its line.
  await run(`[...document.querySelectorAll('.on-deck .deck-row')].find((r) => r.textContent.includes('Proof')).click()`)
  await until(`document.querySelector('.deck-card .deck-kind')?.textContent === 'Proof'`, 'the proof whole')
  await run(`document.activeElement?.blur()`)
  await t.settled()
  await t.both('on-deck-proof')
  await run(`[...document.querySelectorAll('.on-deck .deck-row')].find((r) => r.textContent.includes('Decision')).click()`)
  await until(`document.querySelector('.deck-card .deck-kind')?.textContent === 'Decision'`, 'the decision whole')
  await t.settled()
  await t.both('on-deck-decision')
  // The artifact: its summary, the still the app took of its page, where it is; Open shows it beside its thread.
  await run(`[...document.querySelectorAll('.on-deck .deck-row')].find((r) => r.textContent.includes('Artifact')).click()`)
  await until(`document.querySelector('.deck-card .deck-kind')?.textContent === 'Artifact' && document.querySelector('.deck-card .blocks-image img')?.complete`, 'the artifact whole, with its still')
  // The whole card in sight: the page scrolled to On deck.
  await run(`document.querySelector('.on-deck').scrollIntoView({ block: 'start' })`)
  await t.settled()
  await t.both('on-deck-artifact')
  await run(`document.querySelector('.deck-card [data-action="open"]').click()`)
  await until(`!document.querySelector('.project-page') && Boolean(document.querySelector('.browser-frame'))`, 'the audit in Browser beside its thread', 30_000)
  await t.settled()
  await t.both('on-deck-artifact-open')
  await run(`document.querySelector('.psb [data-project="${project.id}"]').click()`)
  await until(`document.querySelector('.project-page')?.dataset.project === ${JSON.stringify(project.id)}`, 'the page again')
  await until(`document.querySelectorAll('.on-deck .deck-row').length === 4`, 'the deck again')
  await run(`document.querySelector('.on-deck__filter[data-filter="kind:Question"]').click()`)
  await until(`document.querySelector('.deck-card .deck-kind')?.textContent === 'Question' && !document.querySelector('.on-deck .deck-row')`, 'questions only')
  await t.settled()
  await t.both('on-deck-questions')
  // Answered, then in History.
  await run(`document.querySelector('.deck-card .ask-option').click()`)
  await until(`!document.querySelector('.on-deck__filter[data-filter="kind:Question"]')`, 'answered')
  await run(`document.querySelector('.on-deck__filter[data-filter="history"]').click()`)
  await until(`Boolean(document.querySelector('.deck-card.is-ended'))`, 'History')
  await t.settled()
  await t.both('on-deck-history')
  // The other project, from the sidebar's group.
  await run(`document.querySelector('.psb-deck-row[data-deck="${other.id}"]').click()`)
  await until(`document.querySelector('.project-page')?.dataset.project === ${JSON.stringify(other.id)}`, "the garden's page")
  await t.settled()
  await t.both('on-deck-garden')
  console.log(`on-deck: done in ${process.env.SUPEREGO_SHOWCASE_OUT}`)
})
