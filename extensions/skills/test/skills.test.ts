import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, open, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { frontMatter, listSkills, mentionedSkills, type Skill } from '../src/skills.ts'

const skill = (name: string): Skill => ({ name, description: '', path: `/s/${name}/SKILL.md`, manual: false })

describe('skills', () => {
  it('reads front matter: plain, quoted and folded values, and the body after it', () => {
    const { data, body } = frontMatter('---\nname: a\ndescription: >-\n  one\n  two\nhint: "x: y"\n---\n\nBody\n')
    expect(data).toEqual({ name: 'a', description: 'one two', hint: 'x: y' })
    expect(body).toBe('\nBody\n')
    expect(frontMatter('no front matter').body).toBe('no front matter')
  })
  it('finds skills a message names, once each, leaving other $words alone', () => {
    const skills = [skill('commit'), skill('pr')]
    expect(mentionedSkills('$commit then /skill:pr, $commit again. $HOME costs $5 a$pr', skills).map((s) => s.name)).toEqual(['commit', 'pr'])
    expect(mentionedSkills('end with $pr.', skills).map((s) => s.name)).toEqual(['pr'])
    expect(mentionedSkills('/commit is a path-like word', skills)).toEqual([])
  })
})

describe('listing skills', () => {
  let dir: string
  let skills: string
  const problem = vi.fn<(problem: string) => void>()
  beforeEach(async () => {
    problem.mockReset()
    dir = await mkdtemp(join(tmpdir(), 'superego-skills-list-'))
    skills = join(dir, 'repo', '.agents', 'skills')
    await add('good', '---\nname: good\n---\n')
  })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })
  const add = async (name: string, source?: string | Buffer) => {
    await mkdir(join(skills, name), { recursive: true })
    if (source !== undefined) await writeFile(join(skills, name, 'SKILL.md'), source)
    return join(skills, name, 'SKILL.md')
  }
  const names = async () => (await listSkills(join(dir, 'none'), [], join(dir, 'repo'), problem)).map((s) => s.name)

  it('takes what is no skill for none, and says nothing: no SKILL.md, a stray file, a link to nothing, a folder', async () => {
    await add('empty')
    await writeFile(join(skills, 'README.md'), 'Not a skill.')
    await add('gone')
    await symlink(join(dir, 'nowhere'), join(skills, 'gone', 'SKILL.md'))
    await mkdir(join(skills, 'folder', 'SKILL.md'), { recursive: true })
    expect(await names()).toEqual(['good'])
    expect(problem).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform === 'win32')('passes over a pipe, never opening it', async () => {
    const pipe = await add('pipe')
    execFileSync('mkfifo', ['-m', '600', pipe])
    // Opened to read and write, a pipe doesn't wait: one a list were stuck on is let go of as this closes.
    const listed = await Promise.race([names(), new Promise((done) => setTimeout(() => done('stuck'), 2_000))])
    await (await open(pipe, 'r+')).close()
    expect(listed).toEqual(['good'])
  })

  it('lists every skill, however many or long, reading no further than its front matter', async () => {
    for (let i = 0; i < 600; i++) await add(`many-${i}`, '---\n---\n')
    await add('long', `---\nname: long\ndescription: Long.\n---\n${'x'.repeat(2 * 1024 * 1024)}`)
    // Across the chunks it's read in, one ending within a character and one within the closing line.
    await add('wide', `---\nname: wide\ndescription: ${'é'.repeat(10_000)}\n---\n`)
    const start = '---\nname: cut\nnote: '
    await add('cut', `${start}${'x'.repeat(8 * 1024 - start.length - 4)}\n---more\ndescription: After.\n---\n`)
    const bytes = vi.spyOn(Buffer, 'concat')
    const listed = await listSkills(join(dir, 'none'), [], join(dir, 'repo'), problem)
    const most = Math.max(...bytes.mock.results.map((r) => (r.value as Buffer).length))
    bytes.mockRestore()
    expect(listed).toHaveLength(604)
    expect(most).toBeLessThan(64 * 1024)
    expect(listed.find((s) => s.name === 'wide')!.description).toBe('é'.repeat(10_000))
    expect(listed.find((s) => s.name === 'cut')!.description).toBe('After.')
    expect(problem).not.toHaveBeenCalled()
  })

  it('says which front matter has no end in sight', async () => {
    const path = await add('endless', `---\nname: endless\n${'x'.repeat(300 * 1024)}\n`)
    expect(await names()).toEqual(['good'])
    expect(problem.mock.calls).toEqual([[expect.stringContaining(`${path} can't be read: its front matter doesn't end`)]])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)("says what it can't read, and lists the rest", async () => {
    const path = await add('locked', '---\nname: locked\n---\n')
    await chmod(path, 0o000)
    expect(await names()).toEqual(['good'])
    expect(problem.mock.calls).toEqual([[expect.stringMatching(/locked\/SKILL\.md can't be read: EACCES/)]])
    problem.mockReset()
    await chmod(skills, 0o000)
    expect(await names()).toEqual([])
    expect(problem.mock.calls).toEqual([[expect.stringMatching(/\.agents\/skills can't be read: EACCES/)]])
    await chmod(skills, 0o755)
  })
})
