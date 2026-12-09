// Clip 1's turns: Harbor's conversation, a Lead, asked for dark mode and a login fix; it starts a lane for each, in a
// worktree, and opens the board; each lane writes and commits its change, then runs the tests (held until the clip
// lets them go: `gated`) and reports; the lead lands both on main, runs the tests there (gated too), archives
// them and clears the board. And the files they work on.
import { call, commit, gated, text, turn } from './turns.mjs'

export const REQUEST = 'Add dark mode and fix the login bug'
export const LANES = {
  dark: { title: 'Dark mode', prompt: 'Add a dark mode to Harbor\'s pages: the same colours, inverted where the system asks for dark. Commit on your branch; the tests must pass.' },
  login: { title: 'Login bug', prompt: 'Fix the login bug: signing in with your email in capitals says the account doesn\'t exist. Commit on your branch with a test; the tests must pass.' },
}

export const files = {
  harbor: {
    'public/style.css': `:root { color: #1d2733; background: #f7f9fb; font: 16px/1.5 system-ui, sans-serif; }
a { color: #1f6feb; }
.slot { border: 1px solid #d0d7de; border-radius: 8px; }
`,
    'src/login.mjs': `// Signing in: an account by its email.
export function findAccount(accounts, email) {
  return accounts.find((account) => account.email === email)
}
`,
  },
}

const DARK = `
@media (prefers-color-scheme: dark) {
  :root { color: #e6edf3; background: #0d1117; }
  a { color: #58a6ff; }
  .slot { border-color: #30363d; }
}
`
const LOGIN_TEST = `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findAccount } from '../src/login.mjs'

test('an email in capitals finds its account', () => {
  assert.ok(findAccount([{ email: 'ada@example.com' }], 'Ada@Example.com'))
})
`

export const turns = [
  // ── The lead ────────────────────────────────────────────────────────────────────────────────────────────────
  turn(REQUEST, [
    text('Two lanes, one each: they don\'t touch the same files.'),
    call('lane_start', { title: LANES.dark.title, prompt: LANES.dark.prompt, worktree: true }),
    call('lane_start', { title: LANES.login.title, prompt: LANES.login.prompt, worktree: true }),
  ]),
  turn(REQUEST, [call('pane_open', { kind: 'lead-board' })]),
  turn(REQUEST, [text('Both are running; the board follows them.')]),
  // Their reports: both landed on main, and archived.
  turn(REQUEST, [call('lane_land', { thread: `{{thread:${LANES.dark.title}}}` })]),
  turn(REQUEST, [call('lane_land', { thread: `{{thread:${LANES.login.title}}}` })]),
  // The tests on main, with both in (held until the clip lets them go on).
  turn(REQUEST, [call('bash', { command: gated('main') })]),
  turn(REQUEST, [
    call('lane_archive', { thread: `{{thread:${LANES.dark.title}}}` }),
    call('lane_archive', { thread: `{{thread:${LANES.login.title}}}` }),
  ]),
  turn(REQUEST, [call('board_clear', {})]),
  turn(REQUEST, [text('Both landed on main: dark mode follows the system, and an email in any case signs you in. The tests pass.')]),

  // ── Dark mode ─────────────────────────────────────────────────────────────────────────────────────────────
  turn(LANES.dark.prompt.slice(0, 40), [call('bash', { command: `cat >> public/style.css <<'EOF'\n${DARK}EOF\n${commit('Dark mode, as the system asks')}` })]),
  turn(LANES.dark.prompt.slice(0, 40), [call('bash', { command: gated('dark') })]),
  turn(LANES.dark.prompt.slice(0, 40), [text('Dark mode is in `public/style.css`, following the system. Committed; the tests pass.')]),

  // ── Login bug ─────────────────────────────────────────────────────────────────────────────────────────────
  turn(LANES.login.prompt.slice(0, 40), [call('bash', { command: `sed -i.bak 's/account.email === email/account.email.toLowerCase() === email.toLowerCase()/' src/login.mjs && rm src/login.mjs.bak\nmkdir -p test && cat > test/login.test.mjs <<'EOF'\n${LOGIN_TEST}EOF\n${commit('Sign in with an email in any case')}` })]),
  turn(LANES.login.prompt.slice(0, 40), [call('bash', { command: gated('login') })]),
  turn(LANES.login.prompt.slice(0, 40), [text('Emails are compared without case now, with a test. Committed; the tests pass.')]),
]
