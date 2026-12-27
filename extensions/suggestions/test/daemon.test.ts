// suggestions against a real daemon (the echo model): what the user might send next, asked of the thread's model once it
// answers, and taken away as the thread moves on; one may run a skill of the machine's.
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { MESSAGE_ENTRY, type ThreadInfo } from '@superegotools/protocol'
import { testDaemon } from '@superegotools/sdk/testing'
import skills from '@superegotools/skills/daemon'
import suggestions from '../src/daemon.ts'
import { NEXT, OPENING, type Opened, type Suggested } from '../src/shared.ts'

it('asks the thread\'s model for next prompts once it answers, and drops them when the thread moves on', async () => {
  // The echo model answers with the last user message: the agent echoes the prompt, and the side call echoes the
  // transcript, whose last JSON array is the suggestions.
  const daemon = await testDaemon({ extensions: [suggestions], model: 'echo' })
  const thread = await daemon.thread()
  const next = await daemon.watch<Suggested | null>(NEXT, { scope: thread.id })
  await daemon.send(thread.id, '["Run the tests", "Commit this"]')
  expect((await next.until((value) => value !== null, 'the suggestions'))!.prompts).toEqual([{ text: 'Run the tests' }, { text: 'Commit this' }])

  // Its next message takes them away; this answer suggests nothing (its last array is empty), so none come back.
  await daemon.send(thread.id, '[]')
  expect(next.value).toBeNull()
  await daemon.close()
})

it('suggests one of the machine\'s skills as the composer names it, which sent runs it, and drops a skill there isn\'t', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'superego-suggestions-'))
  await mkdir(join(dir, 'agents', 'skills', 'commit'), { recursive: true })
  await writeFile(join(dir, 'agents', 'skills', 'commit', 'SKILL.md'), '---\nname: commit\ndescription: Write commit messages.\n---\n\nImperative subjects.\n')
  const daemon = await testDaemon({ extensions: [skills, suggestions], dataDir: dir, model: 'echo' })
  const thread = await daemon.thread(undefined, { cwd: dir })
  const next = await daemon.watch<Suggested | null>(NEXT, { scope: thread.id })
  // Sent as plain words (a named skill would bring its instructions, and their echo), `/commit` written as the model may.
  await daemon.send(thread.id, '["/commit the date fix", "$made-up now", "Run the tests"]')
  const { prompts } = (await next.until((value) => value !== null, 'the suggestions'))!
  expect(prompts).toEqual([
    { text: '$commit the date fix', skill: { name: 'commit', description: 'Write commit messages.' } },
    { text: 'Run the tests' },
  ])

  // Picked, it's sent as typed: the skill goes with it.
  await daemon.send(thread.id, prompts[0]!.text)
  const entries = (JSON.parse(await daemon.transcript(thread.id)) as { kind: string; model?: { content: string | { type: string; text?: string }[] }[] }[])
    .filter((e) => e.kind === MESSAGE_ENTRY)
  const sent = entries.at(-1)!.model![0]!.content as { text?: string }[]
  expect(sent[0]!.text).toBe('$commit the date fix')
  expect(sent[1]!.text).toMatch(/^<skill name="commit" [^]*Imperative subjects\./)
  await daemon.close()
  await rm(dir, { recursive: true, force: true })
})

it("suggests a skill of the thread's project, not one kept to being named, nor any in a thread without skills", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'superego-suggestions-'))
  for (const [name, front] of [['ship', ''], ['deploy', 'disable-model-invocation: true\n']]) {
    await mkdir(join(dir, 'repo', '.agents', 'skills', name!), { recursive: true })
    await writeFile(join(dir, 'repo', '.agents', 'skills', name!, 'SKILL.md'), `---\nname: ${name}\ndescription: The project's ${name}.\n${front}---\n\nDo it.\n`)
  }
  const daemon = await testDaemon({ extensions: [skills, suggestions], dataDir: dir, model: 'echo' })
  const suggested = async (without: string[]) => {
    const thread = await daemon.dispatch<ThreadInfo>('thread.start', { cwd: join(dir, 'repo'), without })
    const next = await daemon.watch<Suggested | null>(NEXT, { scope: thread.id })
    await daemon.send(thread.id, '["/ship it", "/deploy it", "Run the tests"]')
    return (await next.until((value) => value !== null, 'the suggestions'))!.prompts
  }
  expect(await suggested([])).toEqual([{ text: '$ship it', skill: { name: 'ship', description: "The project's ship." } }, { text: 'Run the tests' }])
  expect(await suggested(['skills'])).toEqual([{ text: 'Run the tests' }])
  await daemon.close()
  await rm(dir, { recursive: true, force: true })
})

it('never suggests archiving a thread whose folder holds work not committed, and tells the model so', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'superego-suggestions-'))
  const git = (...args: string[]) => new Promise<void>((done, fail) => execFile('git', ['-C', dir, ...args], (error) => error ? fail(error) : done()))
  await git('init', '-q')
  await writeFile(join(dir, 'a.txt'), 'a\n')
  await git('add', 'a.txt')
  await git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'a')
  const daemon = await testDaemon({ extensions: [suggestions], model: 'echo' })
  const thread = await daemon.thread(undefined, { cwd: dir })
  const next = await daemon.watch<Suggested | null>(NEXT, { scope: thread.id })
  await daemon.send(thread.id, '["/archive", "Run the tests"]')
  expect((await next.until((value) => value !== null, 'the suggestions'))!.prompts).toEqual([{ text: '/archive' }, { text: 'Run the tests' }])

  // A file changed: /archive is dropped, whatever the model says.
  await writeFile(join(dir, 'a.txt'), 'b\n')
  await daemon.send(thread.id, '["/archive", "Commit it"]')
  expect((await next.until((value) => value !== null, 'the suggestions'))!.prompts).toEqual([{ text: 'Commit it' }])
  await daemon.close()
  await rm(dir, { recursive: true, force: true })
})

it('goes by the thread\'s profile: its commands merged over what it extends, and none at all for one that turns them off', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'superego-suggestions-'))
  // The profile extends one that takes /archive away; its own guidance comes on top.
  await mkdir(join(dir, 'profiles', 'base'), { recursive: true })
  await writeFile(join(dir, 'profiles', 'base', 'profile.ts'), "export default { suggestions: { commands: { archive: false } } }\n")
  const daemon = await testDaemon({ extensions: [suggestions], dataDir: dir, model: 'echo', profile: { 'profile.ts': "export default { extends: 'user:base', suggestions: { guidance: 'Ongoing work.' } }\n" } })
  const thread = await daemon.thread()
  // Its card says so, once it's loaded.
  const listed = await daemon.call<{ name: string; brings?: Record<string, string[]> }[]>('profile.list', {})
  expect(listed.find((p) => p.name === 'default')!.brings).toEqual({ 'Prompt suggestions': ['no /archive', 'own guidance'] })
  const next = await daemon.watch<Suggested | null>(NEXT, { scope: thread.id })
  await daemon.send(thread.id, '["/archive", "Run the tests"]')
  expect((await next.until((value) => value !== null, 'the suggestions'))!.prompts).toEqual([{ text: 'Run the tests' }])

  // Turned off: none, from the next turn.
  await daemon.edit('profile.ts', 'export default { suggestions: false }\n')
  await daemon.send(thread.id, '["Run the tests"]')
  expect(next.value).toBeNull()
  await new Promise((done) => setTimeout(done, 300))
  expect(next.value).toBeNull()
  await daemon.close()
  await rm(dir, { recursive: true, force: true })
})

it('says how a draft might open from its folder here and its peers, three at most, and none without a model to ask', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'superego-suggestions-'))
  const git = (...args: string[]) => new Promise<void>((done, fail) => execFile('git', ['-C', dir, ...args], (error) => error ? fail(error) : done()))
  await git('init', '-q', '-b', 'main')
  await writeFile(join(dir, 'a.txt'), 'a\n')
  await git('add', 'a.txt')
  await git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'Add the parser')
  await mkdir(join(dir, '.tickets'))
  await writeFile(join(dir, '.tickets', 't-1.md'), '---\nid: t-1\nstatus: open\npriority: 1\n---\n\n# Fix the date parser\n')
  // The echo model answers with what it's asked: the last JSON array in it (a peer's answer here) is the openers.
  const daemon = await testDaemon({ extensions: [suggestions], model: 'echo' })
  const ask = { cwd: dir, profile: 'lead', title: 'Tuna', peers: [{ machine: 'workbox', title: 'Load tests', answer: '["Take the parser ticket", "Profile the indexer", "Land the fix", "Write the docs"]' }] }
  // Not on the machine's own model: with no Quick model set, and no light one of its provider, none.
  expect(await daemon.call<Opened>(OPENING, ask)).toEqual({ prompts: [] })
  // The Quick model set (the machine's own, here): asked.
  const { default: { model } } = await daemon.call<{ default: { model: string } }>('agent.models')
  await daemon.dispatch('settings.set', { key: 'agent.quick', value: model })
  const opened = await daemon.call<Opened>(OPENING, ask)
  expect(opened.prompts).toEqual(['Take the parser ticket', 'Profile the indexer', 'Land the fix'])
  // More peers than go with an ask: refused.
  await expect(daemon.call(OPENING, { ...ask, peers: [1, 2, 3, 4].map((n) => ({ machine: 'workbox', title: `Lead ${n}` })) })).rejects.toThrow()
  await daemon.close()

  // A test's scripted model isn't asked (as nothing signed in isn't): no openers, no failure.
  const scripted = await testDaemon({ extensions: [suggestions], model: [] })
  expect(await scripted.call<Opened>(OPENING, { cwd: dir })).toEqual({ prompts: [] })
  await scripted.close()
  await rm(dir, { recursive: true, force: true })
})

it('publishes and logs a failure when asking for next prompts fails, and clears it when the thread moves on', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const server = createServer((request, response) => {
    request.resume()
    request.on('end', () => {
      response.writeHead(400, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message: 'Request is missing x-opencode-session and cannot be routed efficiently.' } }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  const daemon = await testDaemon({ extensions: [suggestions], model: 'echo' })
  try {
    await daemon.call('providers.save', { name: 'Broken Quick', baseUrl: `http://127.0.0.1:${port}/v1`, models: ['fast-1'] })
    await daemon.dispatch('settings.set', { key: 'agent.quick', value: 'broken-quick/fast-1' })
    const thread = await daemon.thread()
    const next = await daemon.watch<Suggested | null>(NEXT, { scope: thread.id })
    await daemon.send(thread.id, 'Hello')
    const result = await next.until((value) => Boolean(value?.failed), 'the suggestion failure')
    expect(result).toEqual({ prompts: [], failed: expect.stringContaining('Request is missing x-opencode-session') })
    expect(logged).toHaveBeenCalledWith(expect.stringContaining(`suggestions: asking for thread ${thread.id}`), expect.anything())

    await daemon.dispatch('settings.set', { key: 'agent.quick', value: null })
    await daemon.send(thread.id, '[]')
    expect(next.value).toBeNull()
  } finally {
    logged.mockRestore()
    await daemon.close()
    await new Promise((resolve) => server.close(resolve))
  }
})
