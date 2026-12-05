// The lead scene's script (test/lead.mjs, run by `test/look.sh <dir> lead`): a thread on Superego's Lead profile running
// a small piece of work through three lanes, in the showcase project (hamster-farm). Every turn names the thread it's for
// (replay.ts's `thread`: text from that thread's first message), so the lead and its lanes, running at once, each take
// their own. Tool calls run for real: the lanes write and commit in their worktrees, one waits on a question, one is
// still at it (its tests in watch mode), one (publishing) reports, and the lead lands and archives it without a word, and the board shows what the lead's board_plan and board_ask put there, naming the lanes
// by id as lane_start's results gave them (`{{thread:…}}`). `node lead.mjs <turns.jsonl>` writes the replay file.
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const text = (t) => ({ type: 'text', text: t })
const thinking = (t) => ({ type: 'thinking', thinking: t })
let ids = 0
const call = (name, args) => ({ type: 'toolCall', id: `call-${++ids}`, name, arguments: args })
const turn = (thread, content) => ({ thread, content, stopReason: content.some((b) => b.type === 'toolCall') ? 'toolUse' : 'stop' })

/** The threads the scene makes before the lead, so the project has a history; no turns. */
export const EARLIER = ['Fix the offline earnings', 'Add --fast to the simulator']
export const LEAD = 'Ship Hamster Farm'
/** Its plan's title, which the lead's thread takes once it plans (board_plan): the project's row says what it's on. */
export const PLAN = 'Hamster Farm 1.0'
/** The user's request: the lead's first message. */
export const REQUEST = 'Let\'s get Hamster Farm out: a seed shop, breeding, and publish it on itch.io. Plain HTML and canvas, no framework. Run it through threads; I\'m around for decisions.'

/**
 * The gate the lead asks last, at length (the scene's last part, once its own question is answered): a long Markdown
 * question (bold, code, a list) and three long options, each with a long description, as leads write them.
 */
export const LONG_GATE = {
  about: 'Announce it',
  question: 'Final batch status:\n' +
    '- **`shop`**: green (`npm test`, 44 runs incl. the price table), ready to merge & push (CI uploads to itch.io with `butler`).\n' +
    '- **`breeding`** (on `mbp`, `ae710ff`): litters wait for room, a full cage asks the player, 31 tests added, lint/build pass on Node 22 & 26.\n' +
    '- **Save flag:** saves from the beta (`version: 0`) don\'t load, so about 40 players on the itch.io beta would start their farms over; a migration is ~20 lines.\n' +
    '- **`publish`**: paused because the itch.io page still serves the beta build `0.3.1` (`8e4dbf4`, uploaded by hand), whereas `origin/main` is older.\n\n' +
    'How should we announce it?',
  options: [
    {
      label: 'Announce on the devlog, Mastodon and the newsletter, & migrate beta saves first',
      description: 'Merge & upload the shop and breeding (CI, butler), AND migrate version-0 saves so beta players keep their farms; retire the hand-uploaded 0.3.1 build (point the itch.io channel at CI\'s); announce once the upload is live everywhere',
    },
    {
      label: 'Also make a trailer GIF of a day on the farm + announce everywhere',
      description: 'Same as above, PLUS a 20-second GIF of a whole day on the farm (the simulator\'s --fast run, drawn) for the itch.io page, linked from the announcement; another lane of about an hour before anything goes out',
    },
    {
      label: 'Announce as-is & stop',
      description: 'Just merge & upload the shop and breeding as they are; skip the save migration for now and post a short devlog entry on itch.io only, nothing else',
    },
  ],
}

/** Each lane: its title, its brief, and a phrase from the brief its turns are found by. */
export const CHILDREN = {
  shop: {
    title: 'Seed shop',
    key: 'Build the seed shop',
    prompt: 'Build the seed shop for Hamster Farm: index.html with the farm\'s canvas, the seed count and a shop beside it, and src/shop.mjs with the prices and buying. Plain HTML, canvas and ES modules, no framework. README.md says how the game works. ' +
      'Breeding (another thread) adds hamsters to cages, so the shop only takes seeds and hands things over. Done means index.html, style.css and src/shop.mjs committed on your branch; see AGENTS.md for the checks.',
  },
  publish: {
    title: 'Publish to itch.io',
    key: 'Set up publishing',
    prompt: 'Set up publishing Hamster Farm to itch.io as an HTML game: a script that zips the game with index.html at the top and uploads it with butler. Don\'t upload anything or change the itch.io page: commit what\'s needed on your branch and say what the user has to set up. ' +
      'Done means the script committed on your branch, and anything in the README you found out of date, listed.',
  },
  breeding: {
    title: 'Breeding',
    key: 'Make hamsters breed',
    prompt: 'Make hamsters breed in Hamster Farm: two hamsters in a cage with room have a litter now and then. src/wheel.mjs and save.json show how the farm is kept. Ask me before deciding what a full cage does.',
  },
}

/**
 * More lanes at work, started by the scene after its shots (not by the lead): seven live at once, past the board's five
 * tracks, each in a long check. Their titles, and the phrase their turns are found by.
 */
export const MORE = ['Shop: wheel prices', 'Shop: food and treats', 'Breeding: litters', 'Cages: decorations', 'Achievements'].map((title) => ({ title, prompt: `Work on ${title}; run the checks as you go.` }))

const lead = REQUEST.slice(0, 40)
const { shop, publish, breeding } = CHILDREN
const commit = (message) => `git add -A && git -c user.name='Hamster Farm' -c user.email=dev@hamsterfarm.invalid commit -qm ${JSON.stringify(message)} && git log --oneline -1`

const INDEX = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hamster Farm</title>
<link rel="stylesheet" href="style.css">
<header><b>Hamster Farm</b> <output id="seeds">120 seeds</output></header>
<main>
  <canvas id="farm" width="640" height="360"></canvas>
  <section id="shop">
    <h2>Seed shop</h2>
    <button data-buy="food">Food · 20</button>
    <button data-buy="wheel">Silver wheel · 400</button>
    <button data-buy="hamster">Hamster · 250</button>
  </section>
</main>
<script type="module" src="src/game.mjs"></script>
`
const STYLE = `:root { font: 17px/1.55 system-ui, sans-serif; color: #3b2f2a; background: #fdf6ec; }
header, main { max-width: 56rem; margin: 0 auto; padding: 1.5rem; }
header { display: flex; justify-content: space-between; font-weight: 600; }
main { display: grid; grid-template-columns: 1fr 14rem; gap: 1.5rem; }
canvas { width: 100%; background: #f3e4cc; border-radius: 12px; }
#shop button { display: block; width: 100%; margin: 0.5rem 0; padding: 0.6rem; border-radius: 8px; }
`
const SHOP = `// The seed shop: what things cost, and buying them with the seeds in the bowl.
export const PRICES = { food: 20, wheel: 400, hamster: 250 }

/** Takes the price out of the bowl and says whether it could. */
export function buy(farm, item) {
  const price = PRICES[item]
  if (farm.seeds < price) return false
  farm.seeds -= price
  return true
}
`
const PUBLISH = `#!/bin/sh
# Zips the game with index.html at the top, as itch.io wants an HTML game, and uploads it with butler.
set -e
rm -rf dist && mkdir -p dist
zip -qr dist/hamster-farm.zip index.html style.css src
butler push dist/hamster-farm.zip "\${ITCH_USER:?}/hamster-farm:html5"
`
/** The publish lane's own check: the zip has index.html at its top, as itch.io wants. */
const PUBLISH_TEST = `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('the zip has index.html at its top', () => {
  assert.match(readFileSync('scripts/publish.sh', 'utf8'), /zip -qr dist\\/hamster-farm.zip index.html /)
})
`

export const turns = [
  // ── The lead: the request, three lanes, the board ─────────────────────────────────────────────────────────────
  turn(lead, [
    thinking('Three parts that don\'t touch each other\'s files: the shop and the page around it, breeding (the farm\'s cages, not the page), and the publishing script. One wave, three lanes, each in a worktree. A review pass once they land.'),
    text('Three lanes that don\'t overlap: the seed shop, breeding, and publishing. Each in a worktree of its own.'),
    call('lane_start', { title: shop.title, prompt: shop.prompt, worktree: true }),
  ]),
  turn(lead, [call('lane_start', { title: publish.title, prompt: publish.prompt, worktree: true })]),
  turn(lead, [call('lane_start', { title: breeding.title, prompt: breeding.prompt, worktree: true })]),
  turn(lead, [
    call('board_plan', {
      title: PLAN,
      summary: 'Wave 1 is building the seed shop, breeding and publishing; a review pass once they land, then it goes live once you say where.',
      waves: [
        { title: 'Groundwork', lanes: [{ ref: 'Offline seeds and --fast', landed: { sha: '4e1c0a97' } }] },
        { title: 'Build', lanes: [shop, publish, breeding].map((c) => `{{thread:${c.title}}}`) },
        { title: 'Review', lanes: ['Review pass: balance, copy, phones'] },
        { title: 'Ship', lanes: [{ ref: 'Go live', kind: 'gate' }, { ref: 'Announce it', kind: 'gate', after: ['Go live'] }] },
      ],
    }),
    call('board_ask', {
      question: 'Where should it live?',
      options: [
        { label: 'An itch.io page', description: 'Where idle-game players look, with a devlog' },
        { label: 'GitHub Pages', description: 'Nothing to set up; can move later' },
      ],
      about: ['Go live'],
    }),
    call('pane_open', { kind: 'lead-board' }),
  ]),
  turn(lead, [text('All three are running. [The board](pane:lead-board) has the plan, and one question for you when you have a moment: where the game lives.')]),
  // Publishing's report, alone: landed and archived without a word (its report and proof stay on the board), a line
  // in the thread.
  turn(lead, [call('lane_land', { thread: `{{thread:${publish.title}}}` })]),
  turn(lead, [call('lane_archive', { thread: `{{thread:${publish.title}}}` })]),
  turn(lead, []),
  // Breeding's question: on the board already; publishing's finding is the user's to decide.
  turn(lead, [
    text('**Breeding** asks what a full cage does: it\'s on the board with where the game lives.'),
    call('ask_user', {
      question: 'Publishing landed. Its report says the README tells you how to run the simulator, but not how to play the game. Fix the README as well, or leave it?',
      options: [{ label: 'Fix both', description: 'The README too, in a small lane' }, { label: 'Leave the README' }],
    }),
  ]),
  // Answered (the scene's last part): the gate asked at length.
  turn(lead, [
    text('Fixing the README in a small lane.'),
    call('board_ask', { question: LONG_GATE.question, options: LONG_GATE.options, about: [LONG_GATE.about] }),
  ]),
  turn(lead, [text('One more on the board when you have a moment: how we announce it.')]),

  // ── Seed shop: writes and commits, then still at it ──────────────────────────────────────────────────────────────
  turn(shop.key, [
    text('Writing the page, its stylesheet and the shop.'),
    call('bash', { command: `mkdir -p src && cat > index.html <<'EOF'\n${INDEX}EOF\ncat > style.css <<'EOF'\n${STYLE}EOF\ncat > src/shop.mjs <<'EOF'\n${SHOP}EOF\n${commit('Seed shop: the page and its prices')}` }),
  ]),
  // Still working when the window's shot: its tests in watch mode, which never end (the scene ends them), a Test on
  // the board.
  turn(shop.key, [
    text('Keeping the tests running while I check the shop at a phone\'s width.'),
    call('bash', { command: 'npm test -- --watch' }),
  ]),

  // ── Publish: done ────────────────────────────────────────────────────────────────────────────────────────────────
  turn(publish.key, [
    call('bash', { command: `mkdir -p scripts test && cat > scripts/publish.sh <<'EOF'\n${PUBLISH}EOF\nchmod +x scripts/publish.sh\ncat > test/publish.test.mjs <<'EOF'\n${PUBLISH_TEST}EOF\n${commit('Publish to itch.io: zip the game and push it with butler')}` }),
  ]),
  // Its proof: its check, after its last change.
  turn(publish.key, [call('bash', { command: 'node --test test/publish.test.mjs' })]),
  turn(publish.key, [text(`Publishing is in \`scripts/publish.sh\`: it zips \`index.html\`, \`style.css\` and \`src/\` with the page at the top, as itch.io wants an HTML game, and pushes it to the \`html5\` channel with **butler**. Committed on my branch; \`node --test test/publish.test.mjs\` checks the zip's layout.

Worth knowing:
- The README says how to run the simulator, not how to play. I left the README alone.
- To set up: an itch.io project of kind **HTML**, and \`butler login\` once.`)]),

  // ── Breeding: a question for the user, after publishing's report (so the lead hears them in that order) ──────────────
  // Long enough that publishing reports alone first (Thread reports sends reports 5s apart as one).
  turn(breeding.key, [call('bash', { command: 'sleep 12; ls -a && git log --oneline -3' })]),
  turn(breeding.key, [
    text('Litters work in a cage with room. A full one is your call.'),
    call('ask_user', {
      question: 'A full cage: overflow into a new cage, or ask the player?',
      options: [{ label: 'A new cage', description: 'Free, and the litter just appears' }, { label: 'Ask the player', description: 'Buy a cage, or skip this litter' }],
    }),
  ]),

  // ── More lanes at work: each in a check that outlasts the scene ──────────────────────────────────────────────────────
  ...MORE.map(({ prompt }) => turn(prompt.slice(0, 30), [call('bash', { command: 'sleep 600' })])),
]

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  writeFileSync(process.argv[2], turns.map(({ thread, ...message }) => JSON.stringify({ at: 0, provider: 'showcase', model: 'showcase', thread, message: { role: 'assistant', ...message } })).join('\n') + '\n')
}
