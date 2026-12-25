// Boards as people have them, brought along: each lead's state as an older Lead kept it, taken from a real machine into a
// folder (`SUPEREGO_LEAD_STATES`: one JSON file each, by its thread), stopped at every write on the way. Nothing of it is
// in the repository, so without that folder this is skipped.
import { mkdirSync, readdirSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import type { AskedDecision } from 'superego'
import { LEAD_MODULE, leadTest, profile } from './harness.ts'

const t = leadTest()
const dir = process.env.SUPEREGO_LEAD_STATES
type Old = { id: string; question: string; options: unknown[]; about: string[]; at: number; call?: string; images?: string[]; open?: unknown; answer?: { text: string; at: number; by: string; on?: string } }
type State = { decisions?: Old[] } & Record<string, unknown>

/** Lead with each thread's state as its title names it, stopped where `global.stops` says: before they're handed over, or before its own are dropped. */
const seeded = (states: Record<string, State>) => ({
  ...profile({ tickMs: 100 }),
  'lead.ts': `import { lead } from ${JSON.stringify(LEAD_MODULE)}
const shipped = lead({ tickMs: 100 })
const states = ${JSON.stringify(states)}
export default { ...shipped, setup(api) {
  const stored = api.state(), seeding = new Map()
  const seed = (id) => { if (!seeding.has(id)) seeding.set(id, (async () => { const { title } = await api.threads.get(id); if (states[title] && !(await stored.get(id))?.seeded) await stored.set(id, { ...states[title], seeded: true }) })()); return seeding.get(id) }
  const stop = (where) => { if (globalThis.leadStops === where) throw new Error('Stopped: ' + where) }
  api.method('lead.saved', ({ id }) => stored.get(id))
  return shipped.setup({ ...api,
    dispatch: async (id, ...rest) => { if (id === 'decisions.adopt') stop('before'); return api.dispatch(id, ...rest) },
    state: () => ({ ...stored, get: async (id) => { await seed(id); return stored.get(id) }, update: async (id, edit) => { await seed(id); return stored.update(id, (was) => { const next = edit(was); if (was?.decisions && !next?.decisions) stop('between'); return next }) } }),
  })
} }`,
})
/** DESIGN's statement (Going back): a lead's old questions, put in the newest of its thread's state. */
const BACK = `UPDATE document_revisions SET content = json_set(content, '$.ext.lead.decisions', json(?1))
  WHERE (document_id, seq) = (SELECT r.document_id, r.seq FROM document_revisions r JOIN documents d ON d.id = r.document_id
    WHERE d.kind = 'superego.session' AND d.owner_id = ?2 AND d.retired_at IS NULL AND r.kind = 'base' ORDER BY r.seq DESC LIMIT 1)`
const stops = (where?: string) => { (globalThis as { leadStops?: string | undefined }).leadStops = where }

it.skipIf(!dir)('brings every real board along whole, once, wherever it stops, and tells no lead an old answer', async () => {
  const states: Record<string, State> = {}
  for (const file of readdirSync(dir!)) {
    // What would start or send something is left out: only the board is looked at.
    const { queue: _q, sending: _s, outbox: _o, remote: _r, held: _h, ...state } = JSON.parse(readFileSync(join(dir!, file), 'utf8')) as State
    states[file.replace('.json', '')] = state
  }
  const all = Object.entries(states).flatMap(([title, s]) => (s.decisions ?? []).map((d) => ({ ...d, title })))
  console.log(`${Object.keys(states).length} boards, ${all.length} decisions, ${all.filter((d) => !d.answer).length} open`)
  stops('before')
  await t.upWithBox({ tickMs: 100 }, [], [], [], seeded(states))
  const daemon = t.daemon!
  const cwd = join(daemon.dataDir, 'project')
  mkdirSync(cwd)
  await daemon.dispatch('project.create', { path: cwd, name: 'Project' })
  const leads: { title: string; id: string }[] = []
  for (const title of Object.keys(states)) leads.push({ title, id: (await daemon.thread(undefined, { title, cwd })).id })
  const of = async (id: string) => (await daemon.call<AskedDecision[]>('decisions.of', { thread: id }))
  const saved = (id: string) => daemon.call<State | null>('lead.saved', { id })
  const looked = async () => { for (const { id } of leads) await daemon.until(async () => Boolean(await saved(id)), 'looked at') ; await new Promise((resolve) => { setTimeout(resolve, 1_000) }) }
  const transcripts = async () => Promise.all(leads.map(({ id }) => daemon.transcript(id)))

  // Stopped before they were handed over: nothing's gone, and the board still shows what's open.
  await looked()
  for (const { id, title } of leads) { expect(await of(id)).toEqual([]); expect((await saved(id))!.decisions ?? []).toEqual(states[title]!.decisions) }

  // Stopped once they were, before the lead dropped its own; the user answers what's open meanwhile.
  stops('between')
  await daemon.restart({ model: [] })
  await looked()
  await daemon.until(async () => (await Promise.all(leads.map(({ id }) => of(id)))).flat().length === all.length, 'all handed over', 20_000)
  const numbers = new Map((await Promise.all(leads.map(({ id }) => of(id)))).flat().map((d) => [d.id, d.number]))
  for (const { id, title } of leads) expect((await saved(id))!.decisions ?? []).toEqual(states[title]!.decisions)
  const open = all.filter((d) => !d.answer)
  for (const d of open) await daemon.dispatch('decisions.answer', { id: d.id, text: 'Answered meanwhile' })

  // On to the end, and once more.
  stops()
  for (let i = 0; i < 2; i++) { await daemon.restart({ model: [] }); await looked() }
  await daemon.until(async () => (await Promise.all(leads.map(({ id }) => saved(id)))).every((s) => !s!.decisions), 'dropped')
  for (const { id, title } of leads) {
    const { decisions = [], ...rest } = states[title]!
    const now = await of(id)
    expect(now.map((d) => d.id)).toEqual(decisions.map((d) => d.id))
    for (const [i, was] of decisions.entries()) {
      const d = now[i]!
      const answer = was.answer ?? { text: 'Answered meanwhile', by: 'user' }
      expect(d).toMatchObject({
        question: was.question, options: was.options, about: was.about, at: was.at, once: true, number: numbers.get(was.id), state: answer.by === 'user' ? 'decided' : 'changed',
        ...(was.call ? { call: was.call } : {}), ...(was.images ? { images: was.images } : {}), ...(was.open ? { open: was.open } : {}),
        answer: { ...was.answer, text: answer.text, by: answer.by === 'user' ? 'user' : 'agent' },
      })
    }
    // The rest of the lead's state is as it was.
    for (const key of ['reports', 'last'] as const) expect((await saved(id))![key]).toEqual(rest[key])
    expect(Boolean((await saved(id))!.plan)).toBe(Boolean(rest.plan))
  }
  // All of a project's have numbers of their own, and the only answers told are those just given.
  expect(new Set(numbers.values()).size).toBe(all.length)
  const said = (await transcripts()).join('\n')
  expect(said.split('→ Answered meanwhile').length - 1).toBe(open.length)
  // Told, one goes by its number and with the question. (`Decision D9: …` and `<question>` are how Lead's instructions say it reads.)
  const told = new Set([...said.matchAll(/Decision D(\d+): (.)/g)].filter(([, , next]) => next !== '…' && next !== '<').map((m) => Number(m[1])))
  expect([...told]).toEqual(open.map((d) => numbers.get(d.id)))

  // And back by hand, as DESIGN says (Going back): what each had, put in its state as it was with the daemon stopped.
  const dir_ = join(daemon.dataDir, 'extensions', 'decisions')
  stops('before')
  await daemon.restart({ model: [], whileStopped: () => {
    const db = new DatabaseSync(join(daemon.dataDir, readdirSync(daemon.dataDir).find((f) => f.endsWith('.sqlite') && f !== 'away.sqlite')!))
    for (const name of readdirSync(dir_).filter((f) => f.endsWith('.json.before'))) {
      const thread = /^lead-(.+)-[0-9a-f]{12}\.json\.before$/.exec(name)![1]!
      const { changes } = db.prepare(BACK).run(readFileSync(join(dir_, name), 'utf8'), Number(thread))
      expect(changes).toBe(1)
    }
    db.close()
    renameSync(dir_, `${dir_}.aside`)
  } })
  await looked()
  for (const { id, title } of leads) expect((await saved(id))!.decisions ?? []).toEqual(states[title]!.decisions ?? [])
  // This version again: all of them along once more.
  stops()
  await daemon.restart({ model: [] })
  await daemon.until(async () => (await Promise.all(leads.map(({ id }) => of(id)))).flat().length === all.length, 'along again', 20_000)
}, 240_000)
