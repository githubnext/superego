import { execFileSync, spawn } from 'node:child_process'

export async function stage<T>(name: string, work: () => T | Promise<T>) {
  const started = performance.now()
  console.log(`release: ${name}`)
  try {
    return await work()
  } finally {
    console.log(`release: ${name} took ${((performance.now() - started) / 1000).toFixed(1)}s`)
  }
}

export function assertCandidate(tree: string, commit: string) {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: tree, encoding: 'utf8' }).trim()
  const head = git('rev-parse', 'HEAD')
  const changes = git('status', '--porcelain', '--untracked-files=normal')
  if (head !== commit || changes) throw new Error(`Expected clean ${commit} in ${tree}, found ${head} ${changes}`)
}

/** Force both full suites, not remembered passes on similar inputs. Drain both before returning the tree. */
export async function checkRelease(tree: string, commit: string, publish: boolean, run = pnpm) {
  async function local() {
    await run(tree, 'install', '--frozen-lockfile')
    await run(tree, 'typecheck')
    if (publish) {
      assertCandidate(tree, commit)
      await run(tree, 'test', '--force')
    }
  }
  if (!publish) return local()
  // smoke-remote.ts sends the git commit and needs no installed dependencies here.
  assertCandidate(tree, commit)
  const results = await Promise.allSettled([local(), run(tree, 'smoke:remote', commit, '--force')])
  const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
  if (failures.length) throw new Error(`Release checks failed on ${commit}: ${failures.join('; ')}`)
  assertCandidate(tree, commit)
}

function pnpm(cwd: string, command: string, ...flags: string[]) {
  const args = [command, ...flags]
  const name = `pnpm ${args.join(' ')}`
  return stage(name, () => new Promise<void>((resolve, reject) => {
    const env = command === 'smoke:remote' ? { ...process.env, SUPEREGO_SMOKE_HOST: 'workbox' } : process.env
    const child = spawn('pnpm', args, { cwd, stdio: 'inherit', env })
    child.on('error', reject)
    child.on('close', (code, signal) => code === 0 ? resolve() : reject(new Error(`${name}: ${signal ?? `exit ${code}`}`)))
  }))
}
