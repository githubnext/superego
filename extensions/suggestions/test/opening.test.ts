// How a draft might open: what the model is told (the folder's git state, recent commits, open tickets, the project's
// other conversations like it), what's read of its answer (three at most, no commands), a tk ticket read, and which
// threads are the draft's peers.
import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { testThread } from '@superegotools/sdk/testing'
import type { Project, ProfileRef } from '@superegotools/protocol'
import { openersOf, openingRequestOf, OPENING_SYSTEM } from '../src/opening.ts'
import { openTickets, ticketOf, TICKETS_READ } from '../src/state.ts'
import { peersOf } from '../src/peers.ts'

it('tells the model where the draft works, how its folder stands and what its peers last said', () => {
  const { systemPrompt, prompt } = openingRequestOf(
    { cwd: '~/dev/tuna', profile: 'lead', title: 'Tuna' },
    { branch: 'main', uncommitted: 2, unpushed: 1, commits: ['Fix the icon cache', 'Combo mode hints'], tickets: ['[in progress] Profile the indexer', 'Nightly load tests'] },
    [{ machine: 'workbox', title: 'Load tests', answer: 'Load tests pass at\n2k rps.' }, { machine: 'Mac', title: 'Combo mode' }],
  )
  expect(systemPrompt).toBe(OPENING_SYSTEM)
  expect(prompt).toContain('A new conversation ("Tuna", on the lead profile), in ~/dev/tuna.')
  expect(prompt).toContain('Git: on main; 2 files changed, not committed; 1 commit not pushed.')
  expect(prompt).toContain('Recent commits, newest first:\n- Fix the icon cache\n- Combo mode hints')
  expect(prompt).toContain('Open tickets:\n- [in progress] Profile the indexer\n- Nightly load tests')
  expect(prompt).toContain('- On workbox, "Load tests", last said: Load tests pass at 2k rps.\n- On Mac, "Combo mode"')
  expect(prompt).toMatch(/as JSON:$/)
})

it('leaves out what it doesn\'t know: a folder that isn\'t a repository, no tickets, no peers', () => {
  const { prompt } = openingRequestOf({ cwd: '/tmp/x' }, {}, [])
  expect(prompt).toBe('A new conversation, in /tmp/x.\n\nThe user\'s likely first messages, as JSON:')
})

it('reads three openers at most from the reply, without commands or skills', () => {
  expect(openersOf('{"suggestions": ["Profile the indexer", "/archive", "$ship", "Run the load tests", "Land the fix", "Write the docs"]}'))
    .toEqual(['Profile the indexer', 'Run the load tests', 'Land the fix'])
  expect(openersOf('```json\n["Profile the indexer"]\n```')).toEqual(['Profile the indexer'])
  expect(openersOf('No idea.')).toEqual([])
})

it('reads a tk ticket, and lists a folder\'s open ones most pressing first', async () => {
  const ticket = (id: string, status: string, priority: number, title: string) =>
    `---\nid: ${id}\nstatus: ${status}\ndeps: []\npriority: ${priority}\n---\n\n# ${title}\n\nMore about it.\n\n## Design\n\nAnd its design.\n`
  expect(ticketOf(ticket('t-1', 'open', 1, 'Fix the parser'))).toEqual({ status: 'open', priority: 1, title: 'Fix the parser' })
  expect(ticketOf('# Not a ticket')).toBeUndefined()

  const dir = await mkdtemp(join(tmpdir(), 'superego-opening-'))
  expect(await openTickets(dir)).toEqual([])
  await mkdir(join(dir, '.tickets'))
  await writeFile(join(dir, '.tickets', 't-1.md'), ticket('t-1', 'open', 3, 'Write the docs'))
  await writeFile(join(dir, '.tickets', 't-2.md'), ticket('t-2', 'closed', 0, 'Done already'))
  await writeFile(join(dir, '.tickets', 't-3.md'), ticket('t-3', 'open', 1, 'Fix the parser'))
  await writeFile(join(dir, '.tickets', 't-4.md'), ticket('t-4', 'in_progress', 2, 'Profile the indexer'))
  expect(await openTickets(dir)).toEqual(['[in progress] Profile the indexer', 'Fix the parser', 'Write the docs'])
  // A folder of more than are read: the most recently changed only.
  const many = Array.from({ length: TICKETS_READ }, (_, n) => n)
  await Promise.all(many.map((n) => writeFile(join(dir, '.tickets', `old-${n}.md`), ticket(`old-${n}`, 'closed', 0, `Old ${n}`))))
  const old = new Date(Date.now() - 60_000)
  await Promise.all(many.map((n) => utimes(join(dir, '.tickets', `old-${n}.md`), old, old)))
  await writeFile(join(dir, '.tickets', 't-5.md'), ticket('t-5', 'open', 0, 'Newest'))
  expect(await openTickets(dir)).toEqual(['[in progress] Profile the indexer', 'Newest', 'Fix the parser', 'Write the docs'])
  await Promise.all(['t-1', 't-3', 't-4', 't-5'].map((id) => utimes(join(dir, '.tickets', `${id}.md`), new Date(0), new Date(0))))
  await writeFile(join(dir, '.tickets', 't-6.md'), ticket('t-6', 'open', 0, 'Only this'))
  expect(await openTickets(dir)).toEqual(['Only this'])
  await rm(dir, { recursive: true, force: true })
})

it('finds the draft\'s peers: its project\'s threads on its profile, on any machine, top-level and in use', () => {
  const lead: ProfileRef = { name: 'lead', scope: 'user', dir: '/profiles/lead' }
  const project = (paths: string[]) => ({ id: 'tuna', name: 'Tuna', paths, settings: {}, createdAt: 0, updatedAt: 0 }) as Project
  const of = (id: string, rest: Parameters<typeof testThread>[0] = {}) =>
    testThread({ id, title: id, profile: lead, project: { root: '/dev/tuna', name: 'Tuna', id: 'tuna' }, ...rest })
  const machines = [{ id: 'local', label: 'This computer' }, { id: 'box', label: 'workbox' }]
  const projects = { local: [project(['/Users/me/tuna'])], box: [project(['/home/me/tuna'])] }
  const threads = {
    local: [of('old-lead', { activeAt: 1 }), of('plain', { profile: null }), of('lane', { parent: 'old-lead' })],
    box: [of('box-lead', { activeAt: 5 }), of('gone', { archived: true }), of('elsewhere', { project: { root: '/x', name: 'x', id: 'x' } })],
  }
  const peers = peersOf({ machine: 'local', cwd: '/Users/me/tuna', profile: 'lead' }, machines, projects, threads)
  expect(peers.map((p) => [p.machine.label, p.thread.id])).toEqual([['workbox', 'box-lead'], ['This computer', 'old-lead']])
  // Outside any project, or on no profile: none.
  expect(peersOf({ machine: 'local', cwd: '/Users/me/other', profile: 'lead' }, machines, projects, threads)).toEqual([])
  expect(peersOf({ machine: 'local', cwd: '/Users/me/tuna' }, machines, projects, threads)).toEqual([])
})
