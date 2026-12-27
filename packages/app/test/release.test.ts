// What `pnpm release` publishes where: one repository for every URL, and the Linux feed only after its packages.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { driveLinuxRun, findRun, watchNpmRun, type Gh, linuxSigningKey, processGh, readGhJson, readGhText, linuxUploads, missingLinuxAssets, publicKeyInSource, releaseArgs, releaseNotes, releaseRepo, releaseUrls, remoteSignArgs, type WorkflowRun } from '../src/release.ts'
import { checkRelease } from '../../../app/scripts/release-checks.ts'
import { macArtifactName } from '../src/package.ts'
import { generateUpdateKey, parseSecretKey, verifyFile } from '../src/update-signature.ts'

describe('release checks', () => {
  const tree = mkdtempSync(join(tmpdir(), 'release-checks-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: tree, encoding: 'utf8' }).trim()
  let commit: string
  beforeAll(() => {
    git('init', '-q')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '--no-gpg-sign', '--allow-empty', '-qm', 'candidate')
    commit = git('rev-parse', 'HEAD')
  })
  afterAll(() => rmSync(tree, { recursive: true, force: true }))

  it('starts remote smoke alongside install', async () => {
    const calls: string[][] = []
    const checks = checkRelease(tree, commit, true, async (cwd, ...args) => {
      expect(cwd).toBe(tree)
      calls.push(args)
    })
    expect(calls).toEqual([['install', '--frozen-lockfile'], ['smoke:remote', commit, '--force']])
    await checks
    expect(calls.slice(2)).toEqual([['typecheck'], ['test', '--force']])
  })

  it('drains remote smoke on setup failure', async () => {
    await expect(checkRelease(tree, commit, true, async (_, command) => {
      if (command === 'smoke:remote') await Promise.resolve()
      throw new Error(command)
    })).rejects.toThrow(/install.*smoke:remote/)
  })

  it('requires the published tag and checked-out commit for npm, except on dry runs', () => {
    const workflow = readFileSync(new URL('../../../.github/workflows/release-npm.yml', import.meta.url), 'utf8')
    const gate = workflow.split('- name: Verify the gated release before publishing')[1]!.split('- uses:')[0]!
    expect(gate).toContain('if: ${{ !inputs.dry_run }}')
    const script = gate.split('run: |')[1]!
    const verify = (receipt: string) => spawnSync('bash', ['-ec', `gh() { echo "$RECEIPT"; }\n${script}`], {
      cwd: tree, env: { ...process.env, TAG: 'v1.0.0', RECEIPT: receipt },
    }).status
    expect(verify(`v1.0.0 ${commit}`)).toBe(0)
    expect(verify(`v2.0.0 ${commit}`)).toBe(1)
    expect(verify('v1.0.0 old')).toBe(1)
    expect(verify('')).toBe(1)
  })

  it.each(['test', 'smoke:remote'])('blocks publication if %s fails', async failed => {
    await expect(checkRelease(tree, commit, true, async (_, command) => {
      if (command === failed) throw new Error(`${command} failed`)
    })).rejects.toThrow(`${failed} failed`)
  })

  it('refuses a different commit or a tree dirtied by the tests', async () => {
    await expect(checkRelease(tree, 'wrong', true, async () => {})).rejects.toThrow('Expected clean wrong')
    const extra = join(tree, 'unexpected')
    try {
      await expect(checkRelease(tree, commit, true, async (_, command) => {
        if (command === 'test') writeFileSync(extra, '')
      })).rejects.toThrow('unexpected')
    } finally {
      rmSync(extra, { force: true })
    }
  })

  it('keeps --no-publish builds local, including each Linux runner', async () => {
    const calls: string[] = []
    await checkRelease(tree, commit, false, async (_, command) => { calls.push(command) })
    expect(calls).toEqual(['install', 'typecheck'])
  })
})

describe('releaseRepo', () => {
  it("is the repository of the app config's updateFeed", () => {
    expect(releaseRepo('https://github.com/githubnext/superego/releases/latest/download/update.json')).toBe('githubnext/superego')
    expect(releaseRepo('https://github.com/me/superego-fork/releases/latest/download/update.json')).toBe('me/superego-fork')
  })

  it("refuses a feed that isn't a GitHub repository's newest release's", () => {
    expect(() => releaseRepo(undefined)).toThrow(/updateFeed \(none\)/)
    expect(() => releaseRepo('https://example.com/update.json')).toThrow(/isn't a GitHub repository's newest release's update.json/)
    expect(() => releaseRepo('https://github.com/me/repo/releases/download/v1.0.0/update.json')).toThrow()
  })
})

describe('releaseUrls', () => {
  it("puts the feeds and the files they name in the one repository, a fork's too", () => {
    const urls = releaseUrls(releaseRepo('https://github.com/me/fork/releases/latest/download/update.json'), 'v0.3.0')
    expect(urls.macFeed).toBe('https://github.com/me/fork/releases/latest/download/update.json')
    expect(urls.feedFolder).toBe('https://github.com/me/fork/releases/latest/download/')
    expect(urls.file('Superego-linux-x64.AppImage')).toBe('https://github.com/me/fork/releases/download/v0.3.0/Superego-linux-x64.AppImage')
  })
})

describe('linuxUploads', () => {
  it('uploads the packages, then the feed on its own, each replacing what a partial run left', () => {
    const uploads = linuxUploads({
      repo: 'githubnext/superego', tag: 'v0.3.0',
      packages: ['/dist/Superego-linux-x64.AppImage', '/dist/Superego-0.3.0-linux-x64.tar.gz', '/dist/Superego-linux-x64.AppImage.sig'], feed: '/dist/latest-linux.yml',
    })
    expect(uploads).toEqual([
      ['release', 'upload', 'v0.3.0', '/dist/Superego-linux-x64.AppImage', '/dist/Superego-0.3.0-linux-x64.tar.gz', '/dist/Superego-linux-x64.AppImage.sig', '--clobber', '--repo', 'githubnext/superego'],
      ['release', 'upload', 'v0.3.0', '/dist/latest-linux.yml', '--clobber', '--repo', 'githubnext/superego'],
    ])
    expect(uploads[0]!.some((arg) => arg.endsWith('.yml'))).toBe(false)
  })

  it('refuses an AppImage without its signature', () => {
    expect(() => linuxUploads({ repo: 'r/r', tag: 'v1.0.0', packages: ['/dist/Superego-linux-x64.AppImage'], feed: '/dist/latest-linux.yml' }))
      .toThrow('/dist/Superego-linux-x64.AppImage has no signature beside it (/dist/Superego-linux-x64.AppImage.sig): the app would refuse it as an update.')
  })
})

describe('releaseArgs', () => {
  it('takes the version, --no-publish and --signing-key <file> in any order', () => {
    expect(releaseArgs(['v0.3.0'])).toEqual({ version: '0.3.0', publish: true, linux: 'wait', arch: 'both' })
    expect(releaseArgs(['--signing-key', '/keys/update.key', '0.3.0', '--no-publish'])).toEqual({ version: '0.3.0', publish: false, signingKeyFile: '/keys/update.key', linux: 'wait', arch: 'both' })
    expect(releaseArgs(['0.3.0', '--signing-key=/keys/update.key'])).toEqual({ version: '0.3.0', publish: true, signingKeyFile: '/keys/update.key', linux: 'wait', arch: 'both' })
  })

  it('takes --no-wait-linux, and --linux-only with --arch', () => {
    expect(releaseArgs(['0.3.0', '--no-wait-linux'])).toMatchObject({ linux: 'no-wait', arch: 'both' })
    expect(releaseArgs(['0.13.0', '--linux-only', '--arch', 'arm64'])).toMatchObject({ version: '0.13.0', linux: 'only', arch: 'arm64' })
    expect(releaseArgs(['--arch=x64', '--linux-only', '--no-wait-linux', '0.13.0'])).toMatchObject({ linux: 'only', arch: 'x64' })
    expect(releaseArgs(['0.13.0', '--linux-run', '123'])).toMatchObject({ linux: 'only', linuxRun: '123' })
    expect(releaseArgs(['0.13.0', '--no-publish', '--out', '/tmp/packages'])).toMatchObject({ publish: false, out: '/tmp/packages' })
  })

  it('refuses an unknown option or architecture', () => {
    expect(() => releaseArgs(['0.3.0', '--no-wait'])).toThrow('Unknown option --no-wait.')
    expect(() => releaseArgs(['0.3.0', '--linux-only', '--arch', 'riscv'])).toThrow('--arch is both, x64 or arm64, not riscv.')
    expect(() => releaseArgs(['0.3.0', '--linux-run', 'latest'])).toThrow("--linux-run is a run's id, not latest.")
  })
})

describe('linuxSigningKey', () => {
  const key = generateUpdateKey()
  const files: Record<string, string> = { '/keys/update.key': key.secretKey }
  const options = { env: {}, appPublicKey: key.publicKey, parse: parseSecretKey, readFile: (path: string) => { if (!(path in files)) throw new Error(`ENOENT: ${path}`); return files[path]! } }

  it('is the file --signing-key names, or the key in SUPEREGO_UPDATE_SIGNING_KEY', () => {
    expect(linuxSigningKey({ ...options, file: '/keys/update.key' })).toBe(key.secretKey)
    expect(linuxSigningKey({ ...options, file: undefined, env: { SUPEREGO_UPDATE_SIGNING_KEY: key.secretKey } })).toBe(key.secretKey)
  })

  it('refuses the release without one, saying how to give it', () => {
    expect(() => linuxSigningKey({ ...options, file: undefined })).toThrow(/^Linux updates are signed, and there's no signing key: pass --signing-key <file>, or put the key in SUPEREGO_UPDATE_SIGNING_KEY/)
    expect(() => linuxSigningKey({ ...options, file: '/keys/missing.key' })).toThrow("The signing key can't be read (ENOENT: /keys/missing.key).")
    expect(() => linuxSigningKey({ ...options, file: undefined, env: { SUPEREGO_UPDATE_SIGNING_KEY: 'not a key' } })).toThrow(/^The signing key isn't usable/)
  })

  it("refuses a key that isn't the one the app trusts", () => {
    expect(() => linuxSigningKey({ ...options, file: '/keys/update.key', appPublicKey: generateUpdateKey().publicKey })).toThrow(/^The signing key isn't the one the app trusts/)
  })

  it('reads the app\'s key from update-key.ts as the commit has it', () => {
    expect(publicKeyInSource(`// …\nexport const UPDATE_PUBLIC_KEY = \`${key.publicKey}\`\n`)).toBe(key.publicKey)
  })
})


const run = (id: number, fields: Partial<WorkflowRun> = {}): WorkflowRun => ({
  databaseId: id, displayTitle: 'Release Linux v0.13.0', event: 'release', headSha: 'abc', status: 'queued', createdAt: `2026-01-01T00:00:${String(id).padStart(2, '0')}Z`, ...fields,
})

describe('findRun', () => {
  it('takes the newest exact title, commit and event, never a prefix or dispatch', () => {
    const runs = [run(1), run(2), run(3, { event: 'workflow_dispatch' }), run(4, { headSha: 'old' }), run(5, { displayTitle: 'Release Linux v0.13.01' })]
    expect(findRun(runs, { displayTitle: 'Release Linux v0.13.0', headSha: 'abc' })?.databaseId).toBe(2)
    expect(findRun(runs, { displayTitle: 'Release Linux v0.13.0', headSha: 'new' })).toBeUndefined()
  })
})

const stale = (workflow: string) => [
  run(51, { displayTitle: `Release ${workflow} v0.12.0`, status: 'completed', conclusion: 'success' }),
  run(52, { displayTitle: `Release ${workflow} v0.13.0-beta`, status: 'completed', conclusion: 'failure' }),
]

describe('watchNpmRun', () => {
  const runs = JSON.stringify([...stale('npm'), run(7, { displayTitle: 'Release npm v0.13.0', headSha: 'old' }), run(8, { displayTitle: 'Release npm v0.13.0', url: 'https://github.com/o/r/actions/runs/8' })])
  const lines: string[] = []
  const options = { repo: 'o/r', tag: 'v0.13.0', published: 'abc', sleep: async () => {}, log: (line: string) => lines.push(line), findAttempts: 2 }

  it("watches the release's run to its end", async () => {
    const watched: string[][] = []
    let listed = 0
    const read = (args: string[]) => {
      expect(args.join(' ')).toContain('--workflow release-npm.yml --event release')
      expect(args.at(-1)?.split(',')).toContain('displayTitle')
      return ++listed === 1 ? JSON.stringify(stale('npm')) : runs
    }
    await watchNpmRun({ ...options, gh: { read, stream: (args) => { watched.push(args) } } })
    expect(watched).toEqual([['run', 'watch', '8', '--repo', 'o/r', '--exit-status']])
    expect(lines).toEqual(['Release npm for v0.13.0: https://github.com/o/r/actions/runs/8', 'v0.13.0 is on npm.'])
  })

  it('never watches or reports success for another tag on the same commit', async () => {
    const effects: unknown[] = []
    await expect(watchNpmRun({ ...options, log: line => effects.push(line), gh: { read: () => JSON.stringify(stale('npm')), stream: args => effects.push(args) } }))
      .rejects.toThrow('No Release npm run')
    expect(effects).toEqual([])
  })

  it('fails saying where, and how to publish it again', async () => {
    await expect(watchNpmRun({ ...options, gh: { read: () => runs, stream: () => { throw new Error('exit 1') } } }))
      .rejects.toThrow('Release npm failed for v0.13.0: https://github.com/o/r/actions/runs/8 (gh run view 8 --repo o/r --log-failed). Once it\'s fixed: gh workflow run release-npm.yml --repo o/r -f version=0.13.0')
    await expect(watchNpmRun({ ...options, published: 'new', gh: { read: () => runs, stream: () => {} } }))
      .rejects.toThrow('No Release npm run for v0.13.0 showed up in 10s')
  })
})

const app = { name: 'Superego' } as Parameters<typeof missingLinuxAssets>[0]['app']
const x64 = ['Superego-linux-x64.AppImage', 'Superego-linux-x64.AppImage.sig', 'Superego-0.13.0-linux-x64.tar.gz', 'install-wsl.ps1', 'latest-linux.yml']
const arm64 = ['Superego-linux-arm64.AppImage', 'Superego-linux-arm64.AppImage.sig', 'Superego-0.13.0-linux-arm64.tar.gz', 'latest-linux-arm64.yml']

it('links the packaged ZIP in both places but adds downloads only on GitHub', () => {
  const zip = macArtifactName(app, '0.19.0', 'arm64')
  expect(zip).toBe('Superego-0.19.0-mac-arm64.zip')
  const notes = '**Upgrade first.**\n\n### Core\n\n- New'
  const { github, feed } = releaseNotes(releaseUrls('me/fork', 'v0.19.0'), '0.19.0', zip, notes)
  const url = `https://github.com/me/fork/releases/download/v0.19.0/${zip}`
  const guide = 'https://github.com/me/fork/blob/v0.19.0/docs/getting-started.md'
  expect(github).toMatch(/^## Downloads/)
  expect(github).toContain(`macOS (Apple Silicon) ZIP](${url})`)
  expect(github).toContain('Linux (x64 and arm64)')
  expect(github).toContain('Windows (WSL)')
  expect(Array.from(github.matchAll(/\]\(([^)]+)\)/g), match => match[1])).toEqual([url, `${guide}#superego-on-linux`, `${guide}#superego-on-windows-wsl`])
  expect(github.endsWith(`## What's new\n\n${notes}\n`)).toBe(true)
  expect(JSON.parse(feed).releases[0].updateTo).toMatchObject({ url, notes })
})

describe('missingLinuxAssets', () => {
  it("is what the architectures' packages lack", () => {
    expect(missingLinuxAssets({ app, version: '0.13.0', arches: ['x64', 'arm64'], assets: ['update.json', ...x64, ...arm64] })).toEqual([])
    expect(missingLinuxAssets({ app, version: '0.13.0', arches: ['x64', 'arm64'], assets: x64 })).toEqual(arm64)
    expect(missingLinuxAssets({ app, version: '0.13.0', arches: ['arm64'], assets: arm64 })).toEqual([])
    expect(missingLinuxAssets({ app, version: '0.13.0', arches: ['x64'], assets: x64.slice(0, 3) })).toEqual(['install-wsl.ps1', 'latest-linux.yml'])
  })
})

describe('gh reads', () => {
  /**
   * A fake gh: prints `output` for any arguments, behind ESC[s (a terminal's save-cursor) the first `prefixed` times,
   * and writes the environment it ran in to env.txt.
   */
  function fakeGh(output: string, prefixed: number) {
    const dir = mkdtempSync(join(tmpdir(), 'superego-fake-gh-'))
    const command = join(dir, 'gh')
    writeFileSync(command, [
      '#!/bin/sh',
      `cd ${JSON.stringify(dir)}`,
      'env > env.txt',
      'n=$(cat count 2>/dev/null || echo 0); echo $((n + 1)) > count',
      `if [ "$n" -lt ${prefixed} ]; then printf '\\033[s'; fi`,
      `printf '%s\\n' '${output}'`,
    ].join('\n'))
    chmodSync(command, 0o755)
    const env = () => Object.fromEntries(readFileSync(join(dir, 'env.txt'), 'utf8').split('\n').filter(Boolean).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]))
    const count = () => existsSync(join(dir, 'count')) ? Number(readFileSync(join(dir, 'count'), 'utf8')) : 0
    return { gh: processGh({ cwd: dir, command, env: { PATH: process.env.PATH, GH_FORCE_TTY: '1', CLICOLOR_FORCE: '1' } }), env, count }
  }

  it('reads gh with nothing but its output asked for: no update notice, prompt, spinner, colour, pager or terminal', () => {
    const { gh, env } = fakeGh('[]', 0)
    expect(readGhJson(gh, ['run', 'list', '--json', 'databaseId'])).toEqual([])
    expect(env()).toMatchObject({ GH_NO_UPDATE_NOTIFIER: '1', GH_PROMPT_DISABLED: '1', GH_SPINNER_DISABLED: '1', NO_COLOR: '1', CLICOLOR: '0', GH_PAGER: 'cat' })
    expect(env()).not.toHaveProperty('GH_FORCE_TTY')
    expect(env()).not.toHaveProperty('CLICOLOR_FORCE')
  })

  it('asks again when gh prints an escape sequence before its output once', () => {
    const { gh, count } = fakeGh('[{"databaseId":42}]', 1)
    expect(readGhJson(gh, ['run', 'list', '--json', 'databaseId'])).toEqual([{ databaseId: 42 }])
    expect(count()).toBe(2)
    const text = fakeGh('o/r', 1)
    expect(readGhText(text.gh, ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'])).toBe('o/r')
    expect(text.count()).toBe(2)
  })

  it('says what gh printed, escaped, when it does so twice', () => {
    const json = fakeGh('[]', 2)
    let message = ''
    try {
      readGhJson(json.gh, ['run', 'list', '--json', 'databaseId'])
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toContain("gh run list --json databaseId printed what can't be read, twice:")
    expect(message).toContain('it printed "\\u001b[s[]"')
    expect(message).not.toContain('\x1b')
    expect(json.count()).toBe(2)
    expect(() => readGhText(fakeGh('o/r', 2).gh, ['repo', 'view', '--jq', '.nameWithOwner'])).toThrow('it printed "\\u001b[so/r"')
  })

  it('finds the published run though its first listing has an escape sequence before it', async () => {
    let listed = 0
    const runs = JSON.stringify([{ databaseId: 42, displayTitle: 'Release Linux v0.13.0', event: 'release', headSha: 'abc', status: 'completed', createdAt: '2026-01-01T00:00:00Z' }])
    const lines: string[] = []
    await driveLinuxRun({
      gh: { read: () => ++listed === 1 ? `\x1b[s${runs}` : runs, stream: () => {} },
      repo: 'o/r', tag: 'v0.13.0', commit: 'abc', readReceipt: () => '', app, arch: 'both', start: 'published', wait: false, downloads: '/dl', publish: () => {}, sleep: async () => {}, log: (line) => lines.push(line),
    })
    expect(listed).toBe(2)
    expect(lines.at(-1)).toMatch(/--linux-run 42$/)
  })
})

describe('driveLinuxRun', () => {
  /** gh, mocked: each call recorded, answered by `answer` (by its args joined); `stream` fails for what `fails` names. */
  function mockGh(answer: (args: string) => string, fails: string[] = []) {
    const calls: string[] = []
    const gh: Gh = {
      read: (args) => { calls.push(args.join(' ')); return answer(args.join(' ')) },
      stream: (args) => { calls.push(args.join(' ')); if (fails.includes(args[1]!)) throw new Error('exit 1') },
    }
    return { gh, calls }
  }
  const options = {
    repo: 'o/r', tag: 'v0.13.0', commit: 'abc', app, downloads: '/dl', sleep: async () => {}, log: () => {}, interval: 0,
    readReceipt: (path: string) => path.includes('arm64') ? 'v0.13.0 abc arm64' : 'v0.13.0 abc x64',
  }
  const answer = (runs: () => WorkflowRun[], assets: string[] = [...x64, ...arm64]) => (args: string) => {
    if (args.startsWith('run list')) return JSON.stringify(runs())
    if (args.startsWith('release view')) return assets.join('\n')
    throw new Error(`unexpected gh ${args}`)
  }

  it("finds the published run, watches it, downloads its packages, publishes each architecture's and checks the release", async () => {
    let listed = 0
    const { gh, calls } = mockGh(answer(() => ++listed < 3 ? stale('Linux') : [...stale('Linux'), run(42, { headSha: 'abc', url: 'https://run/42' })]))
    const published: [string, string[]][] = []
    await driveLinuxRun({ ...options, gh, arch: 'both', start: 'published', wait: true, publish: (arch, files) => published.push([arch, files]) })
    expect(calls[0]).toMatch(/--workflow release-linux.yml --event release .*displayTitle/)
    expect(calls.filter((call) => !call.startsWith('run list'))).toEqual([
      'run watch 42 --repo o/r --exit-status',
      'run download 42 --repo o/r --dir /dl/superego-linux-x64 --name superego-linux-x64',
      'run download 42 --repo o/r --dir /dl/superego-linux-arm64 --name superego-linux-arm64',
      'release view v0.13.0 --repo o/r --json assets --jq .assets[].name',
    ])
    expect(published).toEqual([
      ['x64', ['/dl/superego-linux-x64/Superego-linux-x64.AppImage', '/dl/superego-linux-x64/Superego-0.13.0-linux-x64.tar.gz', '/dl/superego-linux-x64/install-wsl.ps1']],
      ['arm64', ['/dl/superego-linux-arm64/Superego-linux-arm64.AppImage', '/dl/superego-linux-arm64/Superego-0.13.0-linux-arm64.tar.gz']],
    ])
  })

  it('does not watch, download or publish if only other tags appear', async () => {
    const { gh, calls } = mockGh(answer(() => stale('Linux')))
    await expect(driveLinuxRun({ ...options, gh, arch: 'both', start: 'published', wait: true, publish: () => { throw new Error('published') } })).rejects.toThrow('No Release Linux run')
    expect(calls.every(call => call.startsWith('run list'))).toBe(true)
  })

  it.each(['', 'v0.13.0 old arm64', 'v0.12.0 abc arm64', 'v0.13.0 abc x64'])('rejects a bad second artifact before signing either (%s)', async receipt => {
    for (const start of ['dispatch', { run: '77' }] as const) {
      const { gh } = mockGh(() => '{"workflow_run_id":77}')
      const published: string[] = []
      await expect(driveLinuxRun({ ...options, gh, arch: 'both', start, wait: true,
        readReceipt: path => path.endsWith('arm64/candidate.txt') ? receipt : options.readReceipt(path),
        publish: arch => published.push(arch),
      })).rejects.toThrow('Expected v0.13.0 abc arm64')
      expect(published).toEqual([])
    }
  })

  it('uses the returned dispatch id even when another identical build starts later', async () => {
    let dispatched = false
    const { gh, calls } = mockGh((args) => {
      if (args.startsWith('api ') || args.startsWith('workflow run')) {
        dispatched = true
        return JSON.stringify({ workflow_run_id: 6 })
      }
      return answer(() => (dispatched ? [5, 6, 7] : [5]).map(id => run(id, { event: 'workflow_dispatch', displayTitle: 'Release Linux 0.13.0 (arm64)' })), arm64)(args)
    })
    const published: string[] = []
    await driveLinuxRun({ ...options, gh, arch: 'arm64', start: 'dispatch', wait: true, publish: (arch) => published.push(arch) })
    expect(calls).toHaveLength(4)
    expect(calls).toContain('api repos/o/r/actions/workflows/release-linux.yml/dispatches -f ref=main -f inputs[version]=0.13.0 -f inputs[arch]=arm64 -F return_run_details=true')
    expect(calls).toContain('run watch 6 --repo o/r --exit-status')
    expect(calls).toContain('run download 6 --repo o/r --dir /dl/superego-linux-arm64 --name superego-linux-arm64')
    expect(published).toEqual(['arm64'])
  })

  it.each(['', '{}', '{"workflow_run_id":0}'])('never repeats or guesses a dispatch without a valid ID (%s)', async output => {
    const { gh, calls } = mockGh(() => output)
    await expect(driveLinuxRun({ ...options, gh, arch: 'both', start: 'dispatch', wait: true, publish: () => {} })).rejects.toThrow(/run ID/)
    expect(calls).toHaveLength(1)
  })

  it('takes the run --linux-run names', async () => {
    const { gh, calls } = mockGh(answer(() => []))
    await driveLinuxRun({ ...options, gh, arch: 'both', start: { run: '77' }, wait: true, publish: () => {} })
    expect(calls[0]).toBe('run watch 77 --repo o/r --exit-status')
  })

  it('leaves the run with --no-wait-linux', async () => {
    const lines: string[] = []
    const { gh, calls } = mockGh(answer(() => [run(42)]))
    await driveLinuxRun({ ...options, gh, arch: 'both', start: 'published', wait: false, publish: () => { throw new Error('published') }, log: (line) => lines.push(line) })
    expect(calls.every((call) => call.startsWith('run list'))).toBe(true)
    expect(lines.at(-1)).toMatch(/pnpm release 0.13.0 --linux-run 42$/)
  })

  it('says what failed: no run, a failed run, its download, publishing, or packages missing', async () => {
    const drive = (gh: Gh, publish = () => {}) => driveLinuxRun({ ...options, gh, arch: 'both', start: 'published', wait: true, findAttempts: 3, publish })
    const runs = () => [run(42, { url: 'https://run/42' })]
    await expect(drive(mockGh(answer(() => [])).gh)).rejects.toThrow('No Release Linux run for v0.13.0 showed up')
    await expect(drive(mockGh(answer(runs), ['watch']).gh)).rejects.toThrow('Release Linux failed for v0.13.0: https://run/42 (gh run view 42 --repo o/r --log-failed).')
    await expect(drive(mockGh(answer(runs), ['download']).gh)).rejects.toThrow("Downloading Release Linux's x64 packages failed (superego-linux-x64 of https://run/42).")
    await expect(drive(mockGh(answer(runs)).gh, () => { throw new Error('Signing failed.') })).rejects.toThrow('Signing failed.')
    await expect(drive(mockGh(answer(runs, x64)).gh)).rejects.toThrow('v0.13.0 lacks Superego-linux-arm64.AppImage, Superego-linux-arm64.AppImage.sig, Superego-0.13.0-linux-arm64.tar.gz, latest-linux-arm64.yml after uploading its Linux packages: https://run/42')
  })
})

describe('remoteSignArgs', () => {
  it("signs what it's given on its stdin with the key there, by this checkout's code, whatever the names' quotes", () => {
    const dir = mkdtempSync(join(tmpdir(), "sign it's-"))
    const key = generateUpdateKey()
    writeFileSync(join(dir, 'update.key'), key.secretKey)
    const appImage = join(dir, 'Superego-linux-x64.AppImage')
    writeFileSync(appImage, Buffer.from('an AppImage, as far as signing goes'))
    const src = new URL('../src/', import.meta.url)
    const args = remoteSignArgs({
      host: 'workbox', keyFile: join(dir, 'update.key'), repoDir: new URL('../../..', import.meta.url).pathname, name: 'Superego-linux-x64.AppImage',
      sources: { updateSignature: readFileSync(new URL('update-signature.ts', src), 'utf8'), signUpdate: readFileSync(new URL('sign-update.ts', src), 'utf8') },
    })
    expect(args.slice(0, 3)).toEqual(['-o', 'BatchMode=yes', 'workbox'])
    // What ssh runs there, run here by a shell as sshd would.
    const signature = execFileSync('sh', ['-c', args[3]!], { stdio: [openSync(appImage, 'r'), 'pipe', 'inherit'], encoding: 'utf8' })
    expect(() => verifyFile(appImage, signature, key.publicKey)).not.toThrow()
    expect(signature).toContain('file:Superego-linux-x64.AppImage')
  })

  it('reads a key under ~ from the home folder there', () => {
    const args = remoteSignArgs({ host: 'h', keyFile: '~/.config/superego/update-signing.key', repoDir: 'dev/superego', name: 'a', sources: { updateSignature: '', signUpdate: '' } })
    expect(args[3]).toContain("'~/.config/superego/update-signing.key'")
    expect(args[3]).toContain('key=$HOME/${key#"~/"}')
  })
})
