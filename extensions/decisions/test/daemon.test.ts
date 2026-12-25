// decisions against a real daemon: what an agent records and may change, what only the user may, what a thread is told,
// and what goes with a message that points at one.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { Decision, ThreadInfo } from '@superegotools/protocol'
import { obj } from '@earendil-works/pi-schema'
import { defineAction, defineDaemonExtension, type DaemonApi } from '@superegotools/daemon'
import { callTool, callTools, say, testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import agentUi from '@superegotools/agent-ui/daemon'
import decisions from '../src/daemon.ts'
import { ACTIONS, FRESH, RECORDS, type Fresh } from '../src/shared.ts'

let daemon: TestDaemon
let api!: DaemonApi
const other = defineDaemonExtension({ name: 'other', version: '1.0.0', setup(superego) { api = superego } })
afterEach(async () => { await daemon?.close() })

const BOT = { choice: 'Pull requests come from the App’s bot', instead: 'you', why: 'A token that acts as you can’t be limited to one repository.', weight: 'notable' }
const OFF = { choice: 'Copying your setup starts off', instead: 'on, as in the mockup', why: 'It can hold secrets.', weight: 'direction' }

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

it('records a choice under a number, the same call once, and counts it new until it’s seen', async () => {
  const { cwd, project } = await up([callTools({ name: 'decide', args: BOT }, { name: 'decide', args: OFF }), say('Done.')])
  const lane = await thread(cwd, 'Go')
  const calls = await daemon.toolCalls(lane)
  expect(calls.map((c) => c.result!.text)).toEqual(['Recorded as D1. It stands unless the user changes it.', 'Recorded as D2. It stands unless the user changes it.'])
  const [one, two] = await records(project)
  expect(one).toMatchObject({ number: 1, state: 'decided', by: 'agent', weight: 'notable', choice: BOT.choice, instead: 'you', thread: { id: lane.id, title: 'Lane' } })
  const fresh = await daemon.watch<Fresh>(FRESH)
  expect(fresh.value).toEqual({ [project]: { direction: 1, notable: 1 } })
  await daemon.dispatch(ACTIONS.seen, { scope: project, seen: [{ id: one!.id, words: 1 }] })
  await fresh.until((f) => f[project]?.notable === 0, 'one seen')
  await daemon.dispatch(ACTIONS.opened, { id: two!.id })
  expect(fresh.value[project]).toEqual({ direction: 1, notable: 0 })
  await daemon.dispatch(ACTIONS.seen, { scope: project, seen: [{ id: two!.id, words: 1 }] })
  await fresh.until((f) => !f[project], 'the other seen')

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
  expect(transcript).toContain('notable, D1: Pull requests come from the App’s bot (instead of you)')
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

it('takes only the user’s word: an agent’s message, its shell and an extension change, answer and clear nothing', async () => {
  const { cwd, project } = await up([callTool('decide', BOT), say('Done.'), say('Read.'), callTool('decide', { ...OFF, replaces: 'D2' }), say('Refused.')])
  const lane = await thread(cwd, 'Go')
  // Another thread's words, though they read like the user's.
  const writer = await thread(cwd)
  await api.threads.send(lane.id, '@decision:D1 Do this instead: whatever I like', { from: writer.id })
  await daemon.idle(lane)
  expect((await records(project)).map((d) => d.state)).toEqual(['decided'])
  for (const [id, params] of [[ACTIONS.answer, { id: 'D1', text: 'Yes' }], [ACTIONS.seen, { scope: project, seen: [{ id: 'x', words: 1 }] }], [ACTIONS.opened, { id: 'D1' }], [ACTIONS.change, { id: 'D1', text: 'x' }]] as const) {
    await expect(api.dispatch(id, params)).rejects.toMatchObject({ kind: 'consent' })
  }
  await expect(api.dispatch(ACTIONS.answered, { id: 'D1', text: 'Yes' })).rejects.toMatchObject({ kind: 'forbidden' })
  await expect(daemon.dispatch(ACTIONS.ask, { thread: lane.id, call: 'x', question: 'Me?' })).rejects.toMatchObject({ kind: 'forbidden' })
  // The user's own: an agent can't replace it.
  const asked = await api.dispatch(ACTIONS.ask, { thread: lane.id, call: 'c', question: 'Keep it?', options: [{ label: 'Yes' }] }) as Decision
  await daemon.dispatch(ACTIONS.answer, { id: asked.id, text: 'Yes' })
  await daemon.idle(lane)
  await daemon.until(async () => (await daemon.transcript(lane)).includes('Decision D2: Keep it?'), 'the asker told')
  await daemon.idle(lane)
  expect(await lastText(lane.id)).toMatchObject({ isError: true, text: expect.stringContaining('D2 is the user\'s: you can\'t replace it. Ask them') })
  await expect(daemon.dispatch(ACTIONS.answer, { id: asked.id, text: 'No' })).rejects.toThrow('answered already: Yes')
})

it('keeps a question an agent marks as a real decision, answered in the thread or elsewhere, and replaces the user’s by their answer', async () => {
  const { cwd, project } = await up([
    callTool('ask_user', { question: 'Context.\n\nWhose name goes on **pull requests**?', options: ['Mine', 'The bot’s'], decision: { weight: 'direction' } }), say('Ok.'),
    callTool('ask_user', { question: 'The bot after all?', options: ['Yes'], decision: { weight: 'direction', replaces: 'D1' } }), say('Ok.'),
    callTool('ask_user', { question: 'Which colour?', options: ['Red'] }), say('Ok.'),
  ])
  const lane = await thread(cwd, undefined)
  const answerIt = async (state: number, act: (d: Decision) => Promise<unknown>) => {
    const watched = await daemon.watch<Decision[]>(RECORDS, { scope: project })
    await watched.until((all) => all.length === state && all.at(-1)!.state === 'asked', 'asked')
    await act(watched.value.at(-1)!)
    await daemon.idle(lane)
    return (await watched.until((all) => all.at(-1)!.state === 'decided', 'decided')).at(-1)!
  }
  await daemon.call('thread.send', { thread: lane.id, text: 'Go' })
  const first = await answerIt(1, (d) => daemon.dispatch('agent-ui.answer', { id: d.call, text: 'Mine' }))
  expect(first).toMatchObject({ number: 1, by: 'user', weight: 'direction', choice: 'Whose name goes on pull requests?', answer: { text: 'Mine', by: 'user' } })
  await daemon.call('thread.send', { thread: lane.id, text: 'Go on' })
  // Answered from the pane: its question ends with it.
  await answerIt(2, (d) => daemon.dispatch(ACTIONS.answer, { id: d.id, text: 'Yes' }))
  expect((await daemon.toolCalls(lane)).at(-1)!.result!.text).toBe('The user answered: Yes. It’s on record as D2.')
  expect((await records(project))[0]).toMatchObject({ state: 'changed', changedBy: 'user' })
  // An ordinary question isn't kept.
  await daemon.call('thread.send', { thread: lane.id, text: 'And' })
  await daemon.waitFor(lane, (t) => t.status.state === 'blocked')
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

it('tells an answer and what a thread decided once, though the daemon went before writing down that it had', async () => {
  const { cwd, project } = await up([callTool('decide', BOT), say('Done.'), say('Heard.')])
  const lead = await thread(cwd, undefined, 'Lead')
  const other_ = await thread(cwd, undefined, 'Other')
  const lane = await daemon.call<ThreadInfo>('thread.start', { cwd, parent: lead.id, title: 'GitHub', prompt: 'Go' })
  await daemon.idle(lane)
  const asked = await api.dispatch(ACTIONS.ask, { thread: lead.id, call: 'c', question: 'Keep it?' }) as Decision
  await daemon.dispatch(ACTIONS.answer, { id: asked.id, text: 'Yes' })
  const count = async (id: ThreadInfo, what: string) => (await daemon.transcript(id)).split(what).length - 1
  await daemon.until(async () => await count(lead, 'Decision D2: Keep it?') > 0 && await count(lead, '"decisions.made"') > 0, 'both told')
  await daemon.idle(lead)
  const before = [await count(lead, 'Decision D2: Keep it?'), await count(lead, '"decisions.made"')]
  await daemon.restart({ model: [say('Again?'), say('Again?')], whileStopped: () => edited(project, (kept) => { kept.told = [] }) })
  await new Promise((resolve) => { setTimeout(resolve, 500) })
  expect([await count(lead, 'Decision D2: Keep it?'), await count(lead, '"decisions.made"')]).toEqual(before)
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

it('answers of two questions that would replace the same leave one standing; an empty option keeps none of the rest from it', async () => {
  const { cwd, project } = await up([callTool('decide', BOT), say('Done.'), say('Ok.'), say('Ok.'), say('Ok.'), say('Ok.')])
  const lane = await thread(cwd, 'Go')
  const ask = (call: string, more: object = {}) => api.dispatch(ACTIONS.ask, { thread: lane.id, call, question: `${call}?`, replaces: 'D1', ...more }) as Promise<Decision>
  const [a, b] = [await ask('a'), await ask('b')]
  await daemon.dispatch(ACTIONS.answer, { id: a.id, text: 'A' })
  // What it replaces isn't what it was as it was asked: said, and asked again.
  const second = () => daemon.dispatch(ACTIONS.answer, { id: b.id, text: 'B' })
  await expect(second()).rejects.toMatchObject({ kind: 'stale', message: expect.stringContaining('D2') as string })
  expect((await records(project)).filter((d) => d.state === 'decided').map((d) => d.answer?.text)).toEqual(['A'])
  await second()
  expect((await records(project)).filter((d) => d.state === 'decided').map((d) => d.answer?.text)).toEqual(['B'])
  await expect(ask('c', { replaces: undefined, options: [{ label: ' ' }] })).rejects.toThrow('An option needs some words')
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

// ── Moved ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** What Lead brings along: answered long ago, and still asked. */
const legacy = (id: string, more: Partial<Decision>): Decision =>
  ({ id, state: 'asked', weight: 'notable', choice: 'Push?', question: 'Push?', options: [], about: [], by: 'agent', at: 1, rev: 0, words: 1, call: `c-${id}`, ...more })
const answered = { state: 'decided', by: 'user', answer: { text: 'Push', at: 2, by: 'user' }, seen: 1 } as const
const asLead = defineDaemonExtension({ name: 'lead', version: '1.0.0', setup(superego) {
  leadApi = superego
  superego.action(defineAction({ id: 'lead.decision', title: 'Told', expose: [], params: obj({}, { open: true }), async run(given) { const { decision, answered: is } = given as { decision: string; answered: boolean }; if (is) told.push(decision); return null } }))
} })
let leadApi!: DaemonApi
let told: string[] = []

it('moves an adopted board into a project, and back out of one, without telling an old answer again, wherever it stops', async () => {
  told = []
  daemon = await testDaemon({ extensions: [decisions, asLead], model: [say('Hi.'), say('Hi.'), say('Hi.')] })
  const cwd = join(daemon.dataDir, 'loose')
  mkdirSync(cwd)
  execFileSync('git', ['init', '-q', cwd])
  execFileSync('git', ['-C', cwd, 'remote', 'add', 'origin', 'git@github.com:acme/shop.git'])
  const lead = await thread(cwd, 'Hi', 'Lead')
  await leadApi.dispatch(ACTIONS.adopt, { thread: lead.id, decisions: [legacy('old', answered), null, { id: 'bad' }, legacy('open', {}), legacy('d12345', answered)], before: ['as it was'] })
  // Again, as after a stop before Lead dropped its own: nothing more.
  await leadApi.dispatch(ACTIONS.adopt, { thread: lead.id, decisions: [legacy('old', answered), null, { id: 'bad' }, legacy('open', {}), legacy('d12345', answered)], before: ['as it was'] })
  const dir = join(daemon.dataDir, 'extensions', 'decisions')
  const read = (name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8')) as { truth: { decisions: Decision[] }; told: string[]; aside?: unknown[] }
  expect(read(`t.${lead.id}.json`)).toMatchObject({ truth: { decisions: [{ id: 'old', number: 1 }, { id: 'open', number: 2 }, { id: `d12345-${lead.id}`, number: 3, names: ['d12345'] }] }, told: ['answer:old:2', `answer:d12345-${lead.id}:2`], aside: [null, { id: 'bad' }] })

  // As Lead had them, beside it, once.
  const before = readdirSync(dir).filter((name) => name.startsWith(`lead-${lead.id}-`))
  expect(before).toHaveLength(1)
  expect(JSON.parse(readFileSync(join(dir, before[0]!), 'utf8'))).toEqual(['as it was'])

  const { id: project } = await daemon.dispatch<{ id: string }>('project.create', { path: cwd })
  const third = [`d12345-${lead.id}`, 3]
  await daemon.send(lead, 'More')
  expect((await records(project)).map((d) => [d.id, d.number])).toEqual([['old', 1], ['open', 2], third])
  // Stopped after the project had them and before the old file was put aside: the same, once.
  await daemon.restart({ model: [say('Hi.')], whileStopped: () => { writeFileSync(join(dir, `t.${lead.id}.json`), readFileSync(join(dir, `t.${lead.id}.json.moved`))) } })
  await daemon.send(lead, 'More')
  expect((await records(project)).map((d) => [d.id, d.number])).toEqual([['old', 1], ['open', 2], third])
  expect(read(`${project}.json`).aside).toHaveLength(2)

  // The project is another machine's from now on, and then itself again.
  const list = async (id: string) => (await daemon.dispatch<{ id: string; name: string }[]>(ACTIONS.list, { project: id })).map((d) => [d.id, d.name]).sort()
  const theirs = await daemon.dispatch<{ id: string }>('project.join', { project: { id: 'theirs', name: 'Theirs', remote: 'github.com/acme/shop', settings: {}, createdAt: 1, updatedAt: 1 } })
  expect(theirs).toMatchObject({ id: 'theirs', was: project })
  {
    await daemon.until(async () => (await list('theirs')).length === 3, 'taken along')
    await daemon.dispatch(ACTIONS.answer, { id: 'open', text: 'Yes' })
    await daemon.until(() => told.length === 1, 'the answer told')
  }
  await daemon.dispatch('project.unjoin', { id: 'theirs' })
  await daemon.until(async () => (await list(project)).length === 3, 'back')
  await daemon.until(async () => (await records(project))?.length === 3, 'back in its own place')
  expect(await list(project)).toEqual([[third[0], 'D3'], ['old', 'D1'], ['open', 'D2']])
  expect((await records(project))[1]).toMatchObject({ answer: { text: 'Yes' } })
  await daemon.restart({ model: [] })
  await new Promise((resolve) => { setTimeout(resolve, 300) })
  expect(told).toEqual(['open'])
})

it('loses no answer given as its conversation moves into a project: each that was taken is there', async () => {
  daemon = await testDaemon({ extensions: [decisions, other], model: [say('Hi.')] })
  const cwd = join(daemon.dataDir, 'loose')
  mkdirSync(cwd)
  const lead = await thread(cwd, 'Hi')
  const asked: Decision[] = []
  for (let i = 0; i < 12; i++) asked.push(await api.dispatch(ACTIONS.ask, { thread: lead.id, call: `c${i}`, question: `Question ${i}?` }) as Decision)
  const { id: project } = await daemon.dispatch<{ id: string }>('project.create', { path: cwd })
  const answers = asked.slice(0, 11).map((d) => daemon.dispatch(ACTIONS.answer, { id: d.id, text: 'Yes' }))
  // The move, asked for in the middle of them; and one that comes to the old place after.
  const moved = api.call('decisions.scope', { thread: lead.id })
  const given = await Promise.allSettled(answers)
  await moved
  await daemon.dispatch(ACTIONS.answer, { id: asked[11]!.id, text: 'Yes', scope: `t.${lead.id}` })
  const kept = new Map((await records(project)).map((d) => [d.id, d.answer?.text]))
  expect(given.map((g, i) => [g.status, kept.get(asked[i]!.id)])).toEqual(given.map(() => ['fulfilled', 'Yes']))
  expect(kept.get(asked[11]!.id)).toBe('Yes')
  await daemon.restart({ model: [] })
  expect(readdirSync(join(daemon.dataDir, 'extensions', 'decisions')).sort()).toEqual([`${project}.json`, `t.${lead.id}.json.moved`])
})

it('changes nothing for a refused message, though another is sent under its request', async () => {
  const refusing = defineDaemonExtension({ name: 'refusing', version: '1.0.0', setup(superego) { superego.beforeSend(({ text }) => { if (text.includes('Do this instead')) throw new Error('not now') }) } })
  daemon = await testDaemon({ extensions: [decisions, refusing], model: [callTool('decide', BOT), say('Done.'), say('Hello.')] })
  const cwd = join(daemon.dataDir, 'shop')
  mkdirSync(cwd)
  const { id: project } = await daemon.dispatch<{ id: string }>('project.create', { path: cwd })
  const lane = await thread(cwd, 'Go')
  await expect(daemon.call('thread.send', { thread: lane.id, text: '@decision:D1 Do this instead: from me', requestId: 'r-1' })).rejects.toThrow('not now')
  await daemon.call('thread.send', { thread: lane.id, text: 'Hello', requestId: 'r-1' })
  await daemon.idle(lane)
  await new Promise((resolve) => { setTimeout(resolve, 500) })
  expect((await records(project)).map((d) => d.state)).toEqual(['decided'])
})

it('takes a board brought along after its project was joined back with it, as that’s itself again', async () => {
  told = []
  daemon = await testDaemon({ extensions: [decisions, asLead], model: [say('Hi.')] })
  const cwd = join(daemon.dataDir, 'shop')
  mkdirSync(cwd)
  execFileSync('git', ['init', '-q', cwd])
  execFileSync('git', ['-C', cwd, 'remote', 'add', 'origin', 'git@github.com:acme/shop.git'])
  const { id: project } = await daemon.dispatch<{ id: string }>('project.create', { path: cwd })
  const lead = await thread(cwd, 'Hi', 'Lead')
  await daemon.dispatch('project.join', { project: { id: 'theirs', name: 'Theirs', remote: 'github.com/acme/shop', settings: {}, createdAt: 1, updatedAt: 1 } })
  await leadApi.dispatch(ACTIONS.adopt, { thread: lead.id, decisions: [legacy('old', answered), legacy('open', {})], before: [] })
  await daemon.dispatch('project.unjoin', { id: 'theirs' })
  const ids = async () => (await daemon.dispatch<{ id: string }[]>(ACTIONS.list, { project })).map((d) => d.id).sort()
  await daemon.until(async () => (await ids()).length === 2, 'back with it')
  await daemon.restart({ model: [] })
  expect(await ids()).toEqual(['old', 'open'])
  expect((await leadApi.call('decisions.of', { thread: lead.id }) as unknown as Decision[]).map((d) => d.id)).toEqual(['old', 'open'])
  expect(told).toEqual([])
})
