// Machines and threads that aren't at hand, as this computer's daemon says them (protocol's away.ts), faked for the
// window's tests: this computer (`home`), a VM an extension made for one thread (`vm`), a kept one (`kept`), and the
// project they're all of. What the daemon does behind them is other tests'.
import { FEATURES, JOBS, MESSAGE_ENTRY, placeKey, type HeldMessage, type Job, type MachineKind, type Project, type ThreadInfo } from '@superegotools/protocol'
import { fakeMachine, testThread, type FakeMachineOptions } from '../../sdk/src/testing.ts'

export const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
export const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
export const box = () => $('.dock .composer textarea') as HTMLTextAreaElement

export const VM: MachineKind = { icon: 'cloud', detail: 'Cubicle', noun: 'VM' }
const now = Date.now()
export const farm = (path = '/dev/farm', rest: Partial<Project> = {}): Project =>
  ({ id: 'farm', name: 'Hamster Farm', settings: {}, conversationProfile: 'lead', createdAt: 1, updatedAt: 1, paths: [path], ...rest })
/** A thread of the project's, in its folder. */
export const inFarm = (id: string, title: string, rest: Omit<Partial<ThreadInfo>, 'profile'> = {}, path = '/dev/farm') => testThread({
  id, title, cwd: path, project: { root: path, name: 'farm', id: 'farm' }, createdAt: now - 60_000, activeAt: now - 60_000, profile: null, ...rest,
})

/** A message of the user's, as a transcript's entry. */
export const said = (id: number, text: string) => ({ id, kind: MESSAGE_ENTRY, at: now, data: {}, model: [{ role: 'user', content: [{ type: 'text', text }] }] })
const watching = (texts: string[]) => ({ sub: `w${++subs}`, value: { entries: texts.map((text, i) => said(i + 1, text)), docs: {} } })
let subs = 0

const PROFILES = {
  'profile.ui': () => ({ hash: 'none', entries: [] }), 'profile.list': () => [], 'profile.default': () => ({ profile: undefined, from: 'none' }),
}
export const MODELS = {
  models: [{ value: 'anthropic/opus', label: 'Claude Opus 5.6', group: 'Anthropic', thinking: ['low', 'high'] }, { value: 'anthropic/haiku', label: 'Claude Haiku 5', group: 'Anthropic', thinking: [] }],
  default: { model: 'anthropic/opus' },
}

type Fake = Omit<FakeMachineOptions, 'values'> & { values?: Record<string, unknown>; texts?: string[] }
/** This computer, its daemon with all of it (`away`, `places`, `start-once`). */
export const home = ({ texts = [], values = {}, methods = {}, ...rest }: Fake = {}) => fakeMachine({
  label: 'This computer', features: [...FEATURES, 'away', 'places', 'start-once'], ...rest,
  values: { projects: [farm()], held: {}, [JOBS]: {}, ...values } as never,
  methods: { 'thread.watch': () => watching(texts), 'agent.models': () => MODELS, 'place.list': () => [], ...PROFILES, ...methods },
})

const theirs = (id: string, { texts = [], values = {}, methods = {}, entry = {}, ...rest }: Fake) => fakeMachine({
  id, features: [...FEATURES, 'start-once'], ...rest, entry: { owner: 'cloud-machines', kind: VM, ...entry },
  values: { projects: [farm('/home/me/farm')], ...values } as never,
  methods: { 'thread.watch': () => watching(texts), 'agent.models': () => MODELS, ...PROFILES, ...methods },
})
/** A VM made for thread `12`, asleep unless `state` says. Its threads are copies while it sleeps. */
export const vm = ({ state = 'asleep', entry, ...rest }: Fake = {}) => theirs('vm', {
  label: 'cubicle-7f3', state,
  threads: [inFarm('12', 'Fix the offline earnings', state === 'connected' ? {} : { copy: { at: now } }, '/home/me/farm')],
  ...rest, entry: { thread: '12', ...(state === 'connected' ? {} : { sleep: { since: now } }), ...entry },
})
/** A kept one, asleep unless `state` says: a machine like any, in every list. */
export const kept = ({ state = 'asleep', entry, ...rest }: Fake = {}) =>
  theirs('kept', { label: 'hetzner', colour: 3, state, ...rest, entry: { ...(state === 'connected' ? {} : { sleep: { since: now } }), ...entry } })

export const at = (machine: string, thread: string) => placeKey({ machine, thread })
export const job = (rest: Partial<Job> = {}): Job => ({ id: 'j1', token: 't1', what: 'start', state: 'running', title: 'Starting a cloud VM', since: Date.now(), kind: VM, ...rest })
export const held = (id: string, text: string, rest: Partial<HeldMessage> = {}): HeldMessage => ({ id, at: now, text, ...rest })

/** The window's calls of an action or method, wherever it asked it: its params. */
export const asked = (calls: { method: string; params: any }[], id: string) =>
  calls.flatMap((c) => c.method === id ? [c.params] : c.method === 'action.run' && c.params.id === id ? [c.params.params] : [])
