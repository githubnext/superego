// Before the app starts, for test/on-deck.mjs: `node on-deck-setup.mjs <home> <turns.jsonl>`. The leaderboard audit (an
// HTML page in <home>/audit, served by on-deck.mjs on the port in <home>/audit/port), and the turns Leaderboard health
// replays to its prompt (<home>/audit/prompt): it publishes the page as an artifact (publish_artifact, whose still the
// app takes), then says so.
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'

const [home, out] = process.argv.slice(2)
const PROMPT = "Audit the leaderboard's queries and write up what you find."

// A port free now, for the page's server once the app is up.
const port = await new Promise((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
const dir = join(home, 'audit')
mkdirSync(dir, { recursive: true })
writeFileSync(join(dir, 'port'), String(port))
writeFileSync(join(dir, 'prompt'), PROMPT)
writeFileSync(join(dir, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"><title>Leaderboard audit</title><style>
body { font: 15px/1.5 -apple-system, system-ui, sans-serif; margin: 0; color: #1f2328; background: #f6f8fa; }
header { background: #0b7285; color: white; padding: 28px 48px; } header h1 { margin: 0; font-size: 28px; } header p { margin: 4px 0 0; opacity: .85; }
main { padding: 28px 48px; display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; }
.stat { background: white; border-radius: 10px; padding: 18px 20px; box-shadow: 0 1px 2px #0002; } .stat b { display: block; font-size: 30px; }
.bad b { color: #cf222e; } .ok b { color: #1a7f37; }
table { grid-column: 1 / -1; background: white; border-radius: 10px; border-collapse: collapse; box-shadow: 0 1px 2px #0002; overflow: hidden; }
td, th { padding: 10px 16px; text-align: left; border-bottom: 1px solid #eaeef2; } th { background: #eaeef2; font-size: 13px; }
code { font: 13px ui-monospace, monospace; }
</style></head><body>
<header><h1>Leaderboard audit</h1><p>Hamster Farm · weekly harvests · 2.1M rows</p></header>
<main>
<div class="stat bad"><b>1.8s</b>Weekly top 100</div>
<div class="stat bad"><b>3</b>Full table scans</div>
<div class="stat ok"><b>40ms</b>With an index on week</div>
<table><tr><th>Query</th><th>Time</th><th>Fix</th></tr>
<tr><td><code>SELECT farm, sum(coins) … WHERE week = $1</code></td><td>1.8s</td><td>Index <code>harvests(week, farm)</code></td></tr>
<tr><td><code>SELECT … ORDER BY coins DESC LIMIT 10</code></td><td>640ms</td><td>Keep a rollup per week</td></tr>
<tr><td><code>SELECT count(*) FROM harvests WHERE farm = $1</code></td><td>420ms</td><td>Index <code>harvests(farm)</code></td></tr>
</table></main></body></html>`)

let ids = 0
const call = (name, args) => ({ type: 'toolCall', id: `call-${++ids}`, name, arguments: args })
const text = (t) => ({ type: 'text', text: t })
const turn = (content) => ({ thread: PROMPT, content, stopReason: content.some((b) => b.type === 'toolCall') ? 'toolUse' : 'stop' })
const turns = [
  turn([text('The audit is written up; publishing it.'), call('publish_artifact', {
    url: `http://localhost:${port}/`, title: 'Leaderboard audit: where the slow queries are',
    summary: 'The weekly top 100 takes **1.8s**: three queries scan all of `harvests`. An index on `(week, farm)` brings it to 40ms; the rest want a weekly rollup.',
  })]),
  turn([text('Published the audit: the weekly leaderboard needs an index on `harvests(week, farm)`.')]),
]
writeFileSync(out, turns.map((message) => JSON.stringify({ at: 0, provider: 'showcase', model: 'showcase', message: { role: 'assistant', ...message } })).join('\n') + '\n')
