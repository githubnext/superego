// decisions against a real daemon: what an agent records and may change, what only the user may, what a thread is told,
// and what goes with a message that points at one.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { Decision, ThreadInfo } from '@superegotools/protocol'
import { defineDaemonExtension, type DaemonApi } from '@superegotools/daemon'
import { callTool, callTools, say, testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import agentUi from '@superegotools/agent-ui/daemon'
import decisions from '../src/daemon.ts'
import { ACTIONS, RECORDS } from '../src/shared.ts'

let daemon: TestDaemon
let api!: DaemonApi
const other = defineDaemonExtension({ name: 'other', version: '1.0.0', setup(superego) { api = superego } })
afterEach(async () => { await daemon?.close() })

const BOT = { choice: 'Pull requests come from the App’s bot', instead: 'you', why: 'A token that acts as you can’t be limited to one repository.' }
const OFF = { choice: 'Copying your setup starts off', instead: 'on, as in the mockup', why: 'It can hold secrets.' }

/** A daemon with a project, and threads in it. */
async function up(model: NonNullable<Parameters<typeof testDaemon>[0]>['model']) {
  daemon = await testDaemon({ extensions: [decisions, agentUi, other], model })
  const cwd = join(daemon.dataDir, 'shop')
  mkdirSync(cwd)
  const { id } = await daemon.dispatch<{ id: string }>('project.create', { path: cwd, name: 'Shop' })
  return { cwd, project: id }
}
const thread = (cwd: string, prompt?: string, title = 'Lane') => daemon.thread(prompt, { cwd, title })
const records = async (scope: string) => (await daemon.watch<Decision[]>(RECORDS, { scope })).value
const lastText = async (id: string) => (await daemon.toolCalls(id)).at(-1)!.result!

it('records a choice under a number, the same call once, new until it’s seen', async () => {
  const { cwd, project } = await up([callTools({ name: 'decide', args: BOT }, { name: 'decide', args: OFF }), say('Done.')])
  const lane = await thread(cwd, 'Go')
  const calls = await daemon.toolCalls(lane)
  expect(calls.map((c) => c.result!.text)).toEqual(['Recorded as D1. It stands unless the user changes it.', 'Recorded as D2. It stands unless the user changes it.'])
  const [one, two] = await records(project)
  expect(one).toMatchObject({ number: 1, state: 'decided', by: 'agent', choice: BOT.choice, instead: 'you', thread: { id: lane.id, title: 'Lane' } })
  expect(one).not.toHaveProperty('weight')
  const listOf = (show: string) => daemon.dispatch<{ name: string }[]>(ACTIONS.list, { project: 'shop', show })
  expect((await listOf('new')).map((d) => d.name)).toEqual(['D2', 'D1'])
  await daemon.dispatch(ACTIONS.seen, { scope: project, seen: [{ id: one!.id, words: 1 }] })
  await daemon.dispatch(ACTIONS.opened, { id: two!.id })
  expect((await listOf('new')).map((d) => d.name)).toEqual(['D2'])
  await daemon.dispatch(ACTIONS.seen, { scope: project, seen: [{ id: two!.id, words: 1 }] })
  expect(await listOf('new')).toEqual([])

  // Kept across a restart, and listed.
  await daemon.restart({ model: [] })
  const listed = await daemon.dispatch<{ name: string; opened: boolean }[]>(ACTIONS.list, { project: 'shop', show: 'unopened' })
  expect(listed).toMatchObject([{ name: 'D1', seen: true, opened: false, choice: BOT.choice, madeBy: 'Lane' }])
})

it('lets an agent replace, reword and take back its own, and refuses another’s and the user’s', async () => {
  const { cwd, project } = await up([
    callTool('decide', BOT), say('One.'),
    callTool('decide', { ...BOT, choice: 'Pull requests come from you', instead: 'the bot', replaces: 'D1' }), callTool('decision_fix', { id: 'D2', choice: 'Pull requests carry your name' }), say('Two.'),
    callTool('decision_fix', { id: 'D2', take_back: 'Not mine' }), callTool('decide', { ...OFF, replaces: 'D2' }), say('Refused.'),
    callTool('decision_fix', { id: 'd2', take_back: 'The task went away.' }), say('Taken back.'),
  ])
  const lane = await thread(cwd, 'Go')
  await daemon.send(lane, 'Again')
  let all = await records(project)
  expect(all[0]).toMatchObject({ state: 'changed', to: all[1]!.id, changedBy: 'agent' })
  expect(all[1]).toMatchObject({ number: 2, choice: 'Pull requests carry your name' })
  const stranger = await thread(cwd, 'Mine now', 'Stranger')
  const refused = (await daemon.toolCalls(stranger)).map((c) => c.result!)
  expect(refused.map((r) => r.isError)).toEqual([true, true])
  expect(refused[0]!.text).toContain('D2 was made by "Lane", not by you')
  await daemon.send(lane, 'Drop it')
  all = await records(project)
  expect(all[1]).toMatchObject({ state: 'changed', taken: 'The task went away.' })
  expect(all).toHaveLength(2)
})

it('lets the thread that started one take its decisions back, hears of them as its run ends, and names each once', async () => {
  const { cwd, project } = await up([callTool('decide', BOT), say('Done.'), callTool('decision_fix', { id: 'D1', take_back: 'Too small to keep.' }), say('Gone.')])
  const lead = await thread(cwd, undefined, 'Lead')
  await daemon.call<ThreadInfo>('thread.start', { cwd, parent: lead.id, title: 'GitHub', prompt: 'Go' })
  await daemon.waitFor(lead, async () => (await daemon.transcript(lead)).includes('GitHub](thread:'), 'the lead told')
  const transcript = await daemon.transcript(lead)
  expect(transcript).toContain('- D1: Pull requests come from the App’s bot (instead of you)')
  expect(transcript.split('decisions.made').length - 1).toBe(1)
  expect((await daemon.info(lead)).status.state).toBe('idle')
  await daemon.send(lead, 'Too small')
  expect((await records(project))[0]).toMatchObject({ state: 'changed', taken: 'Too small to keep.' })
})

it('tells a new thread what stands, the same from turn to turn, and says once what changed since', async () => {
  const { cwd, project } = await up([callTools({ name: 'decide', args: BOT }, { name: 'decide', args: OFF }), say('Done.'), say('One.'), say('Two.'), say('Three.')])
  await thread(cwd, 'Go')
  const next = await thread(cwd, 'Start', 'Next')
  const prompts = async () => [...(await daemon.transcript(next)).matchAll(/What's decided in this project[\s\S]*?<\/decisions>/g)].map((m) => m[0])
  const [first] = await prompts()
  expect(first).toContain('- D2: Copying your setup starts off (instead of on, as in the mockup)\\n- D1: Pull requests')
  await daemon.send(next, '@decision:D2 Do this instead: Copying your setup starts on')
  await daemon.until(async () => (await records(project)).length === 3, 'changed')
  await daemon.send(next, 'And now?')
  // The prompt as it was; the change said in a message, and since it pointed at it here, by that message.
  expect(new Set(await prompts()).size).toBe(1)
  expect((await daemon.transcript(next)).split('D2 no longer stands. Instead, D3').length - 1).toBe(1)
  expect(await records(project)).toHaveLength(3)
})

it('gives the agent the whole record with a message that points at one, and changes it as the user says', async () => {
  const { cwd, project } = await up([callTool('decide', BOT), say('Done.'), say('Because.'), say('Doing it.')])
  const lane = await thread(cwd, 'Go', 'GitHub for VMs')
  const talk = await thread(cwd, '@decision:D1 Why?', 'Shop')
  const asked = await daemon.transcript(talk)
  expect(asked).toContain('D1 · Pull requests come from the App’s bot')
  expect(asked).toContain('why: A token that acts as you')
  expect(asked).toContain(`decided by [GitHub for VMs](thread:${lane.id})`)
  await daemon.send(talk, '@decision:D1 Do this instead: pull requests come from me')
  await daemon.until(async () => (await records(project)).length === 2, 'changed')
  const [old, now] = await records(project)
  expect(old).toMatchObject({ state: 'changed', to: now!.id, changedBy: 'user' })
  expect(now).toMatchObject({ number: 2, by: 'user', state: 'decided', choice: 'Pull requests come from me', replaces: [old!.id] })
  expect(await daemon.transcript(talk)).toContain(`The user changed D1: [the words above](decision:${now!.id}) stand instead, theirs. It's on record already: don't record it. D1 was made by [GitHub for VMs](thread:${lane.id})`)
})

it('takes only the user’s word: an agent’s message, its shell and an extension change nothing, and an answer is kept by its asker alone', async () => {
  const { cwd, project } = await up([callTool('decide', BOT), say('Done.'), say('Read.'), callTool('decide', { ...OFF, replaces: 'D2' }), say('Refused.')])
  const lane = await thread(cwd, 'Go')
  // Another thread's words, though they read like the user's.
  const writer = await thread(cwd)
  await api.threads.send(lane.id, '@decision:D1 Do this instead: whatever I like', { from: writer.id })
  await daemon.idle(lane)
  expect((await records(project)).map((d) => d.state)).toEqual(['decided'])
  for (const [id, params] of [[ACTIONS.seen, { scope: project, seen: [{ id: 'x', words: 1 }] }], [ACTIONS.opened, { id: 'D1' }], [ACTIONS.change, { id: 'D1', text: 'x' }]] as const) {
    await expect(api.dispatch(id, params)).rejects.toMatchObject({ kind: 'consent' })
  }
  const keeping = { thread: lane.id, call: 'c', question: 'Keep it?', answer: 'Yes' }
  await expect(daemon.dispatch(ACTIONS.keep, keeping)).rejects.toMatchObject({ kind: 'forbidden' })
  // The user's own, as the extension that asked keeps their answer, once: an agent can't replace it.
  const kept = await api.dispatch(ACTIONS.keep, keeping) as Decision
  expect(kept).toMatchObject({ number: 2, by: 'user', state: 'decided', choice: 'Keep it?', answer: { text: 'Yes' }, thread: { id: lane.id } })
  expect(await api.dispatch(ACTIONS.keep, { ...keeping, answer: 'No' })).toMatchObject({ id: kept.id, answer: { text: 'Yes' } })
  await daemon.send(lane, 'Go on')
  expect(await lastText(lane.id)).toMatchObject({ isError: true, text: expect.stringContaining('D2 is the user\'s: you can\'t replace it. Ask them') })
})

it('keeps the answer to a question that asks for a standing choice, once it’s given; nothing while it waits, nor of an ordinary one', async () => {
  const { cwd, project } = await up([callTool('ask_user', { question: 'Context.\n\nWhose name goes on **pull requests**?', options: ['Mine', 'The bot’s'], decision: true })])
  const rest = [
    say('Ok.'),
    callTool('ask_user', { question: 'The bot after all?', options: ['Yes'], decision: true, replaces: 'D1' }), say('Ok.'),
    callTool('ask_user', { question: 'Which colour?', options: ['Red'] }), say('Ok.'),
  ]
  const lane = await thread(cwd, undefined)
  const asked = async () => {
    const waiting = await daemon.watch<{ id: string }[]>('agent-ui.waiting', { scope: lane.id })
    return (await waiting.until((list) => list.length === 1, 'asked'))[0]!.id
  }
  await daemon.call('thread.send', { thread: lane.id, text: 'Go' })
  await asked()
  // A restart as it waits leaves it a question for a decision.
  await daemon.restart({ model: rest })
  const first = await asked()
  expect(await records(project)).toEqual([])
  await daemon.dispatch('agent-ui.answer', { id: first, text: 'Mine' })
  await daemon.idle(lane)
  expect((await daemon.toolCalls(lane)).at(-1)!.result!.text).toBe('The user answered: Mine (kept as D1)')
  expect((await records(project))[0]).toMatchObject({ number: 1, by: 'user', choice: 'Whose name goes on pull requests?', answer: { text: 'Mine', on: 'thread' } })
  await daemon.call('thread.send', { thread: lane.id, text: 'Go on' })
  // Answered elsewhere (a lead's board): said where, and it replaces what it was to.
  await daemon.dispatch('agent-ui.answer', { id: await asked(), text: 'Yes', from: { where: 'on the board' } })
  await daemon.idle(lane)
  expect((await daemon.toolCalls(lane)).at(-1)!.result!.text).toBe('The user answered: Yes (kept as D2)')
  const [one, two] = await records(project)
  expect(one).toMatchObject({ state: 'changed', to: two!.id, changedBy: 'user' })
  expect(two).toMatchObject({ answer: { text: 'Yes', on: 'board' }, replaces: [one!.id] })
  // An ordinary question isn't kept.
  await daemon.call('thread.send', { thread: lane.id, text: 'And' })
  await daemon.dispatch('agent-ui.answer', { id: await asked(), text: 'Red' })
  await daemon.idle(lane)
  expect((await daemon.toolCalls(lane)).at(-1)!.result!.text).toBe('The user answered: Red')
  expect(await records(project)).toHaveLength(2)
})

it('keeps a conversation’s own outside any project, and moves them in once its folder is one', async () => {
  daemon = await testDaemon({ extensions: [decisions], model: [callTool('decide', BOT), say('Done.'), say('Hi.'), callTool('decide', OFF), say('Done.')] })
  const cwd = join(daemon.dataDir, 'loose')
  mkdirSync(cwd)
  const one = await thread(cwd, 'Go')
  expect(await records(`t.${one.id}`)).toMatchObject([{ number: 1 }])
  const two = await thread(cwd, 'Go')
  expect(await daemon.transcript(two)).not.toContain("What's decided in this project")
  const { id } = await daemon.dispatch<{ id: string }>('project.create', { path: cwd })
  await daemon.send(one, 'More')
  expect((await records(id)).map((d) => d.number)).toEqual([1, 2])
})

/** What's kept of a scope, changed as the daemon's down: as an earlier one left it. */
function edited(scope: string, edit: (kept: { truth: { decisions: Decision[] }; told: string[] }) => void) {
  const file = join(daemon.dataDir, 'extensions', 'decisions', `${scope}.json`)
  const kept = JSON.parse(readFileSync(file, 'utf8')) as Parameters<typeof edit>[0]
  edit(kept)
  writeFileSync(file, JSON.stringify(kept))
}

it('tells what a thread decided once, though the daemon went before writing down that it had', async () => {
  const { cwd, project } = await up([callTool('decide', BOT), say('Done.'), say('Heard.')])
  const lead = await thread(cwd, undefined, 'Lead')
  const other_ = await thread(cwd, undefined, 'Other')
  const lane = await daemon.call<ThreadInfo>('thread.start', { cwd, parent: lead.id, title: 'GitHub', prompt: 'Go' })
  await daemon.idle(lane)
  const count = async (id: ThreadInfo, what: string) => (await daemon.transcript(id)).split(what).length - 1
  await daemon.until(async () => await count(lead, '"decisions.made"') > 0, 'told')
  await daemon.idle(lead)
  const before = await count(lead, '"decisions.made"')
  await daemon.restart({ model: [say('Again?'), say('Again?')], whileStopped: () => edited(project, (kept) => { kept.told = kept.told.filter((t) => !t.startsWith('made:')) }) })
  await new Promise((resolve) => { setTimeout(resolve, 500) })
  expect(await count(lead, '"decisions.made"')).toBe(before)
  // A run that ended as the daemon was down: its parent hears of it at the next start.
  await daemon.restart({ model: [], whileStopped: () => edited(project, (kept) => { kept.told = []; const [d] = kept.truth.decisions; delete d!.ended; d!.parent = { ...d!.parent!, id: other_.id } }) })
  await daemon.until(async () => await count(other_, '"decisions.made"') > 0, 'the other told')
})

it('tells a project’s conversation what a thread nobody started decided', async () => {
  const { cwd, project } = await up([callTool('decide', BOT), say('Done.')])
  const talk = await thread(cwd, undefined, 'Shop')
  await daemon.dispatch('project.update', { id: project, conversation: talk.id })
  await thread(cwd, 'Go', 'Alone')
  await daemon.until(async () => (await daemon.transcript(talk)).includes('Alone](thread:'), 'told')
})

it('changes nothing for a message that’s refused, and once for the same one sent again', async () => {
  let refuses = true
  const refusing = defineDaemonExtension({ name: 'refusing', version: '1.0.0', setup(superego) { superego.beforeSend(({ text }) => { if (refuses && text.includes('Do this instead')) throw new Error('not now') }) } })
  daemon = await testDaemon({ extensions: [decisions, refusing], model: [callTool('decide', BOT), say('Done.'), say('Doing it.')] })
  const cwd = join(daemon.dataDir, 'shop')
  mkdirSync(cwd)
  const { id: project } = await daemon.dispatch<{ id: string }>('project.create', { path: cwd })
  const lane = await thread(cwd, 'Go')
  const send = () => daemon.call('thread.send', { thread: lane.id, text: '@decision:D1 Do this instead: they come from me, as in @decision:D1', requestId: 'r-1' })
  await expect(send()).rejects.toThrow('not now')
  await new Promise((resolve) => { setTimeout(resolve, 200) })
  expect((await records(project)).map((d) => d.state)).toEqual(['decided'])
  refuses = false
  await send()
  await send()
  await daemon.until(async () => (await records(project)).length === 2, 'changed')
  await daemon.idle(lane)
  expect((await records(project)).map((d) => d.state)).toEqual(['changed', 'decided'])
  expect((await daemon.transcript(lane)).split('The user changed D1: [the words above]').length - 1).toBe(1)
})

it('takes one of two changes made at once, and refuses the other', async () => {
  const { cwd, project } = await up([callTool('decide', BOT), say('Done.'), say('Ok.')])
  await thread(cwd, 'Go')
  const both = await Promise.allSettled(['One way', 'Another'].map((text) => daemon.dispatch(ACTIONS.change, { id: 'D1', text })))
  expect(both.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
  expect((await records(project)).map((d) => [d.state, d.choice])).toEqual([['changed', BOT.choice], ['decided', 'One way']])
})

it('sets one record it can’t read aside by itself, and keeps the rest and their numbers', async () => {
  const { cwd, project } = await up([callTools({ name: 'decide', args: BOT }, { name: 'decide', args: OFF }), say('Done.')])
  await thread(cwd, 'Go')
  await daemon.restart({ model: [callTool('decide', { ...BOT, choice: 'Third' }), say('Done.')], whileStopped: () => edited(project, (kept) => { (kept.truth.decisions[0] as { state: string }).state = 'pondered' }) })
  await thread(cwd, 'Go')
  expect((await records(project)).map((d) => d.number)).toEqual([2, 3])
  const file = JSON.parse(readFileSync(join(daemon.dataDir, 'extensions', 'decisions', `${project}.json`), 'utf8')) as { aside: Decision[] }
  expect(file.aside).toMatchObject([{ number: 1, state: 'pondered' }])
})

it('gives a new project in a removed one’s folder none of its decisions, and takes a thread that never made one along', async () => {
  const { cwd, project } = await up([callTool('decide', BOT), say('Done.'), say('Hi.'), callTool('decide', OFF), say('Done.')])
  const one = await thread(cwd, 'Go')
  await daemon.dispatch('project.remove', { id: project })
  // Run outside any project: read, with nothing to keep.
  await daemon.send(one, 'Hi')
  const { id } = await daemon.dispatch<{ id: string }>('project.create', { path: cwd, name: 'Shop again' })
  expect(id).not.toBe(project)
  await daemon.send(one, 'More')
  expect((await records(id)).map((d) => [d.number, d.choice])).toEqual([[1, OFF.choice]])
})

it('keeps two answers that were to replace the same one standing: the second replaces the first', async () => {
  const { cwd, project } = await up([callTool('decide', BOT), say('Done.')])
  const lane = await thread(cwd, 'Go')
  const keep = (call: string, answer: string) => api.dispatch(ACTIONS.keep, { thread: lane.id, call, question: `${call}?`, answer, replaces: 'D1' }) as Promise<Decision>
  const a = await keep('a', 'A')
  const b = await keep('b', 'B')
  expect((await records(project)).filter((d) => d.state === 'decided').map((d) => d.answer?.text)).toEqual(['B'])
  expect(b.replaces).toEqual([a.id])
  await expect(keep('c', ' ')).rejects.toThrow('An answer needs some words')
  expect(await records(project)).toHaveLength(3)
})

it('tells whoever made one of each change on its row, the second too', async () => {
  const { cwd } = await up([callTool('decide', BOT), say('Done.'), say('Ok.'), say('Ok.')])
  const lane = await thread(cwd, 'Go')
  const words = `Pull requests ${'w'.repeat(350)} end`
  await daemon.dispatch(ACTIONS.change, { id: 'D1', text: 'From me' })
  await daemon.until(async () => (await daemon.transcript(lane)).includes('The user changed D1'), 'told')
  await daemon.dispatch(ACTIONS.change, { id: 'D2', text: words })
  await daemon.until(async () => (await daemon.transcript(lane)).includes('The user changed D2'), 'told again')
  expect(await daemon.transcript(lane)).toContain(words)
  // By that message alone: not said again as what changed.
  expect(await changesSaid(lane)).toEqual([])
})

it('says a number it doesn’t have isn’t one, rather than nothing', async () => {
  const { cwd } = await up([say('Hm.')])
  expect(await daemon.transcript(await thread(cwd, 'As in @decision:D44?'))).toContain('D44: no such decision in Shop')
})

it('opens every other project though one’s records can’t be read, and that one’s other records', async () => {
  const { cwd, project } = await up([callTools({ name: 'decide', args: BOT }, { name: 'decide', args: OFF }), say('Done.')])
  await thread(cwd, 'Go')
  await daemon.restart({ model: [callTool('decide', { ...BOT, choice: 'Third' }), say('Done.')], whileStopped: () => {
    edited(project, (kept) => { (kept.truth.decisions[0] as { parent: unknown }).parent = null })
    writeFileSync(join(daemon.dataDir, 'extensions', 'decisions', 'broken.json'), JSON.stringify({ version: 1, truth: { decisions: [null, 3, {}], prepared: { r: null } }, told: [7] }))
    writeFileSync(join(daemon.dataDir, 'extensions', 'decisions', 'worse.json'), '{"version":1')
  } })
  await thread(cwd, 'Go')
  expect((await records(project)).map((d) => d.number)).toEqual([2, 3])
})

// ── Moved, and as the first version kept them ─────────────────────────────────────────────────────────────────────
it('moves a conversation’s records into a project, and back out of one, wherever it stops', async () => {
  daemon = await testDaemon({ extensions: [decisions], model: [callTools({ name: 'decide', args: BOT }, { name: 'decide', args: OFF }), say('Done.'), say('Hi.'), say('Hi.')] })
  const cwd = join(daemon.dataDir, 'loose')
  mkdirSync(cwd)
  execFileSync('git', ['init', '-q', cwd])
  execFileSync('git', ['-C', cwd, 'remote', 'add', 'origin', 'git@github.com:acme/shop.git'])
  const lead = await thread(cwd, 'Go', 'Lead')
  const dir = join(daemon.dataDir, 'extensions', 'decisions')
  const ids = async (scope: string) => (await records(scope)).map((d) => [d.choice, d.number])
  const both = [[BOT.choice, 1], [OFF.choice, 2]]
  expect(await ids(`t.${lead.id}`)).toEqual(both)

  const { id: project } = await daemon.dispatch<{ id: string }>('project.create', { path: cwd })
  await daemon.send(lead, 'More')
  expect(await ids(project)).toEqual(both)
  // Stopped after the project had them and before the old file was put aside: the same, once.
  await daemon.restart({ model: [say('Hi.')], whileStopped: () => { writeFileSync(join(dir, `t.${lead.id}.json`), readFileSync(join(dir, `t.${lead.id}.json.moved`))) } })
  await daemon.send(lead, 'More')
  expect(await ids(project)).toEqual(both)

  // The project is another machine's from now on, and then itself again.
  const list = async (id: string) => (await daemon.dispatch<{ name: string }[]>(ACTIONS.list, { project: id })).map((d) => d.name).sort()
  const theirs = await daemon.dispatch<{ id: string }>('project.join', { project: { id: 'theirs', name: 'Theirs', remote: 'github.com/acme/shop', settings: {}, createdAt: 1, updatedAt: 1 } })
  expect(theirs).toMatchObject({ id: 'theirs', was: project })
  await daemon.until(async () => (await list('theirs')).length === 2, 'taken along')
  await daemon.dispatch(ACTIONS.change, { id: 'D1', text: 'From me' })
  await daemon.dispatch('project.unjoin', { id: 'theirs' })
  await daemon.until(async () => (await records(project))?.length === 3, 'back in its own place')
  expect(await list(project)).toEqual(['D1', 'D2', 'D3'])
})

it('keeps every answer kept as its conversation moves into a project', async () => {
  daemon = await testDaemon({ extensions: [decisions, other], model: [say('Hi.')] })
  const cwd = join(daemon.dataDir, 'loose')
  mkdirSync(cwd)
  const lead = await thread(cwd, 'Hi')
  const keep = (i: number) => api.dispatch(ACTIONS.keep, { thread: lead.id, call: `c${i}`, question: `Question ${i}?`, answer: 'Yes' }) as Promise<Decision>
  await keep(0)
  expect(await records(`t.${lead.id}`)).toHaveLength(1)
  const { id: project } = await daemon.dispatch<{ id: string }>('project.create', { path: cwd })
  // The move, made by the first of them as the rest come.
  const given = await Promise.allSettled(Array.from({ length: 11 }, (_, i) => keep(i + 1)))
  expect(given.map((g) => g.status)).toEqual(given.map(() => 'fulfilled'))
  expect((await records(project)).map((d) => d.number)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1))
  await daemon.restart({ model: [] })
  expect(readdirSync(join(daemon.dataDir, 'extensions', 'decisions')).sort()).toEqual([`${project}.json`, `t.${lead.id}.json.moved`])
})

/** A record as the first version kept it: what was asked of the user was one too. */
const first = (id: string, number: number, thread: string, more: object) =>
  ({ id, number, weight: 'notable', choice: `${id}?`, question: `Context.\n\n${id}?`, options: [{ label: 'Yes' }], about: [], at: number, rev: number, words: 1, call: `c-${id}`, via: 'lead', thread: { machine: 'm', id: thread, title: 'Lead' }, ...more })

it('reads a first version’s list as this one keeps it, once: what was asked kept apart as it was, the answered decisions still, and gives each asker back its own', async () => {
  const { cwd, project } = await up([callTool('decide', BOT), say('Done.')])
  const lead = await thread(cwd, 'Go', 'Lead')
  const mine = (await records(project))[0]!
  const machine = mine.thread!.machine
  const of = (id: string, number: number, more: object) => first(id, number, lead.id, { ...more, thread: { machine, id: lead.id, title: 'Lead' } })
  const v1 = [
    { ...mine, once: undefined },
    of('open', 2, { state: 'asked', by: 'agent' }),
    of('push', 3, { state: 'decided', by: 'user', once: true, answer: { text: 'Push', at: 4, by: 'user', on: 'board' } }),
    of('moot', 4, { state: 'changed', by: 'agent', changedBy: 'agent', answer: { text: 'Settled', at: 5, by: 'agent' } }),
    of('name', 5, { state: 'decided', by: 'user', weight: 'direction', answer: { text: 'Mine', at: 6, by: 'user', on: 'pane' } }),
    first('elsewhere', 6, 'other-thread', { state: 'asked', by: 'agent' }),
  ]
  const file = join(daemon.dataDir, 'extensions', 'decisions', `${project}.json`)
  await daemon.restart({ model: [say('Hi.')], whileStopped: () => writeFileSync(file, JSON.stringify({ version: 1, truth: { rev: 6, last: 6, decisions: v1, prepared: {} }, told: ['answer:push:4'] })) })
  const now = await records(project)
  expect(now.map((d) => [d.id, d.number, d.state, d.by])).toEqual([[mine.id, 1, 'decided', 'agent'], ['name', 5, 'decided', 'user']])
  expect(now[1]).toEqual({ ...v1[4], options: undefined, call: undefined, via: undefined, answer: { text: 'Mine', at: 6, by: 'user' } } as never)
  // Its asker's own, as they were, and which are decisions still.
  const back = await api.call('decisions.asked', { thread: lead.id }) as unknown as (Decision & { kept: boolean })[]
  expect(back.map((d) => [d.id, d.kept])).toEqual([['open', false], ['push', false], ['moot', false], ['name', true]])
  expect(back[1]).toMatchObject({ once: true, options: [{ label: 'Yes' }], answer: { by: 'user' } })
  // Numbers go on from the last; saved with the next write, as this version keeps it; read so again, nothing twice.
  await daemon.dispatch(ACTIONS.change, { id: 'D1', text: 'From me' })
  expect((await records(project)).at(-1)!.number).toBe(7)
  // Still a first version's file to an earlier daemon: its version, and what it wants of each (a weight, who answered).
  const saved = JSON.parse(readFileSync(file, 'utf8')) as { version: number; asked: unknown[]; truth: { decisions: Record<string, unknown>[] } }
  expect(saved.version).toBe(1)
  expect(saved.asked).toHaveLength(5)
  expect(saved.truth.decisions.map((d) => [d.weight, (d.answer as { by?: string } | undefined)?.by ?? null])).toEqual([['notable', null], ['direction', 'user'], ['notable', null]])
  expect((await records(project)).at(-1)).not.toHaveProperty('weight')
  await daemon.restart({ model: [] })
  expect((await records(project)).map((d) => d.id)).toEqual([mine.id, 'name', expect.any(String)])
  expect(await api.call('decisions.asked', { thread: lead.id })).toHaveLength(4)
  expect(existsSync(file)).toBe(true)
})

it('reads a file a build of this version wrote as version 2, and writes it as 1', async () => {
  const { cwd, project } = await up([callTool('decide', BOT), say('Done.')])
  await thread(cwd, 'Go')
  const file = join(daemon.dataDir, 'extensions', 'decisions', `${project}.json`)
  await daemon.restart({ model: [], whileStopped: () => writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')) as object, version: 2 })) })
  expect((await records(project)).map((d) => d.number)).toEqual([1])
  await daemon.dispatch(ACTIONS.change, { id: 'D1', text: 'From me' })
  expect((JSON.parse(readFileSync(file, 'utf8')) as { version: number }).version).toBe(1)
  expect(readdirSync(join(daemon.dataDir, 'extensions', 'decisions')).filter((f) => f.includes('.bad'))).toEqual([])
})

it('clears those the user confirmed for good, in their project alone: new threads aren’t told them, one told before is, and no agent may', async () => {
  const { cwd, project } = await up([callTools({ name: 'decide', args: BOT }, { name: 'decide', args: OFF }), say('Done.'), callTool('decide', BOT), say('There.'), say('One.'), say('Two.'), say('Three.')])
  const lane = await thread(cwd, 'Go')
  const elsewhere = join(daemon.dataDir, 'farm')
  mkdirSync(elsewhere)
  const farm = await daemon.dispatch<{ id: string }>('project.create', { path: elsewhere, name: 'Farm' })
  await thread(elsewhere, 'Go')
  const before = await thread(cwd, 'Start', 'Before')
  const told = async (id: string) => /What's decided in this project[\s\S]*?<\/decisions>/.exec(await daemon.transcript(id))?.[0]
  expect(await told(before.id)).toContain('Copying your setup starts off')

  const confirmed = (await records(project)).map(({ id, words }) => ({ id, words }))
  await expect(api.dispatch(ACTIONS.clear, { scope: project, confirmed })).rejects.toThrow('consent')
  await expect(api.dispatch(ACTIONS.clearFrom, { thread: lane.id })).rejects.toThrow('Only the lead extension')
  await expect(daemon.dispatch(ACTIONS.clear, { scope: project, confirmed: [] })).rejects.toThrow()
  await daemon.dispatch(ACTIONS.clear, { scope: project, confirmed })
  expect(await records(project)).toMatchObject([{ state: 'changed', choice: BOT.choice, why: BOT.why }, { state: 'changed', choice: OFF.choice }])
  expect((await records(farm.id)).map((d) => d.state)).toEqual(['decided'])
  expect(await daemon.dispatch(ACTIONS.list, { thread: lane.id, show: 'standing' })).toEqual([])
  expect(await daemon.dispatch(ACTIONS.list, { thread: lane.id })).toMatchObject([{ name: 'D2', cleared: true }, { name: 'D1', cleared: true }])

  const after = await thread(cwd, 'Start', 'After')
  expect(await told(after.id)).toBeUndefined()
  await daemon.send(before, 'And now?')
  expect(await daemon.transcript(before)).toContain('D1 no longer stands')

  // Kept so over a restart, its numbers never given again.
  await daemon.restart({ model: [callTool('decide', BOT), say('Again.')] })
  await thread(cwd, 'Again')
  expect((await records(project)).map((d) => [d.number, d.state])).toEqual([[1, 'changed'], [2, 'changed'], [3, 'decided']])
})

/** What a thread's messages said changed, each once. */
const changesSaid = async (id: ThreadInfo) => [...(await daemon.transcript(id)).matchAll(/<decisions_changed>\\n(.*?)\\n<\/decisions_changed>/g)].map((m) => m[1]!)
const clearAll = async (scope: string) => daemon.dispatch(ACTIONS.clear, { scope, confirmed: (await records(scope)).filter((d) => d.state === 'decided').map(({ id, words }) => ({ id, words })) })

it('says what no longer stands to each thread that came to know it after it started: its maker, whoever heard of it, and whoever asked the user; once', async () => {
  const { cwd, project } = await up([say('Up.'), callTool('decide', BOT), say('Done.'), say('Asked.'), ...Array.from({ length: 9 }, () => say('Ok.'))])
  // Each running before there was anything to tell it.
  const lead = await thread(cwd, 'Start', 'Lead')
  const lane = await daemon.call<ThreadInfo>('thread.start', { cwd, parent: lead.id, title: 'GitHub', prompt: 'Go' })
  await daemon.idle(lane)
  await daemon.until(async () => (await daemon.transcript(lead)).includes('They stand.'), 'the lead told it stands')
  await daemon.idle(lead)
  const asker = await thread(cwd, 'Start', 'Asker')
  await api.dispatch(ACTIONS.keep, { thread: asker.id, call: 'c', question: 'Keep it?', answer: 'Yes' })
  await daemon.send(asker, 'It was kept')
  await clearAll(project)
  for (const one of [lead, lane, asker]) { await daemon.send(one, 'And now?'); await daemon.send(one, 'And again?') }
  expect(await changesSaid(lead)).toEqual([`D1 no longer stands (it was “${BOT.choice}”)`])
  expect(await changesSaid(lane)).toEqual([`D1 no longer stands (it was “${BOT.choice}”)`])
  // Told D1 as it started, and its own answer since.
  expect(await changesSaid(asker)).toEqual([`D1 no longer stands (it was “${BOT.choice}”)\\nD2 no longer stands (it was “Yes”)`])
  // Nothing was set to work by the clearing alone.
  expect((await daemon.transcript(lane)).split('"role":"user"').length - 1).toBe(3)
}, 30_000)

it('says it too to threads from before what they came to know was kept, over a restart, and not what a thread did itself', async () => {
  let stored!: ReturnType<DaemonApi['state']>
  const watched = { ...decisions, setup: (superego: DaemonApi) => decisions.setup!({ ...superego, state: () => stored = superego.state() } as DaemonApi) }
  daemon = await testDaemon({ extensions: [watched, agentUi, other], model: [say('Up.'), callTool('decide', BOT), say('Done.'), say('Ok.'), say('Ok.')] })
  const cwd = join(daemon.dataDir, 'shop')
  mkdirSync(cwd)
  const { id: project } = await daemon.dispatch<{ id: string }>('project.create', { path: cwd, name: 'Shop' })
  const lead = await thread(cwd, 'Start', 'Lead')
  const lane = await daemon.call<ThreadInfo>('thread.start', { cwd, parent: lead.id, title: 'GitHub', prompt: 'Go' })
  await daemon.until(async () => (await daemon.transcript(lead)).includes('They stand.'), 'told')
  await daemon.idle(lead)
  // As an earlier daemon left them: each knowing only what it was told as it started.
  for (const { id } of [lead, lane]) await stored.set(id, { list: '', ids: {} })
  await daemon.restart({ model: [
    say('Ok.'), say('Ok.'), callTool('decide', OFF), callTool('decision_fix', { id: 'D2', take_back: 'Too small.' }), say('Done.'), say('Ok.'),
  ] })
  await clearAll(project)
  await daemon.send(lead, 'And now?')
  await daemon.send(lane, 'And now?')
  expect(await changesSaid(lead)).toHaveLength(1)
  expect(await changesSaid(lane)).toHaveLength(1)
  await daemon.send(lane, 'One more')
  await daemon.send(lane, 'And now?')
  expect(await changesSaid(lane)).toHaveLength(1)
}, 30_000)
