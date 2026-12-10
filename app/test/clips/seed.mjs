// The demo home a clip starts on: projects (git repositories under <home>/dev), threads run through scripted turns, and
// threads on the stand-in machines (machines.mjs). Made up throughout: no real project, person or host.
//
// The default seed is one small project with one done thread, open as a clip starts, and one thread on workbox. A clip
// adds to it from `<name>.turns.mjs` beside it, all optional:
//
//   export const projects = { notes: { name: 'Notes', icon: '📝' } }        // by folder, under <home>/dev
//   export const files = { notes: { 'README.md': '# Notes\n' } }            // by project, written before the app starts
//   export const threads = [{ project: 'notes', title: 'Sort the notes', prompt: 'Sort them.', state: 'done' }]
//   export const remote = { mbp: [{ id: 'mbp-1', title: 'Check the layout', ago: 3_600_000 }] }
//   export const turns = [turn('Sort them.', [text('Sorted.')])]            // turns.mjs
//
// `node seed.mjs <home> [clip]` writes the files and the replay file <home>/turns.jsonl (clips.sh runs it before the
// app starts); scene.mjs makes the projects and threads in the app.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { text, turn } from './turns.mjs'

/** The projects, by folder (under <home>/dev): name and icon, as the sidebar shows them; made in this order. */
const projects = {
  example: { name: 'Example', icon: '🌱' },
}

/**
 * The threads on this computer, started in this order (the sidebar lists the newest first), each left in `state`
 * (`done`, `blocked`…); `unread` stays unread; `conversation`, its project's conversation. The last one `shown` is open
 * as a clip starts.
 */
const threads = [
  { project: 'example', title: 'Tidy the README', prompt: 'Tidy the README.', state: 'done', shown: true },
]

/** Threads on the stand-in machines (machines.mjs: mbp, workbox), listed under this computer's first project. */
const remote = {
  workbox: [{ id: 'wb-tests', title: 'Run the tests on Linux', ago: 40 * 60_000 }],
}

const files = {
  example: {
    'README.md': '# Example\n\nA small project to record clips in.\n\n```sh\nnpm test\n```\n',
    'package.json': '{\n  "name": "example",\n  "type": "module",\n  "scripts": { "test": "node scripts/test.mjs" }\n}\n',
    'src/greet.mjs': "export const greet = (name) => `Hello, ${name}!`\n",
    'test/greet.test.mjs': "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { greet } from '../src/greet.mjs'\n\ntest('greets', () => assert.equal(greet('you'), 'Hello, you!'))\n",
  },
}

/** `npm test -- <gate>` (turns.mjs's `gated`): the tests, once the clip opens that gate (`c.gate(name)`) in `gates`. */
const runner = (gates) => `import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'

const gate = process.argv[2]
while (gate && !existsSync(${JSON.stringify(gates)} + '/' + gate)) await new Promise((resolve) => setTimeout(resolve, 50))
process.exit(spawnSync(process.execPath, ['--test'], { stdio: 'inherit' }).status ?? 1)
`

const turns = [
  turn('Tidy the README.', [text('Tidied: one heading, the commands in a code block, and nothing else.')]),
]

/** The seed with the clip `clip`'s own added (`<clip>.turns.mjs`, if it has one). */
export async function seedFor(clip) {
  const own = clip && existsSync(new URL(`./${clip}.turns.mjs`, import.meta.url)) ? await import(`./${clip}.turns.mjs`) : {}
  const all = { projects: { ...projects, ...own.projects }, files: structuredClone(files), threads: [...threads, ...own.threads ?? []], remote: { ...remote }, turns: [...turns, ...own.turns ?? []] }
  for (const [project, list] of Object.entries(own.files ?? {})) all.files[project] = { ...all.files[project], ...list }
  for (const [machine, list] of Object.entries(own.remote ?? {})) all.remote[machine] = [...all.remote[machine] ?? [], ...list]
  return all
}

/** Write the projects' files under `<home>/dev`, each a repository with a first commit, and the replay file `<home>/turns.jsonl`. */
export async function writeHome(home, clip) {
  const seed = await seedFor(clip)
  mkdirSync(join(home, 'gates'), { recursive: true })
  if (seed.files.example) seed.files.example['scripts/test.mjs'] = runner(join(home, 'gates'))
  for (const folder of Object.keys(seed.projects)) {
    const cwd = join(home, 'dev', folder)
    mkdirSync(cwd, { recursive: true })
    for (const [path, content] of Object.entries(seed.files[folder] ?? {})) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true })
      writeFileSync(join(cwd, path), content)
    }
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd })
    // An author of its own, as a project of the user's has: the agents' commits read short.
    execFileSync('git', ['config', 'user.name', 'Demo'], { cwd })
    execFileSync('git', ['config', 'user.email', 'demo@example.com'], { cwd })
    execFileSync('git', ['add', '-A'], { cwd })
    execFileSync('git', ['commit', '-qm', 'First', '--allow-empty'], { cwd })
  }
  writeFileSync(join(home, 'turns.jsonl'), seed.turns.map(({ thread, side, ...message }) => JSON.stringify({ at: 0, provider: 'demo', model: 'demo', thread, ...(side ? { side } : {}), message: { role: 'assistant', ...message } })).join('\n') + '\n')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await writeHome(process.argv[2], process.argv[3])
