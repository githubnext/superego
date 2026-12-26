// Boards as people have them, brought along: each lead's state as an older Lead kept it, taken from a real machine into a
// folder (`SUPEREGO_LEAD_STATES`: one JSON file each, by its thread), stopped at the write that brings them along.
// Nothing of it is in the repository, so without that folder this is skipped.
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { LEAD_MODULE, leadTest, profile } from './harness.ts'

const t = leadTest()
const dir = process.env.SUPEREGO_LEAD_STATES
type Old = { id: string; question: string; options: unknown[]; about: string[]; at: number; call?: string; images?: string[]; open?: unknown; answer?: { text: string; at: number; by: string; on?: string } }
type State = { decisions?: Old[]; asks?: Old[] } & Record<string, unknown>

/** Lead with each thread's state as its title names it, stopped where `global.leadStops` says: as its own are brought along. */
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
    state: () => ({ ...stored, get: async (id) => { await seed(id); return stored.get(id) }, update: async (id, edit) => { await seed(id); return stored.update(id, (was) => { const next = edit(was); if (was?.decisions && !next?.decisions) stop('along'); return next }) } }),
  })
} }`,
})
const stops = (where?: string) => { (globalThis as { leadStops?: string | undefined }).leadStops = where }

it.skipIf(!dir)('brings every real board along whole, once, wherever it stops, and tells no lead an old answer', async () => {
  const states: Record<string, State> = {}
  for (const file of readdirSync(dir!)) {
    // What would start or send something is left out: only the board is looked at.
    const { queue: _q, sending: _s, outbox: _o, remote: _r, held: _h, ...state } = JSON.parse(readFileSync(join(dir!, file), 'utf8')) as State
    states[file.replace('.json', '')] = state
  }
  const all = Object.entries(states).flatMap(([title, s]) => (s.decisions ?? []).map((d) => ({ ...d, title })))
  console.log(`${Object.keys(states).length} boards, ${all.length} questions, ${all.filter((d) => !d.answer).length} open`)
  stops('along')
  await t.upWithBox({ tickMs: 100 }, [], [], [], seeded(states))
  const daemon = t.daemon!
  const cwd = join(daemon.dataDir, 'project')
  mkdirSync(cwd)
  await daemon.dispatch('project.create', { path: cwd, name: 'Project' })
  const leads: { title: string; id: string }[] = []
  for (const title of Object.keys(states)) leads.push({ title, id: (await daemon.thread(undefined, { title, cwd })).id })
  const saved = (id: string) => daemon.call<State | null>('lead.saved', { id })
  const looked = async () => { for (const { id } of leads) await daemon.until(async () => Boolean(await saved(id)), 'looked at') ; await new Promise((resolve) => { setTimeout(resolve, 1_000) }) }

  // Stopped as they're brought along: nothing's gone.
  await looked()
  for (const { id, title } of leads) expect((await saved(id))!.decisions ?? []).toEqual(states[title]!.decisions ?? [])

  // On to the end, and once more: each lead's own, under their new name, whole; none numbered, none told.
  stops()
  for (let i = 0; i < 2; i++) { await daemon.restart({ model: [] }); await looked() }
  await daemon.until(async () => (await Promise.all(leads.map(({ id }) => saved(id)))).every((s) => !s!.decisions), 'along')
  for (const { id, title } of leads) {
    const { decisions = [], ...rest } = states[title]!
    expect((await saved(id))!.asks).toEqual(decisions)
    for (const key of ['reports', 'last'] as const) expect((await saved(id))![key]).toEqual(rest[key])
    expect(Boolean((await saved(id))!.plan)).toBe(Boolean(rest.plan))
    expect(await daemon.dispatch('decisions.list', { thread: id })).toEqual([])
  }
  // The user answers what's open: each told once, and only those.
  const open = all.filter((d) => !d.answer)
  for (const d of open) await daemon.dispatch('lead.decide', { id: leads.find((l) => l.title === d.title)!.id, decision: d.id, text: 'Answered meanwhile' })
  await daemon.until(async () => (await Promise.all(leads.map(({ id }) => daemon.transcript(id)))).join('\n').split('→ Answered meanwhile').length - 1 === open.length, 'told', 20_000)
}, 240_000)
