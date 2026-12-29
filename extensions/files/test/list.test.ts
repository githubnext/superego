import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { snippet } from '../src/snippet.ts'
import { listFiles } from '../src/daemon.ts'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'superego-files-')) })
afterEach(() => rm(dir, { recursive: true, force: true }))

const put = async (files: Record<string, string>) => {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(dir, path, '..'), { recursive: true })
    await writeFile(join(dir, path), content)
  }
}

it("lists a repository's files as git does: tracked and new, not ignored", async () => {
  execFileSync('git', ['init', '-q', dir])
  await put({ '.gitignore': 'dist/\n', 'src/a.ts': '', 'README.md': '', 'dist/out.js': '', 'new.txt': '' })
  execFileSync('git', ['-C', dir, 'add', 'src', 'README.md', '.gitignore'])
  expect(await listFiles(dir)).toEqual({ files: ['.gitignore', 'new.txt', 'README.md', 'src/a.ts'], truncated: false })
})

it('walks a plain folder, leaving out dependencies and hidden folders', async () => {
  await put({ 'notes/a.md': '', 'b.md': '', 'node_modules/x/index.js': '', '.obsidian/app.json': '', '.env': '' })
  expect(await listFiles(dir)).toEqual({ files: ['.env', 'b.md', 'notes/a.md'], truncated: false })
})

it('returns only bounded lines of listed, regular source in the thread folder', async () => {
  execFileSync('git', ['init', '-q', dir])
  await put({ '.gitignore': 'ignored.ts', 'ignored.ts': 'hidden', 'src/a.ts': 'a\nb\nc\nd\ne\nf\n' + 'g'.repeat(200),
    '.env.ts': 'hidden', 'credentials.ts': 'hidden', 'huge.js': 'x'.repeat(300_000), 'binary.ts': 'a\0b', 'bad.ts': '-----BEGIN RSA PRIVATE KEY-----' })
  await symlink('credentials.ts', join(dir, 'alias.ts'))
  await symlink(tmpdir(), join(dir, 'outside'))
  const listed = () => listFiles(dir)
  expect(await snippet(dir, 'src/a.ts', undefined, listed)).toEqual({ start: 1, lines: ['a', 'b', 'c', 'd', 'e'] })
  expect(await snippet(dir, 'src/a.ts', 5, listed)).toEqual({ start: 3, lines: ['c', 'd', 'e', 'f', 'g'.repeat(160)] })
  for (const path of ['ignored.ts', '.env.ts', 'credentials.ts', 'alias.ts', 'huge.js', 'binary.ts', 'bad.ts']) {
    expect(await snippet(dir, path, 1, listed), path).toBeNull()
  }
  const escaped = `outside/${basename(dir)}/src/a.ts`
  for (const path of [escaped, '../src/a.ts', join(dir, 'src/a.ts')]) expect(await snippet(dir, path, 1, async () => ({ files: [path] }))).toBeNull()
})
