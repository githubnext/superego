// Scripted threads for looking at the transcript: a small project, and the turns an agent takes on it. Tool calls run
// for real in the project (reads, a failing test, edits, one edit that misses), so results look like real ones.
// The replay provider serves the turns in order, so threads run one after another, in the order listed.

const text = (t) => ({ type: 'text', text: t })
const thinking = (t) => ({ type: 'thinking', thinking: t })
let ids = 0
const call = (name, args) => ({ type: 'toolCall', id: `call-${++ids}`, name, arguments: args })
// Tasks the agent reports (extensions/tasks): `task_start` returns its own call's id, which `task_finish` names.
let task
const start = (title) => (task = call('task_start', { title }))
const finish = (status, outcome) => call('task_finish', { task_id: task.id, status, outcome })
const turn = (content, stopReason = content.some((b) => b.type === 'toolCall') ? 'toolUse' : 'stop') => ({ content, stopReason })

export const files = {
  'README.md': `# Hamster Farm

A cosy idle game for the browser: hamsters run on wheels, laps make seeds, and seeds buy food, wheels and more hamsters. See [the wheels](src/wheel.mjs) and \`src/cli.mjs\`.

## Usage

\`\`\`sh
node src/cli.mjs simulate save.json
\`\`\`

| Wheel | Seeds a lap | Price |
| --- | ---: | ---: |
| Wooden | 1 | 50 |
| Golden | 4 | 2,500 |

## To do

- [x] Earn seeds while the game is closed
- [ ] A seed shop
- [ ] Breed hamsters in [[save.json]] when a cage has **room**

> The hamsters keep running while you're away: *for a day at most*.
`,
  'package.json': `{
  "name": "hamster-farm",
  "type": "module",
  "scripts": { "test": "node --test" }
}
`,
  'src/wheel.mjs': `// Seeds the hamsters earn on their wheels: a few a lap, more on a better wheel, and the laps they ran while you were away.
export const SEEDS_PER_LAP = { wooden: 1, silver: 2, gold: 4 }
export const LAPS_PER_MINUTE = 10
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

/** Seeds for a hamster's laps on its wheel. */
export function seedsFor(hamster, laps) {
  return Math.floor(laps * SEEDS_PER_LAP[hamster.wheel])
}

/** Seeds earned while the game was closed: every hamster runs, for a day at most. */
export function offlineSeeds(hamsters, awayMs) {
  const minutes = (awayMs % DAY) / MINUTE
  return hamsters.reduce((seeds, hamster) => seeds + seedsFor(hamster, minutes * LAPS_PER_MINUTE), 0)
}
`,
  'test/wheel.test.mjs': `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { seedsFor, offlineSeeds } from '../src/wheel.mjs'

const HOUR = 60 * 60_000

test('a golden wheel earns four seeds a lap', () => {
  assert.equal(seedsFor({ wheel: 'golden' }, 10), 40)
})

test('a day away at most', () => {
  const farm = [{ wheel: 'wooden' }, { wheel: 'silver' }]
  assert.equal(offlineSeeds(farm, 30 * HOUR), offlineSeeds(farm, 24 * HOUR))
})
`,
  'src/cli.mjs': `#!/usr/bin/env node
// hamster-farm: run the farm in a save file for the time it was away, then save it.
import { readFileSync, writeFileSync } from 'node:fs'
import { seedsFor, LAPS_PER_MINUTE } from './wheel.mjs'

const [command, file] = process.argv.slice(2)

if (command !== 'simulate' || !file) {
  console.error('usage: hamster-farm simulate <save.json>')
  process.exit(1)
}

const farm = JSON.parse(readFileSync(file, 'utf8'))
const minutes = farm.minutesAway
for (const hamster of farm.hamsters) {
  const seeds = seedsFor(hamster, minutes * LAPS_PER_MINUTE)
  farm.seeds += seeds
  console.log(\`\${hamster.name} on the \${hamster.wheel} wheel: +\${seeds} seeds\`)
}
save(farm)
console.log(\`Ran \${minutes} minutes. \${farm.seeds} seeds in the bowl.\`)

function save(farm) {
  farm.minutesAway = 0
  writeFileSync(file, JSON.stringify(farm, null, 2) + '\\n')
}
`,
  'save.json': `{
  "seeds": 120,
  "minutesAway": 90,
  "hamsters": [
    { "name": "Pip", "wheel": "wooden" },
    { "name": "Biscuit", "wheel": "silver" },
    { "name": "Mochi", "wheel": "golden" }
  ],
  "cages": [{ "size": 4, "hamsters": ["Pip", "Biscuit", "Mochi"] }]
}
`,
}

/** The thread thread 4 starts, by its id: as runs give it (if the turns before change, so does it). */
const CHILD = '128'

export const threads = [
  {
    prompt: 'Fix the offline earnings: hamsters on the golden wheel come back with NaN seeds, and a day or more away earns next to nothing.',
    followUps: ['Good. If the clock is set back, time away comes out negative and the hamsters take seeds away. Can it refuse that instead?'],
  },
  {
    prompt: 'Add a --fast flag to the simulator: run a whole day of the farm in one go, and save nothing.',
    followUps: [],
  },
  {
    prompt: 'How should we save the farm? localStorage, a file you download, or sync between devices. Compare a few options before we pick one.',
    followUps: ['Go with localStorage, and a file to download as a backup. Sketch it in src/save.mjs, nothing fancy.'],
  },
  {
    prompt: 'Have a thread of its own check what breeding does when a cage is full.',
    followUps: ['Thank it for me.', 'Look around, then archive it once it\'s done.'],
  },
]

export const turns = [
  // ── Thread 1: offline earnings ──────────────────────────────────────────────────────────────────────────────────
  turn([
    thinking('Two symptoms: NaN on the golden wheel (a lookup that misses gives undefined, and a number times undefined is NaN) and a day or more away earning next to nothing (something wraps around at a day). Read the wheel and its tests first.'),
    start('Reproducing the offline earnings bugs'),
    text('Let me read the wheel and its tests first.'),
    call('read', { path: 'src/wheel.mjs' }),
    call('read', { path: 'test/wheel.test.mjs' }),
  ]),
  turn([
    text('Both symptoms point at `src/wheel.mjs`. Running the tests to see exactly how they fail:'),
    call('bash', { command: 'node --test 2>&1 | head -40' }),
  ]),
  turn([
    finish('success', 'Two bugs: the rates call the golden wheel "gold", and time away wraps around at a day.'),
    start('Fixing the offline seeds'),
  ]),
  turn([
    thinking('SEEDS_PER_LAP has "gold", saves say "golden": SEEDS_PER_LAP.golden is undefined → NaN. And awayMs % DAY: 24 h is 0, 30 h is 6 h, so coming back later earns less. It should be capped: Math.min(awayMs, DAY). Two lines, one edit call.'),
    text(`Two separate bugs:

1. The rates call it \`gold\`, but saves and the shop say \`golden\`. The lookup misses, and anything times \`undefined\` is \`NaN\`.
2. Time away is wrapped with \`%\`, not capped: a whole day away counts as nothing, and 30 hours as 6.

Fixing both:`),
    call('edit', {
      path: 'src/wheel.mjs',
      edits: [
        { oldText: 'export const SEEDS_PER_LAP = { wooden: 1, silver: 2, gold: 4 }', newText: 'export const SEEDS_PER_LAP = { wooden: 1, silver: 2, golden: 4 }' },
        { oldText: '  const minutes = (awayMs % DAY) / MINUTE', newText: '  const minutes = Math.min(awayMs, DAY) / MINUTE' },
      ],
    }),
  ]),
  turn([
    call('bash', { command: 'node --test 2>&1 | head -8' }),
  ]),
  turn([
    finish('success', 'The golden wheel is named as saves name it, and time away is capped at a day; both tests pass.'),
  ]),
  turn([
    text(`Fixed, and both tests pass.

**What changed in \`src/wheel.mjs\`**

- The golden wheel is \`golden\` in the rates too, so a hamster on it earns four seeds a lap instead of \`NaN\`.
- Time away is capped at a day instead of wrapped around it, so coming back later never earns less.

\`\`\`js
const minutes = Math.min(awayMs, DAY) / MINUTE
\`\`\`

Saves written while this was broken may hold \`NaN\` seeds, and \`NaN\` plus anything stays \`NaN\`. If you want, I can have loading repair those, but that needs a look at how the game saves first.`),
  ]),
  // Follow-up: a clock set back.
  turn([
    thinking('Negative awayMs → negative minutes → negative seeds. Refuse it with a RangeError, and NaN too: !(awayMs >= 0) catches both. Add a test for each.'),
    text('A negative time away goes straight through to negative seeds. I\'ll refuse it, and `NaN` with it:'),
    call('edit', {
      path: 'src/wheel.mjs',
      edits: [{
        oldText: `/** Seeds earned while the game was closed: every hamster runs, for a day at most. */
export function offlineSeeds(hamsters, awayMs) {
`,
        newText: `/** Seeds earned while the game was closed: every hamster runs, for a day at most. Time away that's negative (the
 * clock was set back) is refused rather than taking seeds. */
export function offlineSeeds(hamsters, awayMs) {
  if (!(awayMs >= 0)) throw new RangeError(\`Not a time away: \${awayMs}\`)
`,
      }],
    }),
    call('edit', {
      path: 'test/wheel.test.mjs',
      edits: [{
        oldText: `test('a day away at most', () => {
  const farm = [{ wheel: 'wooden' }, { wheel: 'silver' }]
  assert.equal(offlineSeeds(farm, 30 * HOUR), offlineSeeds(farm, 24 * HOUR))
})`,
        newText: `test('a day away at most', () => {
  const farm = [{ wheel: 'wooden' }, { wheel: 'silver' }]
  assert.equal(offlineSeeds(farm, 30 * HOUR), offlineSeeds(farm, 24 * HOUR))
})

test('a clock set back is refused', () => {
  assert.throws(() => offlineSeeds([{ wheel: 'wooden' }], -HOUR), /Not a time away: -3600000/)
  assert.throws(() => offlineSeeds([{ wheel: 'wooden' }], NaN), RangeError)
})`,
      }],
    }),
  ]),
  turn([
    call('bash', { command: 'node --test 2>&1 | head -8' }),
  ]),
  turn([
    text(`Done. An hour back in time now throws \`RangeError: Not a time away: -3600000\`, and so does \`NaN\`. All three tests pass.

The simulator doesn't catch that error yet, so a save from a clock that went back won't run at all. Counting it as no time away would be the friendlier default. Say the word and I'll add it.`),
  ]),

  // ── Thread 2: --fast ────────────────────────────────────────────────────────────────────────────────────────────
  turn([
    text('I\'ll look at how the simulator reads its arguments.'),
    call('read', { path: 'src/cli.mjs' }),
    call('bash', { command: 'ls && head -4 save.json' }),
  ]),
  turn([
    thinking('Arguments are positional only. Plan: pull flags out before destructuring, a day of minutes when fast, skip save() when fast, change the closing line, update usage. Edit in one call.'),
    text('Arguments are read positionally, so a flag would land in `file`. I\'ll separate flags first, then skip the save:'),
    call('edit', {
      path: 'src/cli.mjs',
      edits: [{ oldText: 'const [command, file] = process.argv.slice(2);\n', newText: 'const args = process.argv.slice(2)\n' }],
    }),
  ]),
  turn([
    text('No semicolons in this file. Retrying with the exact lines, all four changes at once:'),
    call('edit', {
      path: 'src/cli.mjs',
      edits: [
        {
          oldText: 'const [command, file] = process.argv.slice(2)\n',
          newText: "const args = process.argv.slice(2)\nconst fast = args.includes('--fast')\nconst [command, file] = args.filter((arg) => !arg.startsWith('--'))\n",
        },
        { oldText: "  console.error('usage: hamster-farm simulate <save.json>')", newText: "  console.error('usage: hamster-farm simulate <save.json> [--fast]')" },
        { oldText: 'const minutes = farm.minutesAway\n', newText: 'const minutes = fast ? 24 * 60 : farm.minutesAway\n' },
        {
          oldText: 'save(farm)\nconsole.log(`Ran ${minutes} minutes. ${farm.seeds} seeds in the bowl.`)',
          newText: 'if (fast) console.log(`A day in one go: ${farm.seeds} seeds in the bowl. Nothing saved.`)\nelse {\n  save(farm)\n  console.log(`Ran ${minutes} minutes. ${farm.seeds} seeds in the bowl.`)\n}',
        },
      ],
    }),
  ]),
  turn([
    call('bash', { command: 'node src/cli.mjs simulate save.json --fast' }),
    call('bash', { command: 'node src/cli.mjs simulate --fast; echo "exit $?"' }),
  ]),
  turn([
    text(`\`--fast\` works:

\`\`\`
$ hamster-farm simulate save.json --fast
Pip on the wooden wheel: +14400 seeds
Biscuit on the silver wheel: +28800 seeds
Mochi on the golden wheel: +57600 seeds
A day in one go: 100920 seeds in the bowl. Nothing saved.
\`\`\`

- Flags can go anywhere; anything starting with \`--\` is taken out before the command and file are read.
- The usage line mentions the flag, and a missing save file still exits with 1.
- Nothing else changed: without the flag, the farm runs for its time away and is saved as before.`),
  ]),

  // ── Thread 3: saving ────────────────────────────────────────────────────────────────────────────────────────────
  turn([
    thinking('An idle game: saves are small JSON, written often (every few seconds), read once on load. Options: localStorage; a file the player downloads and loads; sync through a small server with an account. Compare on effort for the player, losing the farm, devices, moving parts.'),
    text(`Three shapes are worth comparing. They differ mostly in **where the farm lives** between visits: in the browser, in a file the player keeps, or on a server.

## 1. localStorage

The game writes the farm to \`localStorage\` every few seconds and reads it back on load.

- Nothing for the player to do, works offline, and it's a few lines.
- Clearing site data, or a private window, loses the farm. One browser on one device only.

## 2. A file you download

**Save** downloads \`hamster-farm.json\`; **Load** reads one back in.

- The player owns the save: back it up, move it, share a farm with a friend.
- Nobody remembers to press Save. On its own it loses more farms than it keeps.

## 3. Sync between devices

A small server keeps each farm behind an account, and the game syncs to it.

- The same farm on the phone and the laptop, and it survives a cleared browser.
- An account, a server to run and pay for, and two devices that played offline need their farms merged.

## Side by side

| | localStorage | A file | Sync |
|---|---|---|---|
| Player effort | none | press Save | sign in |
| Works offline | yes | yes | mostly |
| Cleared browser | lost | safe | safe |
| Across devices | no | by hand | yes |
| Moving parts | none | a button | server + accounts |

> For a game on itch.io, **1** is hard to beat, and **2** costs almost nothing on top: the same JSON, as a download. **3** is worth it only once players ask for it, and *after* the save format has settled.

I'd go with localStorage, keep the save before last as a backup, and offer the file as an export.`),
  ]),
  turn([
    text('Here\'s a sketch. Storage is passed in, so it runs in Node as is; in the browser it\'s `localStorage`.'),
    call('write', {
      path: 'src/save.mjs',
      content: `// Saving the farm: in localStorage under a versioned key, the save before it kept as a backup. A file to download is
// the same JSON, so export and import come with it. \`storage\` is the seam: localStorage in the browser, a Map in tests.

const KEY = 'hamster-farm/save'
const BACKUP = \`\${KEY}.backup\`
const VERSION = 1

export function createSaves(storage = globalThis.localStorage) {
  function save(farm) {
    const current = storage.getItem(KEY)
    if (current) storage.setItem(BACKUP, current)
    storage.setItem(KEY, serialize(farm))
  }

  /** The farm as last saved, else the backup, else null: a save cut short by a closed tab doesn't lose the farm. */
  function load() {
    return parse(storage.getItem(KEY)) ?? parse(storage.getItem(BACKUP))
  }

  return { save, load }
}

/** What a save holds, and what a downloaded file holds too. */
export function serialize(farm) {
  return JSON.stringify({ version: VERSION, savedAt: Date.now(), farm })
}

/** A save's farm, or null for one that's missing, cut short or from a newer version of the game. */
export function parse(text) {
  try {
    const save = JSON.parse(text)
    return save?.version <= VERSION ? save.farm : null
  } catch {
    // A save cut short is expected (the tab closed mid-write): it's what the backup is for.
    return null
  }
}
`,
    }),
  ]),
  turn([
    call('bash', { command: `node -e "import('./src/save.mjs').then(({ createSaves }) => { const m = new Map(); const saves = createSaves({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }); saves.save({ seeds: 120 }); saves.save({ seeds: 480 }); console.log(saves.load()); m.set('hamster-farm/save', '{'); console.log(saves.load()) })"` }),
  ]),
  turn([
    text(`\`src/save.mjs\` is in place: about 40 lines, no dependencies.

- **\`createSaves(storage)\`** gives \`save(farm)\` and \`load()\`. Call \`save\` from the game's tick every few seconds, and \`load\` once at start.
- **The backup** is the save before last. A save cut short (above, a lone \`{\`) loads the backup instead of an empty farm.
- **\`serialize\`** is what a downloaded file holds too, so **Save to file** is a Blob of it and **Load** is \`parse\`.

Before players rely on it:

1. Migrate old saves when \`VERSION\` goes up, rather than refusing them.
2. Write on \`visibilitychange\` too, so closing the tab right after buying a wheel keeps it.
3. Say when a save failed. A full \`localStorage\` throws, and "Couldn't save your farm" is what the player needs to see.`),
  ]),

  // ── Thread 4: threads ───────────────────────────────────────────────────────────────────────────────────────────
  // A child's turns and its parent's race for the next recorded one, so each turn after a call that runs the child
  // (thread_start, thread_send) is there twice, the same. The child's id is as it comes out of a run: start it in a
  // turn of its own, and the threads before go as they always do.
  turn([
    text('I\'ll hand that to a thread of its own.'),
    call('thread_start', { prompt: 'Breed two hamsters in a full cage in save.json and say what happens.', title: 'Breeding check' }),
  ]),
  turn([text('Breeding puts a fifth hamster in a cage of four.')]),
  turn([text('Breeding puts a fifth hamster in a cage of four.')]),
  turn([call('thread_send', { thread: CHILD, text: 'Thanks, that\'s what I needed.' })]),
  turn([text('Passed on.')]),
  turn([text('Passed on.')]),
  turn([
    call('thread_list', {}),
    call('thread_read', { thread: '99' }),
  ]),
  turn([call('thread_read', { thread: CHILD, wait: true })]),
  turn([call('thread_archive', { thread: CHILD })]),
  turn([text(`Archived [Breeding check](thread:${CHILD}). It found that breeding doesn't look at the cage's size, so a full cage of four gets a fifth hamster.`)]),
]
