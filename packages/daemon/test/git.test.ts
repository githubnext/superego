import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkoutOf, clearCheckoutCache, git, projectRootOf } from '../src/git.ts'

describe('checkoutOf and projectRootOf', () => {
  const dirs: string[] = []
  afterEach(async () => {
    clearCheckoutCache()
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
  })

  async function scratch(prefix: string) {
    const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
    dirs.push(dir)
    return dir
  }

  it('resolves normal repos and subdirectories without spawning git', async () => {
    const repo = await scratch('superego-git-repo-')
    await git(repo, ['init'])
    const nested = join(repo, 'a', 'b', 'c')
    await mkdir(nested, { recursive: true })

    expect(await checkoutOf(repo)).toEqual({ top: repo, root: repo })
    expect(await checkoutOf(nested)).toEqual({ top: repo, root: repo })
    expect(await projectRootOf(nested)).toBe(repo)
    // Inside .git itself is not a work tree.
    expect(await checkoutOf(join(repo, '.git'))).toBeUndefined()
  })

  it('resolves linked worktrees to top=worktree and root=main checkout', async () => {
    const base = await scratch('superego-git-wt-')
    const main = join(base, 'main')
    const wt = join(base, 'wt-feature')
    await mkdir(main)
    await git(main, ['init'])
    await git(main, ['config', 'user.email', 'test@example.com'])
    await git(main, ['config', 'user.name', 'Test'])
    await writeFile(join(main, 'README.md'), 'hello\n')
    await git(main, ['add', 'README.md'])
    await git(main, ['commit', '-m', 'init'])
    await git(main, ['worktree', 'add', '-b', 'feature', wt])

    const wtSub = join(wt, 'sub', 'dir')
    await mkdir(wtSub, { recursive: true })

    expect(await checkoutOf(wt)).toEqual({ top: wt, root: main })
    expect(await checkoutOf(wtSub)).toEqual({ top: wt, root: main })
    expect(await projectRootOf(wtSub)).toBe(main)
  })

  it('returns undefined for non-git and bare repositories', async () => {
    const plain = await scratch('superego-git-none-')
    expect(await checkoutOf(plain)).toBeUndefined()
    expect(await projectRootOf(plain)).toBe(plain)

    const bare = await scratch('superego-git-bare-')
    await git(bare, ['init', '--bare'])
    expect(await checkoutOf(bare)).toBeUndefined()
    expect(await projectRootOf(bare)).toBe(bare)
  })

  it('resolves submodules to their own top and root', async () => {
    const base = await scratch('superego-git-sub-')
    const subOrigin = join(base, 'sub-origin')
    const superRepo = join(base, 'super')
    await mkdir(subOrigin)
    await mkdir(superRepo)
    await git(subOrigin, ['init'])
    await git(subOrigin, ['config', 'user.email', 'test@example.com'])
    await git(subOrigin, ['config', 'user.name', 'Test'])
    await writeFile(join(subOrigin, 'file.txt'), 'sub\n')
    await git(subOrigin, ['add', 'file.txt'])
    await git(subOrigin, ['commit', '-m', 'init'])

    await git(superRepo, ['init'])
    await git(superRepo, ['config', 'user.email', 'test@example.com'])
    await git(superRepo, ['config', 'user.name', 'Test'])
    await git(superRepo, ['-c', 'protocol.file.allow=always', 'submodule', 'add', subOrigin, 'deps/sub'])

    const sub = join(superRepo, 'deps', 'sub')
    expect(await checkoutOf(sub)).toEqual({ top: sub, root: sub })
    expect(await projectRootOf(sub)).toBe(sub)
  })
})
