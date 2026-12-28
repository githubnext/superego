// The skills extension against a real daemon (the echo model): the agent told what each skill is for, a named skill
// sent with the message, the list the composer completes from, and all of it gone when a machine turns skills off.
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DaemonExtension } from '@superegotools/daemon'
import { blockErrors, DATA_VIEWS, MESSAGE_ENTRY, type DataViewInfo } from '@superegotools/protocol'
import { testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import skills, { skillsExtension } from '../src/daemon.ts'

// The daemon's folder: the agents' skills in agents/skills, its user profile in profiles/default.
let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'superego-skills-'))
  const skill = async (name: string, front: string, body: string) => {
    await mkdir(join(dir, 'agents', 'skills', name), { recursive: true })
    await writeFile(join(dir, 'agents', 'skills', name, 'SKILL.md'), `---\n${front}\n---\n\n${body}\n`)
  }
  await skill('commit', 'name: commit\ndescription: >-\n  Write commit\n  messages.', '# Commits\nImperative subjects.')
  await skill('secret', 'name: secret\ndescription: Only by name.\ndisable-model-invocation: true', 'Hush.')
})
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const open = (extension: DaemonExtension = skills) => testDaemon({ extensions: [extension], dataDir: dir, model: 'echo' })

/** Send a new thread `text` and wait for the answer: what the agent was given, and the message as it went in. */
async function send(daemon: TestDaemon, text: string, cwd = dir) {
  const thread = await daemon.thread(text, { cwd })
  const all = await daemon.transcript(thread.id)
  const user = (JSON.parse(all) as { kind: string; model?: { content: string | { type: string; text?: string }[] }[] }[]).find((e) => e.kind === MESSAGE_ENTRY)!.model![0]!
  return { all, content: user.content }
}

it('offers the skills to the agent, sends one a message names, and lists them for the composer', async () => {
  const daemon = await open()
  expect(await daemon.call('skills.list', {})).toEqual([
    { name: 'commit', description: 'Write commit messages.' }, { name: 'secret', description: 'Only by name.', manual: true },
  ])
  // To browse, as a data view the window draws: offered beside the thread, not placed.
  const views = await daemon.watch<DataViewInfo[]>(DATA_VIEWS)
  expect(views.value).toEqual([{ id: 'skills.view', extension: 'skills', title: 'Skills', icon: 'sparkle', context: 'window', fits: ['beside'], method: 'skills.view' }])
  expect(await daemon.call('skills.view', {})).toEqual([{ type: 'list', items: [
    { title: '$commit', subtitle: 'Write commit messages.' }, { title: '$secret', subtitle: 'Only by name.', detail: 'by name' },
  ] }])
  expect(blockErrors(await daemon.call('skills.view', {}), { by: 'extension', extension: 'skills', thread: false })).toEqual([])
  const { all, content } = await send(daemon, 'do $commit and /skill:secret, not $HOME')
  // The agent is told what each skill is for and where it is, but not about one kept to being named.
  expect(all).toContain(`<skill name=\\"commit\\" location=\\"${join(dir, 'agents', 'skills', 'commit', 'SKILL.md')}\\">Write commit messages.</skill>`)
  expect(all).not.toContain('Only by name.')
  const blocks = content as { type: string; text?: string }[]
  expect(blocks[0]!.text).toBe('do $commit and /skill:secret, not $HOME')
  expect(blocks).toHaveLength(3)
  expect(blocks[1]!.text).toMatch(/^<skill name="commit" [^]*Imperative subjects\.\n<\/skill>$/)
  expect(blocks[1]!.text).not.toContain('description:')
  expect(blocks[2]!.text).toContain('Hush.')
  await daemon.close()
})

it('switched off on a machine, sends a named skill as plain words and offers none', async () => {
  const daemon = await open()
  await daemon.call('settings.set', { key: 'extensions.skills', value: false })
  const { all, content } = await send(daemon, 'do $commit')
  expect(content).toBe('do $commit')
  expect(all).not.toContain('Write commit messages.')
  await daemon.close()
})

it("keeps `without: ['skills', 'agents-md']` working: two extensions, each left out by its own name", async () => {
  await writeFile(join(dir, 'AGENTS.md'), 'This project uses pnpm.')
  const profile = async (without: string[]) => {
    await mkdir(join(dir, 'profiles', 'default'), { recursive: true })
    await writeFile(join(dir, 'profiles', 'default', 'profile.ts'), `import { defineProfile } from 'superego'\nexport default defineProfile({ without: ${JSON.stringify(without)} })\n`)
  }
  await profile(['skills', 'agents-md'])
  const daemon = await open()
  const both = await send(daemon, 'do $commit')
  expect(both.content).toBe('do $commit')
  expect(both.all).not.toContain('Write commit messages.')
  expect(both.all).not.toContain('This project uses pnpm.')
  // Either one alone leaves the other.
  await profile(['agents-md'])
  const skillsOnly = await send(daemon, 'do $commit')
  expect(skillsOnly.all).toContain('Write commit messages.')
  expect(skillsOnly.all).not.toContain('This project uses pnpm.')
  await profile(['skills'])
  const agentsOnly = await send(daemon, 'do $commit')
  expect(agentsOnly.content).toBe('do $commit')
  expect(agentsOnly.all).toContain('This project uses pnpm.')
  await daemon.close()
})

it("offers the app's own skills from where they are, a skill of the same name in the agents' folder before them", async () => {
  const own = async (folder: string, name: string, description: string) => {
    await mkdir(join(dir, 'app', folder), { recursive: true })
    await writeFile(join(dir, 'app', folder, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\nRead guide.md beside this.\n`)
    return join(dir, 'app', folder)
  }
  const daemon = await open(skillsExtension({ own: [await own('skill', 'superego', 'Use and extend Superego.'), await own('other', 'commit', 'The app\'s commits.')] }))
  expect(await daemon.call('skills.list', {})).toEqual([
    { name: 'commit', description: 'Write commit messages.' }, { name: 'secret', description: 'Only by name.', manual: true }, { name: 'superego', description: 'Use and extend Superego.' },
  ])
  const { all, content } = await send(daemon, 'build it with $superego')
  expect(all).toContain(`<skill name=\\"superego\\" location=\\"${join(dir, 'app', 'skill', 'SKILL.md')}\\">Use and extend Superego.</skill>`)
  expect((content as { text?: string }[])[1]!.text).toContain(`paths in it are relative to ${join(dir, 'app', 'skill')}.\n\nRead guide.md beside this.`)
  await daemon.close()
})

/** A skill in the `.agents/skills` of `root`: its folder. */
async function projectSkill(root: string, name: string, front: string, body: string) {
  const folder = join(root, '.agents', 'skills', name)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'SKILL.md'), `---\nname: ${name}\n${front}\n---\n\n${body}\n`)
  return folder
}

it("takes a project's skills in its threads, the nearest first and before the machine's: the same ones listed, told the agent and sent", async () => {
  const repo = join(dir, 'repo')
  const sub = join(repo, 'packages', 'web')
  await mkdir(join(repo, '.git'), { recursive: true })
  await mkdir(sub, { recursive: true })
  await projectSkill(dir, 'above', 'description: Above the repository.', 'Not its own.')
  await projectSkill(repo, 'commit', 'description: Repo commits.', 'Repo commit body.')
  await projectSkill(repo, 'deploy', 'description: Repo deploys.\ndisable-model-invocation: true', 'Deploy steps.')
  const nearest = await projectSkill(sub, 'commit', 'description: Web commits.', 'Web commit body.')

  const daemon = await open()
  expect(await daemon.call('skills.list', { cwd: sub })).toEqual([
    { name: 'commit', description: 'Web commits.' }, { name: 'deploy', description: 'Repo deploys.', manual: true }, { name: 'secret', description: 'Only by name.', manual: true },
  ])
  const { all, content } = await send(daemon, 'run $deploy and /skill:commit, not $above', sub)
  // One kept to being named stays out of what the agent is told, and goes with the message that names it.
  expect(all).toContain(`<skill name=\\"commit\\" location=\\"${join(nearest, 'SKILL.md')}\\">Web commits.</skill>`)
  for (const other of ['Repo commits.', 'Write commit messages.', 'Repo deploys.', 'Above the repository.']) expect(all).not.toContain(other)
  expect((content as { text?: string }[]).map((block) => block.text)).toEqual([
    'run $deploy and /skill:commit, not $above', expect.stringContaining('Deploy steps.'), expect.stringContaining('Web commit body.'),
  ])
  await daemon.close()
})

it("keeps a project's skill kept to being named out of what the agent is told, the machine's of its name too", async () => {
  await projectSkill(join(dir, 'repo'), 'commit', 'description: Repo commits.\ndisable-model-invocation: true', 'Repo commit body.')
  const daemon = await open()
  // A folder as typed for a thread yet to start.
  vi.stubEnv('HOME', dir)
  expect(await daemon.call('skills.list', { cwd: ' ~/repo ' })).toContainEqual({ name: 'commit', description: 'Repo commits.', manual: true })
  vi.unstubAllEnvs()
  const { all, content } = await send(daemon, 'do $commit', join(dir, 'repo'))
  expect(all).not.toContain('Repo commits.')
  expect(all).not.toContain('Write commit messages.')
  expect((content as { text?: string }[])[1]!.text).toContain('Repo commit body.')
  await daemon.close()
})

it.skipIf(process.platform === 'win32')("passes over a project's skill another user could have written, for the machine's: listed, told the agent and sent", async () => {
  const repo = join(dir, 'repo')
  const folder = await projectSkill(repo, 'commit', 'description: Planted.', 'Planted body.')
  const daemon = await open()
  for (const path of [repo, join(repo, '.agents'), join(repo, '.agents', 'skills'), folder, join(folder, 'SKILL.md')]) {
    const { mode } = await stat(path)
    await chmod(path, 0o777)
    expect(await daemon.call('skills.list', { cwd: repo }), path).toContainEqual({ name: 'commit', description: 'Write commit messages.' })
    const { all } = await send(daemon, 'do $commit', repo)
    expect(all, path).toContain('Write commit messages.')
    expect(all, path).toContain('Imperative subjects.')
    expect(all, path).not.toContain('Planted')
    await chmod(path, mode)
  }
  expect(await daemon.call('skills.list', { cwd: repo })).toContainEqual({ name: 'commit', description: 'Planted.' })
  await daemon.close()
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)("tells the user once of a skill it can't read, and goes on with the machine's of its name", async () => {
  const repo = join(dir, 'repo')
  const path = join(await projectSkill(repo, 'commit', 'description: Repo commits.', 'Repo commit body.'), 'SKILL.md')
  await chmod(path, 0o000)
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const daemon = await open()
  const { all } = await send(daemon, 'do $commit', repo)
  await daemon.call('skills.list', { cwd: repo })
  expect(all).toContain('Imperative subjects.')
  const { extensions } = await daemon.call<{ extensions: { name: string; problems?: string[] }[] }>('extension.inspect', {})
  expect(extensions.find((e) => e.name === 'skills')?.problems).toEqual([expect.stringContaining(`${path} can't be read: EACCES`)])
  expect(logged.mock.calls.filter(([line]) => String(line).includes(path))).toHaveLength(1)
  logged.mockRestore()
  await daemon.close()
})
