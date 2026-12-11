// The rule table behind a lane's badge: what a command line is at, past what wraps it; a running task's; a lane's.
import { describe, expect, it } from 'vitest'
import { commandsOf, intentOf, intentOfProcess, laneIntent, scriptIntent, type Intent } from '../intent.ts'

const cases = (intent: Intent | undefined, lines: string[]) => it.each(lines)(`${intent ?? 'nothing'}: %s`, (line) => {
  expect(intentOf(line)).toBe(intent)
})

describe('a command line', () => {
  cases('test', [
    'pnpm test',
    'pnpm test packages/cli',
    'pnpm vitest related --run profiles/lead/board.tsx',
    'pnpm exec vitest run',
    'npx vitest --run',
    'vitest run',
    'pnpm typecheck',
    'pnpm smoke',
    'pnpm showcase lead',
    'env -u ELECTRON_RUN_AS_NODE -u ELECTRON_RENDERER_URL pnpm smoke 2>&1 | tail -40',
    'app/test/look.sh /tmp/look lead',
    'bash app/test/look.sh /tmp/look lead',
    'npm test',
    'npm run test:unit -- --watch=false',
    'yarn jest',
    'jest --ci',
    'pytest -q tests/',
    'python -m pytest',
    'uv run pytest',
    'cargo test --workspace',
    'go test ./...',
    'swift test',
    'node --test',
    'node test/smoke.mjs',
    'tsc --noEmit -p .',
    'make test',
    'bundle exec rspec',
    'bin/rails test',
    'superego extension test office',
    'pnpm --filter @superegotools/app test',
    'pnpm -r test',
    'mise run test',
    'deno test -A',
  ])
  cases('build', [
    'pnpm build',
    'npm run build:app',
    'vite build',
    'pnpm exec vite build',
    'tsc -b',
    'cargo build --release',
    'go build ./cmd/x',
    'docker build -t x .',
    'make',
    'xcodebuild -scheme App',
  ])
  cases('push', [
    'git push',
    'git push -u origin HEAD',
    'git -C ../main push origin main',
    'git commit -qm "Fix it" && git push',
  ])
  cases('land', [
    'git merge --ff-only superego/lane-1',
    'git -C /Users/me/dev/superego merge --ff-only superego/lane-1',
    'gh pr merge 12 --squash',
  ])
  cases('deploy', [
    'wrangler deploy',
    'npx wrangler pages deploy dist',
    'cf deploy',
    'fly deploy --remote-only',
    'flyctl deploy',
    'dokku apps:list',
    'ssh dokku@apps.example.com ps:rebuild app',
    'git push dokku main',
    'kamal deploy',
    'vercel --prod',
    'vercel deploy --prod',
    'superego machines update workbox',
    'pnpm release',
    'npm publish',
    'cargo publish',
    './deploy.sh production',
    'gh release create v1.2.0',
    'docker push ghcr.io/me/app:latest',
    'terraform apply -auto-approve',
    'pnpm build && wrangler deploy',
  ])
  cases('install', [
    'pnpm install',
    'pnpm i',
    'npm i',
    'npm ci',
    'yarn',
    'bun install',
    'pip install -r requirements.txt',
    'uv sync',
    'bundle install',
    'brew install jq',
    'go mod download',
  ])
  cases(undefined, [
    '',
    'ls -la',
    'git status && git log --oneline -5',
    'git diff main...HEAD',
    'cat package.json',
    'sleep 3',
    'pnpm dev',
    'vite',
    'wrangler dev',
    'echo "git push"',
    'grep -rn "pnpm test" .',
    'rg "wrangler deploy" docs',
    'npm start',
    'vercel env pull',
    'gh pr create --fill',
    'pnpm vitest bench',
    // Catching up, or getting out of one: not landing.
    'git rebase main',
    'git fetch && git rebase origin/main',
    'git rebase --abort',
    'git rebase --continue',
    'git rebase --skip',
    'git merge --abort',
    'git merge origin/main',
    // Writing notes isn't releasing.
    'pnpm release-notes',
    'node scripts/release-notes.ts',
    // A dry run or a command's help does nothing.
    'git push --dry-run',
    'git push -n origin main',
    'helm install --dry-run app ./chart',
    './deploy.sh --help',
    'npm publish --dry-run',
  ])
  cases('deploy', ['pnpm release:prod', 'node scripts/deploy.ts'])
})

describe("the shell's own words", () => {
  cases('test', ['if pnpm test; then echo ok; fi', '! pnpm test', '{ pnpm test; }', 'while pnpm test; do sleep 1; done', 'time pnpm test'])
  cases('push', ['if pnpm test; then git push; fi'])
  cases('build', ['for p in a b; do pnpm build; done'])
})

describe('past what wraps the command', () => {
  cases('test', [
    'timeout 600 pnpm smoke',
    'timeout -s KILL 10m pnpm test',
    'CI=1 pnpm test',
    'env CI=1 FORCE_COLOR=0 pnpm test',
    'nice -n 10 pnpm test',
    'zsh -ilc "pnpm test"',
    "bash -lc 'cd ~/dev/app && pnpm test'",
    "ssh workbox 'cd ~/scratch/x && zsh -ilc \"pnpm vitest --run\"'",
    'ssh -p 2222 -i ~/.ssh/key workbox pnpm test',
    'cd /Users/me/.superego/worktrees/abc/lead-board-intent-badges-on-lanes-deploy-53854c && env -u ELECTRON_RUN_AS_NODE -u ELECTRON_RENDERER_URL pnpm smoke',
    'cd packages/app; pnpm test',
    '(cd packages/app && pnpm test)',
    'set -e\ncd packages/app\npnpm test 2>&1 | tail -20',
    'pnpm install && pnpm test',
    'sleep 3 || pnpm smoke',
    'pnpm test > /tmp/out.txt 2>&1; echo done',
    'pnpm test &> /tmp/out.txt',
    'cd a && \\\n  pnpm test',
  ])
  cases('test', [
    'git rebase main && pnpm typecheck',
    'ls packages | xargs -I {} pnpm --filter {} test',
    'watch -n 5 pnpm test',
    "watch 'pnpm test'",
    'op run --env-file=.env -- pnpm test',
    'op run -- pnpm test',
    'direnv exec . pnpm test',
    'nix develop -c pnpm test',
    'nix develop --command cargo test',
  ])
  cases('push', ["pnpm test && git push # ship it"])
  cases(undefined, [
    'ssh workbox',
    'timeout 5 sleep 3',
    "zsh -ilc 'ls'",
    // A heredoc's body is text, not commands.
    "cat > notes.md <<'EOF'\ngit push\nwrangler deploy\nEOF\nls",
    'cat > notes.md <<-EOF\n\tpnpm release\n\tEOF',
  ])
  it('still reads commands after a heredoc', () => {
    expect(intentOf("cat > notes.md <<'EOF'\nhello\nEOF\ngit push")).toBe('push')
  })
})

it('splits a command line into its commands, as words', () => {
  expect(commandsOf(`cd "a b" && FOO='x y' pnpm test 2>&1 | tail -5; echo \\$done # done`)).toEqual([
    ['cd', 'a b'], ['FOO=x y', 'pnpm', 'test'], ['tail', '-5'], ['echo', '$done'],
  ])
})

it('names scripts and targets by what they are at', () => {
  expect(scriptIntent('test:e2e')).toBe('test')
  expect(scriptIntent('smoke-test')).toBe('test')
  expect(scriptIntent('build.mjs')).toBe('build')
  expect(scriptIntent('scripts/release.sh')).toBe('deploy')
  expect(scriptIntent('dev')).toBeUndefined()
})

describe('a process', () => {
  const task = { command: 'env -u X pnpm smoke', kind: 'task', state: 'running' }
  it('counts while a task of that intent runs', () => {
    expect(intentOfProcess(task)).toBe('test')
    expect(intentOfProcess({ ...task, state: 'starting' })).toBe('test')
  })
  it("doesn't once it has ended, nor for a server", () => {
    expect(intentOfProcess({ ...task, state: 'exited' })).toBeUndefined()
    expect(intentOfProcess({ ...task, state: 'failed' })).toBeUndefined()
    expect(intentOfProcess({ ...task, kind: 'server', command: 'pnpm vitest' })).toBeUndefined()
  })
  it('goes by its name when its command says nothing', () => {
    expect(intentOfProcess({ ...task, command: './run.sh', name: 'tests' })).toBe('test')
    expect(intentOfProcess({ ...task, command: './run.sh', name: 'dev' })).toBeUndefined()
  })
})

describe("a lane's intent", () => {
  const smoke = { command: 'pnpm smoke', kind: 'task', state: 'running', name: 'smoke' }
  const build = { command: 'pnpm build', kind: 'task', state: 'running' }
  const deploy = { command: 'wrangler deploy', kind: 'task', state: 'running' }
  it("is its tool call's first", () => {
    expect(laneIntent('push', [smoke])).toEqual({ intent: 'push' })
  })
  it("else its weightiest running task's, with the task", () => {
    expect(laneIntent(undefined, [build, smoke])).toEqual({ intent: 'test', process: smoke })
    expect(laneIntent(undefined, [smoke, deploy, build])).toEqual({ intent: 'deploy', process: deploy })
  })
  it('is none without either', () => {
    expect(laneIntent(undefined, [{ ...smoke, state: 'exited' }])).toBeUndefined()
    expect(laneIntent(undefined)).toBeUndefined()
  })
})
