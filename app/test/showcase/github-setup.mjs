// The github scene's world (test/github.mjs, run by `test/look.sh <dir> github`): a fake gh (../../../extensions/github/
// test/fake-gh.cjs) on a PATH of its own, answering for acme/hamster-farm's pull requests in every state (and later, the one
// the thread opens with its checks failed and changes asked for), and the turns of the thread that opens one. `node github-setup.mjs <home> <turns.jsonl>` writes <home>/gh/bin/gh, <home>/gh/github.json and
// the turns.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const [home, turnsFile] = process.argv.slice(2)
const dir = join(home, 'gh')
mkdirSync(join(dir, 'bin'), { recursive: true })
const script = resolve(import.meta.dirname, '../../../extensions/github/test/fake-gh.cjs')
writeFileSync(join(dir, 'bin', 'gh'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} ${JSON.stringify(dir)} "$@"\n`)
chmodSync(join(dir, 'bin', 'gh'), 0o755)

/** The prompt of the thread that opens #418, by which its turns name it (replay.ts's `thread`; github.mjs starts it). */
const OPENS = 'Open a PR for this.'
const URL = (n) => `https://github.com/acme/hamster-farm/pull/${n}`
const at = (minutes) => new Date(Date.UTC(2026, 6, 1, 14, 0) + minutes * 60_000).toISOString()
const run = (name, conclusion, started, seconds, job) => ({
  __typename: 'CheckRun', name, status: conclusion ? 'COMPLETED' : 'IN_PROGRESS', conclusion, startedAt: at(started),
  completedAt: conclusion ? new Date(Date.parse(at(started)) + seconds * 1000).toISOString() : null, detailsUrl: `https://github.com/acme/hamster-farm/actions/runs/${job}/job/${job + 1}`,
})
const passing = [run('typecheck', 'SUCCESS', 0, 72, 9001), run('lint', 'SUCCESS', 0, 38, 9003), run('test (macos-latest)', 'SUCCESS', 0, 302, 9005), run('build', 'SUCCESS', 0, 130, 9007)]
const pr = (number, title, more = {}, checks = passing) => ({
  number, title, url: URL(number), state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', reviewDecision: 'REVIEW_REQUIRED',
  headRefName: `superego/${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24)}`, baseRefName: 'main', headRefOid: 'a1f3c9e5b2d4417a9c0e6f3b8d2a1c4e5f607182',
  author: { login: 'mikker' }, latestReviews: { nodes: [] }, reviewThreads: { nodes: [] },
  commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: checks } } } }] },
  ...more,
})
const comment = (path, line, who, body, outdated = false) => ({ isResolved: false, isOutdated: outdated, path, line, comments: { nodes: [{ author: { login: who }, body, url: `${URL(418)}#discussion_r${line}` }] } })

const prs = {
  'acme/hamster-farm#418': pr(418, 'Seed shop: buy food, wheels and hamsters', {
    headRefName: 'superego/seed-shop', reviewDecision: 'CHANGES_REQUESTED',
    // Its description and conversation (asked for by the pane only).
    body: [
      'The seed shop: buy food, wheels and more hamsters with the seeds in the bowl. Each one you own makes the next a little dearer, so the next wheel always costs more than the last.', '',
      '## What changes', '',
      '- `src/shop.mjs` sells food, wheels and hamsters, priced from `src/tuning.mjs`',
      '- The shop sits beside the farm\'s canvas, greyed out while the bowl is short',
      '- Prices are cached per item; the list redraws at most every 120ms', '',
      '## Testing', '',
      '- [x] `node --test test/shop.test.mjs`',
      '- [x] `npm run smoke`',
      '- [ ] Try it on a phone',
    ].join('\n'),
    comments: { totalCount: 57, nodes: [
      { author: { login: 'bo-lin' }, body: 'Love this. Does the shop fit on a phone, or only beside the canvas on a laptop?', createdAt: at(3), url: `${URL(418)}#issuecomment-1` },
      { author: { login: 'mikker' }, body: '(Agent) It does: on a narrow screen the shop goes under the canvas, and its buttons stay a thumb wide.', createdAt: at(8), url: `${URL(418)}#issuecomment-2` },
    ] },
    reviews: { totalCount: 3, nodes: [
      { author: { login: 'bo-lin' }, state: 'COMMENTED', body: '', submittedAt: at(5), url: `${URL(418)}#pullrequestreview-1` },
      { author: { login: 'alice' }, state: 'CHANGES_REQUESTED', body: 'Nice direction. Two things before it goes in: the list redraws on every tick, and prices need a ceiling. See the comments.', submittedAt: at(20), url: `${URL(418)}#pullrequestreview-2` },
    ] },
    latestReviews: { nodes: [{ author: { login: 'alice' }, state: 'CHANGES_REQUESTED', submittedAt: at(20) }, { author: { login: 'bo-lin' }, state: 'COMMENTED', submittedAt: at(5) }] },
    reviewThreads: { nodes: [
      comment('src/shop.mjs', 84, 'alice', 'This redraws the whole list on every tick, even when nothing in the bowl changed.'),
      comment('src/tuning.mjs', 212, 'alice', 'Prices want a ceiling: at 1.3 a time, the 40th hamster costs more seeds than exist.'),
      comment('CHANGELOG.md', 7, 'bo-lin', 'From the player\'s side: "Buy wheels and hamsters in the seed shop".'),
      { isResolved: true, path: 'README.md', line: 3, comments: { nodes: [{ author: { login: 'bo-lin' }, body: 'Typo', url: URL(418) }] } },
    ] },
  }, [run('test (ubuntu-latest)', 'FAILURE', 0, 281, 9101), run('smoke', 'FAILURE', 0, 475, 9103), ...passing]),
  'acme/hamster-farm#421': pr(421, 'Wheels: a golden wheel at four seeds a lap', {}, [run('test (ubuntu-latest)', null, 2, 0, 9201), run('smoke', null, 2, 0, 9203), run('lint', 'SUCCESS', 0, 38, 9205)]),
  'acme/hamster-farm#420': pr(420, 'Offline: hamsters run while the game is closed'),
  'acme/hamster-farm#416': pr(416, 'Cages: sell a hamster, with a confirm', {
    reviewDecision: 'CHANGES_REQUESTED', latestReviews: { nodes: [{ author: { login: 'bo-lin' }, state: 'CHANGES_REQUESTED', submittedAt: at(30) }] },
    reviewThreads: { nodes: [comment('src/cage.mjs', 40, 'bo-lin', 'Enter should not confirm selling a hamster.'), comment('src/cage.mjs', 88, 'bo-lin', 'Focus the name field when a hamster is born.')] },
  }),
  'acme/hamster-farm#415': pr(415, 'Phone: the shop under the canvas', { reviewDecision: 'APPROVED', latestReviews: { nodes: [{ author: { login: 'alice' }, state: 'APPROVED', submittedAt: at(40) }] } }),
  'acme/hamster-farm#417': pr(417, 'Sprites: every hamster pose on one sheet', { state: 'MERGED', reviewDecision: 'APPROVED' }),
  'acme/hamster-farm#414': pr(414, 'Breeding: litters when a cage has room', { isDraft: true, reviewDecision: null }, []),
  // Merged as the scene looks (github.mjs marks it so): its notice offers to archive the thread.
  'acme/hamster-farm#422': pr(422, 'Release notes: one line per change', { reviewDecision: 'APPROVED' }),
  'acme/hamster-farm#409': pr(409, 'Phone: tap and hold to pet a hamster', { state: 'CLOSED' }, []),
}
// #418's files changed (the pane's Files): a few with patches, review comments at their lines, a lockfile and a huge
// generated-looking file folded until asked for. And #430: 10,000 files and 100,000 lines, made up by the fake gh.
/** A hunk's head, its lines counted: `@@ -old,n +new,m @@ what`. */
const hunk = (old, now, body, what = '') => {
  const ctx = body.filter((l) => l[0] === ' ').length
  return [`@@ -${old},${ctx + body.filter((l) => l[0] === '-').length} +${now},${ctx + body.filter((l) => l[0] === '+').length} @@${what ? ` ${what}` : ''}`, ...body].join('\n')
}
const lines = (from, to, line) => Array.from({ length: to - from + 1 }, (_, i) => line(from + i))
const shop = hunk(70, 70, [
  "   const list = shop.querySelector('ul')",
  "   const bowl = shop.querySelector('output')",
  '-  const prices = new Map()',
  '+  // Each item\'s price, kept while the shop is open: a tick that changes nothing redraws nothing, and a price is never asked twice for one count of things owned. Buying clears it.',
  '+  const prices = new Map()',
  '+  let drawn = null',
  ' ',
  '   function draw() {',
  "-    list.innerHTML = ITEMS.map((item) => row(item, priceOf(item, farm))).join('')",
  '+    if (drawn === farm.seeds) return',
  '+    drawn = farm.seeds',
  '+    const cached = prices.get(farm.owned.length)',
  '+    if (cached) {',
  '+      render(cached)',
  '+      return',
  '+    }',
  '+    const timer = setTimeout(() => {',
  '+      const priced = ITEMS.map((item) => ({ ...item, price: priceOf(item, farm) }))',
  '+      prices.set(farm.owned.length, priced)',
  '+      render(priced)',
  '+    }, 120)',
  '+    return () => clearTimeout(timer)',
  '   }',
  ' ',
  '   bowl.value = `${farm.seeds} seeds`',
  ' ',
  '   farm.on(\'tick\', draw)',
  ' ',
  '   return {',
  '     draw,',
  '-    buy: (item) => buy(farm, item),',
  '+    buy: (item) => {',
  '+      if (buy(farm, item)) prices.clear()',
  '+    },',
  '     close: () => list.replaceChildren(),',
  '   }',
  ' }',
], 'export function drawShop(shop, farm) {')
const prices = hunk(205, 205, [
  '   wooden: { base: 50, growth: 1.15 },',
  '   silver: { base: 400, growth: 1.15 },',
  "+  /** Four seeds a lap, priced at about a day of a silver wheel's laps, and only once there are three wheels. */",
  '+  golden: {',
  '+    base: 2500, growth: 1.2, unlock: { wheels: 3 },',
  '+  },',
  '+  hamster: {',
  '+    base: 250, growth: 1.3,',
  '+  },',
  ' }',
  ' ',
  ' export const ITEMS = Object.keys(PRICES)',
], 'export const PRICES = {')
const changelog = hunk(4, 4, [
  ' ',
  ' ### Shop',
  ' ',
  '+- Buy food, wheels and hamsters in the seed shop',
  ' - Hamsters keep running while the game is closed',
  ' - The farm saves itself every few seconds',
])
const sprites = ['@@ -0,0 +1,12000 @@', ...lines(1, 12000, (i) => `+  { name: 'frame_${i}', x: ${(i % 64) * 32}, y: ${Math.floor(i / 64) * 32}, w: 32, h: 32, pose: ['run', 'sleep', 'eat'][i % 3] },`)].join('\n')
const lock = hunk(1, 1, [" lockfileVersion: '9.0'", ' ', ' importers:', '+  .:', '+    dependencies:', "+      howler: { specifier: ^2.2.4, version: 2.2.4 }", ...lines(1, 1400, (i) => `+  /pkg-${i}@1.0.${i}: { resolution: { integrity: sha512-${'x'.repeat(40)} } }`)])
const counted = (patch) => ({ additions: patch.split('\n').filter((l) => l[0] === '+').length, deletions: patch.split('\n').filter((l) => l[0] === '-').length })
const files = {
  'acme/hamster-farm#418': { head: 'a1f3c9e5b2d4417a9c0e6f3b8d2a1c4e5f607182', files: [
    { path: 'CHANGELOG.md', ...counted(changelog), patch: changelog },
    { path: 'src/sprites-data.mjs', status: 'added', ...counted(sprites), patch: sprites },
    { path: 'src/shop.mjs', ...counted(shop), patch: shop },
    { path: 'src/tuning.mjs', ...counted(prices), patch: prices },
    { path: 'pnpm-lock.yaml', ...counted(lock), patch: lock },
  ] },
  'acme/hamster-farm#430': { head: 'c0ffee5b2d4417a9c0e6f3b8d2a1c4e5f6071820', made: { count: 10000, lines: 100000 } },
}
const attributes = { 'acme/hamster-farm': 'src/generated/** linguist-generated\n' }
prs['acme/hamster-farm#430'] = pr(430, 'Sprites: every frame, generated', { headRefOid: files['acme/hamster-farm#430'].head })

// #418 as it's first seen: checks running, not reviewed yet. Then (github.mjs swaps github-later.json in) two checks
// failed and alice asked for changes: told in the thread as notices.
writeFileSync(join(dir, 'github-later.json'), JSON.stringify({ login: 'mikker', prs, files, attributes }))
const first = { ...prs['acme/hamster-farm#418'], reviewDecision: 'REVIEW_REQUIRED', latestReviews: { nodes: [] }, reviewThreads: { nodes: [] },
  commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [run('test (ubuntu-latest)', null, 0, 0, 9101), run('smoke', null, 0, 0, 9103), ...passing] } } } }] } }
writeFileSync(join(dir, 'github.json'), JSON.stringify({ login: 'mikker', prs: { ...prs, 'acme/hamster-farm#418': first }, files, attributes }))

// The thread that opens #418: pushes, runs `gh pr create` (its output stands in: the fake has no repository to push), says so.
const text = (t) => ({ type: 'text', text: t })
const call = (id, name, args) => ({ type: 'toolCall', id, name, arguments: args })
const turns = [
  { thread: OPENS, stopReason: 'toolUse', content: [call('push', 'bash', { command: "echo 'branch superego/seed-shop set up to track origin/superego/seed-shop' # git push -u origin superego/seed-shop" })] },
  { thread: OPENS, stopReason: 'toolUse', content: [call('create', 'bash', { command: `echo ${URL(418)} # gh pr create --fill` })] },
  { thread: OPENS, stopReason: 'stop', content: [text(`Opened [#418](${URL(418)}): the seed shop, selling food, wheels and hamsters out of the bowl, its prices cached and its list redrawn only when the bowl changes. CI is running; I'm not waiting on it.\n\nThe merged one it builds on is ${URL(417)}.`)] },
]
writeFileSync(turnsFile, turns.map(({ thread, ...message }) => JSON.stringify({ at: 0, provider: 'showcase', model: 'showcase', thread, message: { role: 'assistant', ...message } })).join('\n') + '\n')
