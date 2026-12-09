// What a lane is at, in a word, from the command it runs: Deploy, Push, Land, Test, Build or Install. Read off the
// command alone, by rule (no model, nothing the lane declares), for the board's badge on each lane: its tool call's
// command while it's in one, else a task of its own still running (a long smoke run started with process_start).
//
// A command line is split the way a shell would (quotes, `&&`, `;`, `|`, newlines, heredocs and redirections), and
// each command in it is looked at past what only wraps it: `env -u …`, `timeout N`, `VAR=x`, `npx`, `zsh -ilc "…"`,
// `ssh host '…'`, `pnpm exec`, `xargs`, `op run --`, and the shell's own words (`if`, `do`, `!`, `{`). Where a line
// does several things, the weightiest wins (`pnpm build && wrangler deploy` is a Deploy, `cd x && pnpm test` a Test).
// Only what clearly does it counts: a dry run or a command's help pushes and deploys nothing, and a rebase or a merge
// is a Land only as one (`git merge --ff-only`, `gh pr merge`).

/** What a lane is at. In order of weight: the first a command line does of these is what it's at. */
export const INTENTS = ['deploy', 'push', 'land', 'test', 'build', 'install'] as const
export type Intent = typeof INTENTS[number]

/** Each as the board says it. */
export const INTENT_LABEL: Record<Intent, string> = {
  deploy: 'Deploy', push: 'Push', land: 'Land', test: 'Test', build: 'Build', install: 'Install',
}

/** The weightier of two (`INTENTS`' order). */
const weightier = (a: Intent | undefined, b: Intent | undefined) =>
  a === undefined ? b : b === undefined ? a : INTENTS.indexOf(a) <= INTENTS.indexOf(b) ? a : b
const weightiest = (all: (Intent | undefined)[]) => all.reduce<Intent | undefined>(weightier, undefined)

/** How deep a command run inside another (`ssh host 'zsh -lc "…"'`) is looked into. */
const DEPTH = 4

/** What a shell command line is at, if it's one of the intents. */
export function intentOf(line: string, depth = 0): Intent | undefined {
  if (depth > DEPTH || !line.trim()) return undefined
  return weightiest(commandsOf(line).map((words) => intentOfWords(words, depth)))
}

/** What one simple command (its words, as `commandsOf` splits a line) is at, past what wraps it. */
export const intentOfCommand = (words: string[]) => intentOfWords(words, 0)

/** A process as the processes extension lists it: what it runs, its name, its kind, how it stands. */
export type ProcessLike = { command: string; name?: string; kind: string; state: string }

/**
 * What a running task is at: its command's intent, else its name's (`tests`, `smoke`). Not a server (meant to stay up:
 * a dev server, a watcher), nor one that's ended or not started.
 */
export function intentOfProcess(p: ProcessLike): Intent | undefined {
  if (p.kind !== 'task' || !(p.state === 'running' || p.state === 'starting' || p.state === 'stopping')) return undefined
  return intentOf(p.command) ?? (p.name ? scriptIntent(p.name) : undefined)
}

/** A lane's intent and where it comes from: its tool call, or a task of its own still running (named). */
export type LaneIntent = { intent: Intent; process?: ProcessLike }

/** A lane's intent now: its tool call's, else its weightiest running task's. */
export function laneIntent(call: Intent | undefined, processes: readonly ProcessLike[] = []): LaneIntent | undefined {
  if (call) return { intent: call }
  let best: LaneIntent | undefined
  for (const p of processes) {
    const intent = intentOfProcess(p)
    if (intent && weightier(best?.intent, intent) === intent && best?.intent !== intent) best = { intent, process: p }
  }
  return best
}

// ── Splitting a command line ───────────────────────────────────────────────────────────────────────────────────────

/**
 * A command line's simple commands, each as its words: quotes taken off, split at `&&`, `||`, `|`, `;`, `&`, newlines
 * and parentheses; comments, redirections (`2>&1`, `> out.txt`) and heredocs' bodies left out.
 */
export function commandsOf(line: string): string[][] {
  const commands: string[][] = []
  let words: string[] = []
  let word = ''
  let inWord = false
  /** The word to come is a redirection's target, not the command's. */
  let target: 'file' | 'heredoc' | undefined
  const heredocs: string[] = []
  const endWord = () => {
    if (inWord) {
      if (target === 'heredoc') heredocs.push(word)
      else if (!target) words.push(word)
      target = undefined
    }
    word = ''
    inWord = false
  }
  const endCommand = () => {
    endWord()
    if (words.length) commands.push(words)
    words = []
  }
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    if (c === "'") {
      const end = line.indexOf("'", i + 1)
      word += line.slice(i + 1, end < 0 ? line.length : end)
      inWord = true
      i = end < 0 ? line.length : end
    } else if (c === '"') {
      let j = i + 1
      for (; j < line.length && line[j] !== '"'; j++) {
        if (line[j] === '\\' && j + 1 < line.length) j++
        word += line[j]
      }
      inWord = true
      i = j
    } else if (c === '\\') {
      if (line[i + 1] !== '\n') { word += line[i + 1] ?? ''; inWord = true }
      i++
    } else if (c === '#' && !inWord) {
      const end = line.indexOf('\n', i)
      i = (end < 0 ? line.length : end) - 1
    } else if (c === '>' || c === '<' || (c === '&' && line[i + 1] === '>')) {
      // A redirection: the fd before it (`2>`) and its target after are no part of the command.
      if (/^\d+$/.test(word)) { word = ''; inWord = false } else endWord()
      let j = i
      while (j < line.length && /[<>&]/.test(line[j]!)) j++
      const op = line.slice(i, j)
      if (op.endsWith('&')) while (j < line.length && /[\d-]/.test(line[j]!)) j++
      else target = op.startsWith('<<') && op !== '<<<' ? 'heredoc' : 'file'
      if (line[j] === '-' && op.startsWith('<<')) j++
      i = j - 1
    } else if (c === '\n' || c === ';' || c === '&' || c === '|' || c === '(' || c === ')') {
      endCommand()
      // A heredoc's body runs from the next line to its delimiter alone on a line: text, not commands.
      if (c === '\n' && heredocs.length) {
        let at = i + 1
        while (heredocs.length) {
          const delimiter = heredocs.shift()!
          for (;;) {
            const end = line.indexOf('\n', at)
            const text = line.slice(at, end < 0 ? line.length : end)
            at = end < 0 ? line.length : end + 1
            if (text.trim() === delimiter || end < 0) break
          }
        }
        i = at - 1
      }
    } else if (/\s/.test(c)) {
      endWord()
    } else {
      word += c
      inWord = true
    }
  }
  endCommand()
  return commands
}

// ── Looking past wrappers ──────────────────────────────────────────────────────────────────────────────────────────

const base = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const isOption = (word: string) => word.startsWith('-') && word !== '-' && word !== '--'
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

/**
 * Its words past `options` (a set of those taking a value, the rest taken as flags): the first that isn't an option
 * on, and anything after a `--`.
 */
function pastOptions(words: string[], valued: readonly string[] = []): string[] {
  let i = 0
  while (i < words.length) {
    const w = words[i]!
    if (w === '--') return words.slice(i + 1)
    if (!isOption(w)) break
    i += valued.includes(w) ? 2 : 1
  }
  return words.slice(i)
}

/** Shells, and the flags of theirs that take a value. */
const SHELLS = ['sh', 'bash', 'zsh', 'dash', 'fish', 'ksh']
/** Commands that run the rest of their words as a command, with the options of theirs that take a value. */
const WRAPPERS: Record<string, readonly string[]> = {
  env: ['-u', '--unset', '-C', '--chdir', '-S', '--split-string'],
  timeout: ['-s', '--signal', '-k', '--kill-after'],
  gtimeout: ['-s', '--signal', '-k', '--kill-after'],
  nice: ['-n', '--adjustment'],
  nohup: [], time: [], exec: [], command: [], builtin: [], caffeinate: ['-t', '-w'], sudo: ['-u', '-g', '-h', '-p', '-C'],
  npx: ['-p', '--package', '-c', '--call'], pnpx: [], bunx: ['-p', '--package'], unbuffer: [], stdbuf: [], chronic: [],
  xargs: ['-n', '--max-args', '-I', '-L', '--max-lines', '-P', '--max-procs', '-d', '--delimiter', '-E', '-s', '--max-chars', '-a', '--arg-file'],
  watch: ['-n', '--interval', '-d', '--differences'],
}
/** The shell's own words before a command (`if pnpm test; then`, `do pnpm build`, `! pnpm test`, `{ pnpm test; }`). */
const RESERVED = new Set(['if', 'then', 'elif', 'else', 'do', 'while', 'until', '!', '{', 'time'])
/** Options that make a push or a deploy not one: a dry run, or the command's help. */
const NOT_REALLY = ['--dry-run', '--help']
const SSH_VALUED = ['-B', '-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J', '-L', '-l', '-m', '-O', '-o', '-p', '-Q', '-R', '-S', '-W', '-w']

/**
 * A simple command's words past what only wraps it: the shell's own words, `VAR=x`, and commands that run the rest of
 * their words (`env -u X`, `timeout 600`, `nice`, `npx`…) with their options. Not into a shell or ssh's command string.
 */
export function unwrapped(words: string[]): string[] {
  let rest = words
  for (;;) {
    while (rest.length && (ASSIGNMENT.test(rest[0]!) || RESERVED.has(rest[0]!))) rest = rest.slice(1)
    const name = rest[0] === undefined ? undefined : base(rest[0])
    if (!name || !(name in WRAPPERS) || name === 'watch') return rest
    let after = pastOptions(rest.slice(1), WRAPPERS[name])
    if (name === 'timeout' || name === 'gtimeout') after = after.slice(1)
    rest = after
  }
}

/** What a simple command is at, past what wraps it. */
function intentOfWords(words: string[], depth: number): Intent | undefined {
  let rest = words
  while (rest.length && (ASSIGNMENT.test(rest[0]!) || RESERVED.has(rest[0]!))) rest = rest.slice(1)
  if (!rest.length) return undefined
  const [first, ...args] = rest as [string, ...string[]]
  const name = base(first)

  if (name in WRAPPERS) {
    let after = pastOptions(args, WRAPPERS[name])
    if (name === 'env') {
      // `env -S 'cmd args'` gives the command as one string.
      const split = args.findIndex((a) => a === '-S' || a === '--split-string')
      if (split >= 0 && args[split + 1]) return intentOf(args[split + 1]!, depth + 1)
      while (after.length && ASSIGNMENT.test(after[0]!)) after = after.slice(1)
    }
    if (name === 'timeout' || name === 'gtimeout') after = after.slice(1)
    // `watch` runs its words as one line, in a shell.
    if (name === 'watch') return after.length ? intentOf(after.join(' '), depth + 1) : undefined
    if (name === 'npx' && args.some((a) => a === '-c' || a === '--call')) {
      const call = args[args.findIndex((a) => a === '-c' || a === '--call') + 1]
      return call ? intentOf(call, depth + 1) : undefined
    }
    return intentOfWords(after, depth)
  }
  if (SHELLS.includes(name)) {
    // `zsh -ilc "…"`: the string is the command; `bash deploy.sh`: the script.
    const flags = args.filter(isOption)
    const after = pastOptions(args, ['-o', '+o', '-O'])
    if (flags.some((f) => !f.startsWith('--') && f.includes('c'))) return after[0] ? intentOf(after[0], depth + 1) : undefined
    return after[0] ? scriptIntent(after[0]) : undefined
  }
  if (name === 'ssh') {
    const [host, ...command] = pastOptions(args, SSH_VALUED)
    if (!host) return undefined
    if (host.startsWith('dokku@')) return 'deploy'
    return command.length ? intentOf(command.join(' '), depth + 1) : undefined
  }
  const intent = RULES[name]?.(args, depth) ?? (first.includes('/') || /\.(sh|bash|zsh|mjs|cjs|js|ts|py|rb)$/.test(first) ? scriptIntent(first) : undefined)
  return (intent === 'push' || intent === 'deploy') && args.some((a) => NOT_REALLY.includes(a)) ? undefined : intent
}

// ── The rules ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** What a script, a task or a make target is at, by its name: `test:unit`, `smoke`, `build`, `deploy.sh`, `typecheck`. */
export function scriptIntent(name: string): Intent | undefined {
  const whole = base(name).toLowerCase().replace(/\.(sh|bash|zsh|mjs|cjs|js|ts|py|rb)$/, '')
  // Deploying only as the whole name or before a `:` (`release`, `release:prod`): `release-notes` writes notes.
  if (/^(deploy|release|publish|ship)(:|$)/.test(whole)) return 'deploy'
  const head = whole.split(/[:._\-/ ]/)[0] ?? ''
  if (['test', 'tests', 'spec', 'specs', 'e2e', 'smoke', 'look', 'showcase', 'typecheck', 'check', 'checks', 'lint', 'verify'].includes(head)) return 'test'
  if (['build', 'compile', 'bundle', 'dist', 'package'].includes(head)) return 'build'
  if (['install', 'deps'].includes(head)) return 'install'
  return undefined
}

type Rule = (args: string[], depth: number) => Intent | undefined
const sub = (args: string[], valued: readonly string[] = []) => pastOptions(args, valued)
/** The rule for a command whose first word (past options) says what it does. */
const bySub = (table: Record<string, Intent>, valued: readonly string[] = []): Rule => (args) => {
  const [s] = sub(args, valued)
  return s ? table[s] : undefined
}
const always = (intent: Intent): Rule => () => intent

/** pnpm, npm, yarn and bun: their own commands, a script they run, or a binary they run. */
function packageManager(manager: 'pnpm' | 'npm' | 'yarn' | 'bun'): Rule {
  const valued = manager === 'npm' ? ['-w', '--workspace', '--prefix', '-C'] : ['--filter', '-F', '-C', '--dir', '--cwd', '--prefix']
  return (args, depth) => {
    const [s, ...rest] = sub(args, valued)
    if (s === undefined) return manager === 'yarn' && !args.length ? 'install' : undefined
    if (['install', 'i', 'add', 'ci', 'update', 'up', 'upgrade', 'remove', 'rm', 'uninstall', 'link'].includes(s)) return 'install'
    if (['publish', 'release'].includes(s)) return 'deploy'
    if (['test', 't', 'tst'].includes(s)) return 'test'
    if (s === 'pack') return 'build'
    if (manager === 'bun' && s === 'build') return 'build'
    if (['run', 'run-script', 'rum', 'urn'].includes(s)) {
      const [script] = sub(rest, valued)
      return script ? scriptIntent(script) : undefined
    }
    if (['exec', 'x', 'dlx'].includes(s)) return intentOfWords(sub(rest, ['-p', '--package', '-c']), depth)
    // `pnpm smoke`, `pnpm vitest related`, `bun scripts/x.ts`: a script of the package's, or a binary of its (npm runs
    // neither without `run` or `exec`).
    if (manager === 'npm') return undefined
    return scriptIntent(s) ?? intentOfWords([s, ...rest], depth)
  }
}

/** An interpreter running a file (`node scripts/check.ts`), a module (`python -m pytest`) or its own test runner. */
function interpreter(valued: readonly string[]): Rule {
  return (args, depth) => {
    if (args.includes('--test')) return 'test'
    const m = args.indexOf('-m')
    if (m >= 0 && args[m + 1]) return intentOfWords(args.slice(m + 1), depth)
    const [file] = sub(args, valued)
    return file ? scriptIntent(file) : undefined
  }
}

const RULES: Record<string, Rule> = {
  // Version control: pushing, and landing (a fast-forward merge: a rebase or another merge may as well be catching
  // up). A push to a PaaS's remote deploys; a dry run (`-n`) does nothing.
  git: (args) => {
    const [s, ...rest] = sub(args, ['-C', '-c', '--git-dir', '--work-tree', '--namespace'])
    if (s === 'push') {
      if (rest.includes('-n')) return undefined
      const [remote] = sub(rest, ['-o', '--push-option', '--repo', '--receive-pack', '--exec'])
      return remote && ['dokku', 'heroku', 'piku', 'production', 'prod'].includes(remote) ? 'deploy' : 'push'
    }
    if (s === 'merge' && rest.includes('--ff-only') && !rest.some((a) => ['--abort', '--continue', '--quit'].includes(a))) return 'land'
    return undefined
  },
  op: (args, depth) => {
    const [s, ...rest] = sub(args, ['--account', '--config', '--encoding'])
    return s === 'run' ? intentOfWords(pastOptions(rest, ['--env-file']), depth) : undefined
  },
  direnv: (args, depth) => {
    const [s, , ...command] = sub(args)
    return s === 'exec' ? intentOfWords(command, depth) : undefined
  },
  nix: (args, depth) => {
    const [s, ...rest] = sub(args)
    const c = rest.findIndex((a) => a === '-c' || a === '--command')
    return (s === 'develop' || s === 'shell') && c >= 0 ? intentOfWords(rest.slice(c + 1), depth) : undefined
  },
  gh: (args) => {
    const [s, verb] = sub(args, ['-R', '--repo'])
    if (s === 'pr' && verb === 'merge') return 'land'
    if (s === 'release' && verb === 'create') return 'deploy'
    return undefined
  },

  pnpm: packageManager('pnpm'), npm: packageManager('npm'), yarn: packageManager('yarn'), bun: packageManager('bun'),

  // Test runners, type checkers and linters: checks, all of them.
  vitest: (args) => sub(args)[0] === 'bench' ? undefined : 'test',
  jest: always('test'), mocha: always('test'), ava: always('test'), tap: always('test'), uvu: always('test'),
  karma: always('test'), pytest: always('test'), 'py.test': always('test'), tox: always('test'), nox: always('test'),
  rspec: always('test'), phpunit: always('test'), pest: always('test'), bats: always('test'), ctest: always('test'),
  playwright: bySub({ test: 'test' }), cypress: bySub({ run: 'test' }),
  mypy: always('test'), pyright: always('test'), ruff: bySub({ check: 'test' }), eslint: always('test'),
  oxlint: always('test'), biome: bySub({ check: 'test', lint: 'test', ci: 'test' }), shellcheck: always('test'),
  swiftlint: always('test'), rubocop: always('test'), 'vue-tsc': always('test'), 'svelte-check': always('test'),
  tsc: (args) => args.includes('--noEmit') || args.includes('--noemit') ? 'test' : 'build',
  tsgo: (args) => args.includes('--noEmit') ? 'test' : 'build',

  // Builds.
  vite: bySub({ build: 'build' }), next: bySub({ build: 'build' }), nuxt: bySub({ build: 'build', generate: 'build' }),
  astro: bySub({ build: 'build', check: 'test' }), 'electron-vite': bySub({ build: 'build' }),
  esbuild: always('build'), webpack: always('build'), rollup: always('build'), tsup: always('build'),
  tsdown: always('build'), 'electron-builder': always('build'), 'electron-forge': bySub({ make: 'build', package: 'build', publish: 'deploy' }),
  cargo: bySub({ test: 'test', nextest: 'test', check: 'test', clippy: 'test', build: 'build', publish: 'deploy', install: 'install', fetch: 'install' }),
  go: bySub({ test: 'test', vet: 'test', build: 'build', get: 'install', install: 'install', mod: 'install' }),
  swift: bySub({ test: 'test', build: 'build', package: 'install' }),
  xcodebuild: (args) => args.includes('test') || args.includes('test-without-building') ? 'test' : 'build',
  dotnet: bySub({ test: 'test', build: 'build', publish: 'deploy', restore: 'install' }),
  mvn: (args) => weightiest(args.map((a) => ({ test: 'test', verify: 'test', package: 'build', install: 'build', deploy: 'deploy' } as Record<string, Intent>)[a])),
  gradle: (args) => weightiest(args.map((a) => ({ test: 'test', check: 'test', build: 'build', assemble: 'build', publish: 'deploy' } as Record<string, Intent>)[a])),
  gradlew: (args) => RULES.gradle!(args, 0),
  docker: (args) => {
    const [s, verb] = sub(args, ['-H', '--host', '--context', '-c', '--config'])
    return s === 'push' ? 'deploy' : s === 'build' || (s === 'buildx' && verb === 'build') ? 'build' : undefined
  },
  // Task runners: what their target is called.
  make: (args) => { const targets = sub(args, ['-C', '-f', '-j', '--directory', '--file']); return targets.length ? weightiest(targets.map(scriptIntent)) : 'build' },
  just: (args) => { const [t] = sub(args, ['-f', '--justfile', '-d', '--working-directory']); return t ? scriptIntent(t) : undefined },
  turbo: (args) => { const [s, ...tasks] = sub(args); return s === 'run' ? weightiest(tasks.filter((t) => !isOption(t)).map(scriptIntent)) : s ? scriptIntent(s) : undefined },
  nx: (args) => { const [s, t] = sub(args); return s === 'run' || s === 'run-many' ? undefined : s ? scriptIntent(s === 'affected' && t ? t : s) : undefined },
  task: (args) => { const [t] = sub(args, ['-d', '--dir', '-t', '--taskfile']); return t ? scriptIntent(t) : undefined },
  rake: (args) => { const [t] = sub(args); return t ? scriptIntent(t) : 'test' },
  mise: (args, depth) => {
    const [s, ...rest] = sub(args, ['-C', '--cd', '-E', '--env'])
    if (s === 'install' || s === 'i') return 'install'
    if (s === 'run' || s === 'r') { const [t] = sub(rest); return t ? scriptIntent(t) : undefined }
    if (s === 'exec' || s === 'x') return intentOfWords(rest.slice(rest.indexOf('--') + 1), depth)
    return undefined
  },
  rails: bySub({ test: 'test', 'test:system': 'test', spec: 'test' }),
  bundle: (args, depth) => {
    const [s, ...rest] = sub(args)
    return s === undefined || s === 'install' || s === 'update' ? 'install' : s === 'exec' ? intentOfWords(rest, depth) : undefined
  },
  mix: bySub({ test: 'test', compile: 'build', 'deps.get': 'install', 'hex.publish': 'deploy' }),
  uv: (args, depth) => {
    const [s, ...rest] = sub(args, ['--directory', '--project', '-p', '--python'])
    if (s === 'sync' || s === 'add' || s === 'pip' || s === 'lock') return 'install'
    if (s === 'build') return 'build'
    if (s === 'publish') return 'deploy'
    if (s === 'run') return intentOfWords(sub(rest, ['--with', '-p', '--python', '--package']), depth)
    return undefined
  },
  poetry: (args, depth) => {
    const [s, ...rest] = sub(args, ['-C', '--directory'])
    return s === 'install' || s === 'add' ? 'install' : s === 'build' ? 'build' : s === 'publish' ? 'deploy' : s === 'run' ? intentOfWords(rest, depth) : undefined
  },
  pip: bySub({ install: 'install' }), pip3: bySub({ install: 'install' }), brew: bySub({ install: 'install', bundle: 'install' }),
  gem: bySub({ install: 'install', push: 'deploy', build: 'build' }), pod: bySub({ install: 'install' }),
  composer: bySub({ install: 'install', require: 'install', update: 'install' }),
  node: interpreter(['-r', '--require', '--import', '--loader', '-e', '--eval']), tsx: interpreter([]), 'ts-node': interpreter([]),
  python: interpreter(['-c', '-W', '-X']), python3: interpreter(['-c', '-W', '-X']), ruby: interpreter(['-r', '-I', '-e']),
  deno: (args) => {
    const [s, ...rest] = sub(args)
    if (s === 'test' || s === 'check' || s === 'lint') return 'test'
    if (s === 'compile' || s === 'bundle') return 'build'
    if (s === 'deploy' || s === 'publish') return 'deploy'
    if (s === 'install') return 'install'
    if (s === 'task' || s === 'run') { const [t] = sub(rest, ['-A']); return t ? scriptIntent(t) : undefined }
    return undefined
  },

  // Deploys.
  wrangler: (args) => {
    const [s, verb] = sub(args, ['-c', '--config', '-e', '--env', '--cwd'])
    return s === 'deploy' || s === 'publish' || ((s === 'pages' || s === 'versions') && verb === 'deploy') ? 'deploy' : undefined
  },
  cf: bySub({ deploy: 'deploy' }),
  fly: bySub({ deploy: 'deploy' }), flyctl: bySub({ deploy: 'deploy' }),
  dokku: always('deploy'),
  kamal: bySub({ deploy: 'deploy', redeploy: 'deploy', setup: 'deploy', rollback: 'deploy' }),
  vercel: (args) => {
    const [s] = sub(args, ['--scope', '-S', '--token', '-t', '--cwd', '-A', '--local-config', '-e', '--env', '-b', '--build-env'])
    return s === undefined || s === 'deploy' || args.includes('--prod') ? 'deploy' : undefined
  },
  netlify: bySub({ deploy: 'deploy' }), firebase: bySub({ deploy: 'deploy' }), serverless: bySub({ deploy: 'deploy' }),
  sls: bySub({ deploy: 'deploy' }), cap: (args) => args.includes('deploy') ? 'deploy' : undefined,
  terraform: bySub({ apply: 'deploy' }), tofu: bySub({ apply: 'deploy' }), pulumi: bySub({ up: 'deploy' }),
  kubectl: bySub({ apply: 'deploy', rollout: 'deploy', set: 'deploy' }), helm: bySub({ upgrade: 'deploy', install: 'deploy' }),
  eas: bySub({ build: 'build', submit: 'deploy', update: 'deploy' }),
  deployctl: bySub({ deploy: 'deploy' }),
  superego: (args) => {
    const [s, verb] = sub(args)
    return s === 'machines' && verb === 'update' ? 'deploy' : s === 'extension' && verb === 'test' ? 'test' : undefined
  },
}
