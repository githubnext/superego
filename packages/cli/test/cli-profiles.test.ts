// `superego profile` and `superego extension`, end to end (harness.ts): a project's profile and the user's, the one new
// threads start with, sources of profiles, and what only the user may allow.
import { cpSync, existsSync, lstatSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { home, starting, superego, superegoJson, useHome } from './harness.ts'

describe('superego', () => {
  useHome({ authorTypes: true })

  it("makes a project's profile, loads its extensions in the real daemon, and asks again after an edit", async () => {
    mkdirSync(join(home, 'acme'), { recursive: true })
    const project = realpathSync(join(home, 'acme'))
    const made = await superegoJson(['profile', 'new', 'support'], undefined, project)
    expect(made.dir).toBe(join(project, '.superego', 'profiles', 'support'))
    expect(lstatSync(join(made.dir, 'node_modules')).isSymbolicLink()).toBe(true)
    // Superego's own (the repository's profiles/) listed after: not this test's.
    expect((await superegoJson<{ scope: string }[]>(['profile'], undefined, project)).filter((p) => p.scope !== 'app')).toMatchObject([{ name: 'support', scope: 'project', allowed: true }])
    // A prompt and a tool, imported from 'superego' as a profile does: Node's loader in the daemon answers it.
    writeFileSync(join(made.dir, 'profile.ts'), `import { defineProfile } from 'superego'\nexport default defineProfile({ prompt: 'Answer customers.', extensions: ['./orders.ts'] })\n`)
    writeFileSync(join(made.dir, 'orders.ts'), `import { defineExtension, defineTool, obj, str } from 'superego'
export default defineExtension({ name: 'orders', tools: [defineTool({ name: 'find_order', label: 'Find order', description: 'Find an order.', parameters: obj({ number: str() }), async execute() { return { output: [{ type: 'text', text: 'shipped' }] } } })] })
`)
    await expect(superego(['start', project, '-P', 'support'])).rejects.toThrow(/allow/)
    await superego(['profile', 'allow', 'support'], undefined, project)
    const thread = await superegoJson(['start', project, '-P', 'support', '-p', 'hello'])
    expect(thread.profile).toMatchObject({ name: 'support', scope: 'project' })
    expect(await superegoJson(['read', thread.id, '--wait'])).toMatchObject({ thread: { id: thread.id, state: 'done' } })
    // Its types again, as after a fresh clone: still allowed, since only its tsconfig.json was written.
    rmSync(join(made.dir, 'node_modules'))
    rmSync(join(made.dir, 'tsconfig.json'))
    expect(await superegoJson(['profile', 'types'], undefined, project)).toMatchObject([{ name: 'support', written: [join(made.dir, 'node_modules'), join(made.dir, 'tsconfig.json')] }])
    expect(existsSync(join(made.dir, 'tsconfig.json'))).toBe(true)
    expect((await superegoJson<{ scope: string }[]>(['profile'], undefined, project)).filter((p) => p.scope !== 'app')).toMatchObject([{ name: 'support', allowed: true }])
  }, starting(1))

  it("says and picks the profile new threads start with: this project's, or yours", async () => {
    mkdirSync(join(home, 'shop'), { recursive: true })
    const project = realpathSync(join(home, 'shop'))
    await superego(['profile', 'new', 'support'], undefined, project)
    await superego(['profile', 'new', 'lead', '--user'])
    onTestFinished(async () => {
      await superego(['settings', 'reset', 'profile.default']).catch(() => {})
      rmSync(join(home, 'profiles', 'lead'), { recursive: true, force: true })
    })
    expect(await superego(['profile', 'default'], undefined, project)).toMatch(/^New threads here start with (no profile|default \(your default\))\n$/)
    expect(await superego(['profile', 'default', 'lead', '--user'], undefined, project)).toBe('New threads here start with lead (your default)\n')
    // A project's pick is its setting: a folder in none has to be made one first.
    await expect(superego(['profile', 'default', 'support'], undefined, project)).rejects.toThrow(/isn't in a project/)
    const made = await superegoJson(['project', 'add'], undefined, project)
    onTestFinished(async () => { await superego(['project', 'rm', made.id]).catch(() => {}) })
    expect(await superego(['profile', 'default', 'support'], undefined, project)).toBe(
      "New threads here start with support (this project's default)\nWithout this project's pick: lead (your default). Unpick it: superego profile default --reset\n")
    expect((await superegoJson(['start', project])).profile).toMatchObject({ name: 'support', scope: 'project' })
    expect(await superegoJson(['profile', 'default', '--none'], undefined, project)).toMatchObject({ from: 'project', picked: null })
    expect(await superego(['profile', 'default', '--reset'], undefined, project)).toBe('New threads here start with lead (your default)\n')
    await expect(superego(['profile', 'default', 'nope'], undefined, project)).rejects.toThrow(/No profile nope/)
  })

  it('installs a folder of profiles as a source: yours, found by name and by folder, until removed', async () => {
    const sources = realpathSync(home)
    const folder = join(sources, 'my-profiles')
    mkdirSync(join(folder, 'profiles', 'writer'), { recursive: true })
    writeFileSync(join(folder, 'profiles', 'writer', 'profile.ts'), `import { defineProfile } from 'superego'\nexport default defineProfile({ prompt: 'Write.' })\n`)
    // An agent can't trust code for the user.
    await expect(superego(['profile', 'install', folder], undefined, undefined, { SUPEREGO_THREAD: 'agent-thread' })).rejects.toThrow(/the user's consent/)
    // A folder as a path from here: the daemon is told where it is.
    expect(await superego(['profile', 'install', 'my-profiles'], undefined, sources)).toBe(`Installed ${folder} (${folder}): writer\n`)
    onTestFinished(async () => { await superego(['profile', 'remove', folder]).catch(() => {}) })
    expect(await superego(['profile', 'install', folder])).toMatch(/^Had /)
    expect(await superegoJson(['profile', 'sources'])).toMatchObject([{ source: folder, kind: 'local', state: 'ready', profiles: [{ name: 'writer' }] }])
    expect(await superego(['profile'], undefined, sources)).toMatch(new RegExp(`writer\\s+yours, from ${folder}`))
    expect(await superegoJson(['profile', 'update'])).toEqual([{ source: folder, result: 'local' }])

    // Yours, by name or by folder, like those in ~/.superego/profiles.
    const made = await superegoJson(['extension', 'new', 'notes', '--user', '-P', 'writer'])
    expect(made.dir).toBe(join(folder, 'profiles', 'writer'))
    expect(await superego(['extension', 'reload'], undefined, join(folder, 'profiles', 'writer'))).toMatch(/Profile writer \(yours, from .*: the one you're in/)
    expect(await superegoJson(['profile', 'types', 'writer', '--user'])).toMatchObject([{ name: 'writer', dir: join(folder, 'profiles', 'writer') }])
    // A checkout of the source's that no source lists (a worktree): its tests run on its own files, there.
    const checkout = join(sources, 'checkout', 'profiles', 'writer')
    cpSync(join(folder, 'profiles', 'writer'), checkout, { recursive: true })
    const tested = await superego(['extension', 'test', 'notes.test.ts'], undefined, join(checkout, 'notes'))
    expect(tested).toMatch(new RegExp(`^Profile writer \\(yours, ${checkout}\\): the one you're in`))
    expect(tested).toContain('passed')

    expect(await superego(['profile', 'remove', 'my-profiles'], undefined, sources)).toBe(`Removed ${folder}\n`)
    expect(await superegoJson(['profile', 'sources'])).toEqual([])
    expect(existsSync(join(folder, 'profiles', 'writer', 'profile.ts'))).toBe(true)
    await expect(superego(['profile', 'remove', folder])).rejects.toThrow(/No profile source/)
  }, starting(1))

  it("checks a profile's types with no tsconfig.json of its own (one written by hand), writing none in it", async () => {
    const dir = join(home, 'profiles', 'handmade')
    mkdirSync(dir, { recursive: true })
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(join(dir, 'profile.ts'), `import { defineProfile } from 'superego'\nexport default defineProfile({ extensions: ['./notes.ts'] })\n`)
    writeFileSync(join(dir, 'notes.ts'), `import { defineExtension } from 'superego'\nexport default defineExtension({ name: 'notes' })\n`)
    const test = (body: string) => writeFileSync(join(dir, 'notes.test.ts'), `import { expect, it } from 'vitest'
import notes from './notes.ts'
const results: { text: string }[] = [{ text: 'a' }]
it('is named', () => { expect(notes.name).toBe('notes') })
${body}
`)
    const run = () => superego(['extension', 'test', '-P', 'handmade', '--user'])
    // Its tests pass: only the types fail it, under the author's strict options (noUncheckedIndexedAccess among them).
    test(`export const n: number = 'str'\nexport const first: string = results[0].text\n`)
    const failed = await run().then(() => undefined, (error: Error & { stdout: string }) => error.stdout)
    expect(failed).toMatch(/notes\.test\.ts\(5,14\): error TS2322/)
    expect(failed).toMatch(/notes\.test\.ts\(6,30\): error TS2532/)
    expect(failed).toContain('2 type errors: no tests run')
    test(`export const first: string | undefined = results[0]?.text\n`)
    expect(await run()).toMatch(/1 passed/)
    test(`export enum State { Queued }\n`)
    expect(await run().then(() => undefined, (error: Error & { stdout: string }) => error.stdout)).toMatch(/notes\.test\.ts\(5,13\): error TS1294/)
    expect(existsSync(join(dir, 'tsconfig.json'))).toBe(false)
    expect(existsSync(join(dir, 'node_modules'))).toBe(false)
  })

  it("never gives the user's consent for an agent: run from a thread's shell, it's refused", async () => {
    mkdirSync(join(home, 'agent-made'), { recursive: true })
    const project = realpathSync(join(home, 'agent-made'))
    const agent = (args: string[]) => superego(args, undefined, project, { SUPEREGO_THREAD: 'agent-thread' })
    // Made, but not allowed: that waits for the user.
    expect(await agent(['profile', 'new', 'helper'])).toMatch(/runs only once the user allows it/)
    expect((await superegoJson<{ scope: string }[]>(['profile'], undefined, project)).filter((p) => p.scope !== 'app')).toMatchObject([{ name: 'helper', allowed: false }])
    await expect(agent(['profile', 'allow', 'helper'])).rejects.toThrow(/Allow a project profile to run: that's the user's consent to give, not an agent's/)
    await expect(agent(['do', 'profile.allow', '--cwd', project, '--name', 'helper'])).rejects.toThrow(/the user's consent/)
    await expect(agent(['profile', 'allow-ui', 'helper'])).rejects.toThrow(/the user's consent/)
    await expect(agent(['do', 'web.pair'])).rejects.toThrow(/the user's consent/)
    await expect(agent(['do', 'settings.set', '--key', 'outside.startThreads', '--value', 'true'])).rejects.toThrow(/Can start threads: that's the user's consent/)
    // A machine reached by running a command runs it here.
    await expect(agent(['machines', 'add', '--via', 'nc box 22'])).rejects.toThrow(/Reach a machine through a command: that's the user's consent/)
    await expect(agent(['machines', 'add', 'me@box', '--command', 'sh -c x'])).rejects.toThrow(/the user's consent/)
    // The window's alone, from any command line.
    await expect(agent(['do', 'mcp-servers.allow', '--name', 'any'])).rejects.toThrow(/mcp-servers\.allow can't be run from cli/)
    await expect(superego(['do', 'mcp-servers.allow', '--name', 'any'])).rejects.toThrow(/mcp-servers\.allow can't be run from cli/)
    // What isn't consent, it does.
    await agent(['do', 'settings.set', '--params', JSON.stringify({ key: 'web.port', value: 7778 })])
    expect((await superegoJson(['actions', 'log'])).findLast((e: any) => e.id === 'profile.allow')).toMatchObject({ ok: false, client: { from: 'agent-thread' } })
    // The user, in their own terminal.
    await superego(['profile', 'allow', 'helper'], undefined, project)
    expect((await superegoJson<{ scope: string }[]>(['profile'], undefined, project)).filter((p) => p.scope !== 'app')).toMatchObject([{ name: 'helper', allowed: true }])
  }, starting(1))
})
