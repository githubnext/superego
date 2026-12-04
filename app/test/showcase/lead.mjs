// The lead scene's script (test/lead.mjs, run by `test/look.sh <dir> lead`): a thread on Superego's Lead profile running
// a small piece of work through three lanes, in the showcase project (ledger). Every turn names the thread it's for
// (replay.ts's `thread`: text from that thread's first message), so the lead and its lanes, running at once, each take
// their own. Tool calls run for real: the lanes write and commit in their worktrees, one waits on a question, one is
// still at it (its tests in watch mode), one (the docs) reports, and the lead lands and archives it without a word, and the board shows what the lead's board_plan and board_ask put there, naming the lanes
// by id as lane_start's results gave them (`{{thread:…}}`). `node lead.mjs <turns.jsonl>` writes the replay file.
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const text = (t) => ({ type: 'text', text: t })
const thinking = (t) => ({ type: 'thinking', thinking: t })
let ids = 0
const call = (name, args) => ({ type: 'toolCall', id: `call-${++ids}`, name, arguments: args })
const turn = (thread, content) => ({ thread, content, stopReason: content.some((b) => b.type === 'toolCall') ? 'toolUse' : 'stop' })

/** The threads the scene makes before the lead, so the project has a history; no turns. */
export const EARLIER = ['Fix the date parsing in the importer', 'Add --dry-run to import']
export const LEAD = 'Ship the public site'
/** Its plan's title, which the lead's thread takes once it plans (board_plan): the project's row says what it's on. */
export const PLAN = 'Public site'
/** The user's request: the lead's first message. */
export const REQUEST = 'Let\'s give Ledger a public site: a home page, the docs from the README, and a way to publish it on GitHub Pages. Plain HTML, no framework. Run it through threads; I\'m around for decisions.'

/**
 * The gate the lead asks last, at length (the scene's last part, once its own question is answered): a long Markdown
 * question (bold, code, a list) and three long options, each with a long description, as leads write them.
 */
export const LONG_GATE = {
  about: 'Announce it',
  question: 'Final batch status:\n' +
    '- **`site`**: green (`npm test`, 44 runs incl. the link checker), ready to merge & push (CI deploys to `gh-pages`).\n' +
    '- **`docs`** (on `mbp`, `ae710ff`): rewrote 31 pages from the README, fixed the install line to `npm i ledger`, typecheck/lint/build pass on Node 22 & 26.\n' +
    '- **Security flag:** `marked@4.0.10` is EOL and has an XSS advisory via raw HTML in Markdown (which the docs render for every page); fixes start at `4.0.12` / `5.x`.\n' +
    '- **`publish`**: paused because the live site is on the local branch `deployed-20261119` (`8e4dbf4`, built by hand), whereas `origin/main` is older.\n\n' +
    'How should we announce it?',
  options: [
    {
      label: 'Announce on the blog, Mastodon and the newsletter, & upgrade marked to 4.0.12 first',
      description: 'Merge & deploy the site (CI) + the docs (gh-pages), AND upgrade marked from 4.0.10 to 4.0.12 so no page can inject HTML; retire deployed-20261119 (point the Pages source at gh-pages); announce once the deploy is green everywhere',
    },
    {
      label: 'Also write a release-notes page with a screenshot of every report + announce everywhere',
      description: 'Same as above, PLUS a release-notes page under site/notes/ with a screenshot of each report, linked from the announcement; another lane of about an hour before anything goes out',
    },
    {
      label: 'Announce as-is & stop',
      description: 'Just merge & deploy the site and the docs as they are; skip the marked upgrade for now and post a short note on the blog only, nothing else',
    },
  ],
}

/** Each lane: its title, its brief, and a phrase from the brief its turns are found by. */
export const CHILDREN = {
  home: {
    title: 'Home page and layout',
    key: 'Build the home page',
    prompt: 'Build the home page for Ledger\'s public site in `site/`: plain HTML and one stylesheet, no framework. Ledger reads bank CSV exports and totals them by month; README.md says what it does and how to run it. ' +
      'The docs pages (site/docs/, another thread) will share your stylesheet, so keep it to a header, a main column and a footer. Done means site/index.html and site/style.css committed on your branch; see AGENTS.md for the checks.',
  },
  docs: {
    title: 'Docs from the README',
    key: 'Turn README.md into the docs',
    prompt: 'Turn README.md into the docs pages of Ledger\'s public site: one page a section, in site/docs/, linking site/style.css (the home page thread writes it). Leave the README itself alone. ' +
      'Done means the pages committed on your branch, and anything in the README you found out of date, listed.',
  },
  deploy: {
    title: 'Deploy to GitHub Pages',
    key: 'Set up publishing',
    prompt: 'Set up publishing Ledger\'s public site (site/, being built in other threads) to GitHub Pages. Don\'t push or change the repository\'s settings: commit what\'s needed on your branch and say what the user has to switch on.',
  },
}

/**
 * More lanes at work, started by the scene after its shots (not by the lead): seven live at once, past the board's five
 * tracks, each in a long check. Their titles, and the phrase their turns are found by.
 */
export const MORE = ['Importer: Danske Bank CSVs', 'Importer: Nordea CSVs', 'Monthly report: categories', 'Monthly report: charts', 'Budget alerts'].map((title) => ({ title, prompt: `Work on ${title}; run the checks as you go.` }))

const lead = REQUEST.slice(0, 40)
const { home, docs, deploy } = CHILDREN
const commit = (message) => `git add -A && git -c user.name=Ledger -c user.email=dev@ledger.invalid commit -qm ${JSON.stringify(message)} && git log --oneline -1`

const INDEX = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ledger</title>
<link rel="stylesheet" href="style.css">
<header><a href="./">Ledger</a> <nav><a href="docs/">Docs</a></nav></header>
<main>
  <h1>Your bank exports, totalled by month.</h1>
  <p>Ledger reads the CSV files your bank gives you and tells you where the money went. No account, no cloud.</p>
  <pre><code>node src/cli.mjs import november.csv</code></pre>
</main>
<footer>Ledger is open source.</footer>
`
const STYLE = `:root { font: 17px/1.55 system-ui, sans-serif; color: #1d1d1f; background: #fbfaf7; }
header, main, footer { max-width: 42rem; margin: 0 auto; padding: 1.5rem; }
header { display: flex; justify-content: space-between; font-weight: 600; }
h1 { font-size: 2.2rem; line-height: 1.15; letter-spacing: -0.02em; }
pre { background: #f0eee8; padding: 1rem; border-radius: 6px; overflow-x: auto; }
footer { color: #6e6e73; font-size: 0.85rem; }
`
const PAGES = ['getting-started', 'importing', 'reports']
/** The docs lane's own check: every page links the stylesheet. */
const DOCS_TEST = `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'

test('every docs page links the stylesheet', () => {
  for (const page of readdirSync('site/docs')) assert.match(readFileSync(\`site/docs/\${page}\`, 'utf8'), /href="..\\/style.css"/)
})
`
const docsPages = PAGES.map((page) => `cat > site/docs/${page}.html <<'EOF'
<!doctype html>
<meta charset="utf-8">
<title>Ledger: ${page.replace('-', ' ')}</title>
<link rel="stylesheet" href="../style.css">
<main><h1>${page.replace('-', ' ')}</h1></main>
EOF`).join('\n')

export const turns = [
  // ── The lead: the request, three lanes, the board ─────────────────────────────────────────────────────────────
  turn(lead, [
    thinking('Three parts that don\'t touch each other\'s files: the home page and its stylesheet, the docs pages (which only link the stylesheet), and the publishing setup. One wave, three lanes, each in a worktree. A review pass once they land.'),
    text('Three lanes that don\'t overlap: the home page, the docs, and publishing. Each in a worktree of its own.'),
    call('lane_start', { title: home.title, prompt: home.prompt, worktree: true }),
  ]),
  turn(lead, [call('lane_start', { title: docs.title, prompt: docs.prompt, worktree: true })]),
  turn(lead, [call('lane_start', { title: deploy.title, prompt: deploy.prompt, worktree: true })]),
  turn(lead, [
    call('board_plan', {
      title: PLAN,
      summary: 'Wave 1 is building the home page, the docs and publishing; a review pass once they land, then it goes live once you say where.',
      waves: [
        { title: 'Groundwork', lanes: [{ ref: 'Importer: dates and --dry-run', landed: { sha: '4e1c0a97' } }] },
        { title: 'Build', lanes: [home, docs, deploy].map((c) => `{{thread:${c.title}}}`) },
        { title: 'Review', lanes: ['Review pass: links, copy, phones'] },
        { title: 'Ship', lanes: [{ ref: 'Go live', kind: 'gate' }, { ref: 'Announce it', kind: 'gate', after: ['Go live'] }] },
      ],
    }),
    call('board_ask', {
      question: 'Where should the site live?',
      options: [
        { label: 'ledger.dev', description: 'Our own domain: a DNS record to add' },
        { label: 'The GitHub Pages address', description: 'Nothing to set up; can move later' },
      ],
      about: ['Go live'],
    }),
    call('pane_open', { kind: 'lead-board' }),
  ]),
  turn(lead, [text('All three are running. The board has the plan, and one question for you when you have a moment: where the site lives.')]),
  // The docs' report, alone: landed and archived without a word (its report and proof stay on the board), a line in
  // the thread.
  turn(lead, [call('lane_land', { thread: `{{thread:${docs.title}}}` })]),
  turn(lead, [call('lane_archive', { thread: `{{thread:${docs.title}}}` })]),
  turn(lead, []),
  // Deploy's question: on the board already; the docs' finding is the user's to decide.
  turn(lead, [
    text('**Deploy to GitHub Pages** asks how to publish: it\'s on the board with the domain question.'),
    call('ask_user', {
      question: 'The docs landed. Their report says the README installs with `npm i ledger-cli`, but the package is `ledger`. Fix the README as well, or leave it?',
      options: [{ label: 'Fix both', description: 'The README too, in a small lane' }, { label: 'Leave the README' }],
    }),
  ]),
  // Answered (the scene's last part): the gate asked at length.
  turn(lead, [
    text('Fixing the README in a small lane.'),
    call('board_ask', { question: LONG_GATE.question, options: LONG_GATE.options, about: [LONG_GATE.about] }),
  ]),
  turn(lead, [text('One more on the board when you have a moment: how we announce it.')]),

  // ── Home page: writes and commits, then still at it ──────────────────────────────────────────────────────────────
  turn(home.key, [
    text('Writing the page and its stylesheet.'),
    call('bash', { command: `mkdir -p site && cat > site/index.html <<'EOF'\n${INDEX}EOF\ncat > site/style.css <<'EOF'\n${STYLE}EOF\n${commit('Site: the home page and its stylesheet')}` }),
  ]),
  // Still working when the window's shot: its tests in watch mode, which never end (the scene ends them), a Test on
  // the board.
  turn(home.key, [
    text('Keeping the tests running while I check it at a phone\'s width.'),
    call('bash', { command: 'npm test -- --watch' }),
  ]),

  // ── Docs: done ───────────────────────────────────────────────────────────────────────────────────────────────────
  turn(docs.key, [
    call('bash', { command: `mkdir -p site/docs test\n${docsPages}\ncat > test/docs.test.mjs <<'EOF'\n${DOCS_TEST}EOF\n${commit('Site: the docs, a page a README section')}` }),
  ]),
  // Its proof: its check, after its last change.
  turn(docs.key, [call('bash', { command: 'node --test test/docs.test.mjs' })]),
  turn(docs.key, [text(`Docs are in \`site/docs/\`: **Getting started**, **Importing** and **Reports**, one page each from the README's sections, linking the home page's stylesheet. Committed on my branch; \`node --test test/docs.test.mjs\` checks every page links it.

Worth knowing:
- The README's install line says \`npm i ledger-cli\`; the package is \`ledger\`. I left the README alone.
- The pages link \`site/style.css\`, which comes with the home page's lane.`)]),

  // ── Deploy: a question for the user, after the docs (so the lead hears them in that order) ───────────────────────────
  // Long enough that the docs report alone first (Thread reports sends reports 5s apart as one).
  turn(deploy.key, [call('bash', { command: 'sleep 12; ls -a && git log --oneline -3' })]),
  turn(deploy.key, [
    text('Two ways to publish, and it\'s your call which.'),
    call('ask_user', {
      question: 'Publish with a GitHub Actions workflow on every push to main, or from a gh-pages branch pushed by hand at release?',
      options: [{ label: 'Actions workflow', description: 'Live minutes after a merge' }, { label: 'gh-pages branch', description: 'Only when we release' }],
    }),
  ]),

  // ── More lanes at work: each in a check that outlasts the scene ──────────────────────────────────────────────────────
  ...MORE.map(({ prompt }) => turn(prompt.slice(0, 30), [call('bash', { command: 'sleep 600' })])),
]

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  writeFileSync(process.argv[2], turns.map(({ thread, ...message }) => JSON.stringify({ at: 0, provider: 'showcase', model: 'showcase', thread, message: { role: 'assistant', ...message } })).join('\n') + '\n')
}
