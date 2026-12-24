// Threads on VMs of their own (run by `test/look.sh <dir> cloud`), in the real window: what this computer's daemon would
// say of them (places, jobs, held messages, machines that sleep, copies) is made up on its way to the window, as
// machines.mjs makes up its machines; everything drawn is the app's. The thread they're about is a real one, answered by
// the replayed model on this computer, said to be on a VM: its transcript is read from here, as a copy is. Shots into
// $SUPEREGO_SHOWCASE_OUT, light and dark, each named as the mockup it was built to.
import { app, ipcMain } from 'electron'
import { openApp, threadRow } from './harness.mjs'
import { threads } from './showcase/threads.mjs'

const OPUS = 'anthropic/claude-opus-5-6'
const group = (name) => ['Opus 5.6', 'Sonnet 5.6', 'Haiku 5'].map((model) => ({ value: `anthropic/claude-${model.toLowerCase().replace(/[ .]/g, '-')}`, label: `Claude ${model}`, group: name, thinking: ['low', 'medium', 'high'] }))
const MODELS = { models: group('Anthropic'), default: { model: OPUS, thinking: 'medium' } }
const VM = { icon: 'cloud', detail: 'Cubicle', noun: 'VM' }
const PROMPT = threads[0].prompt
const ME = 'Fix the offline earnings'

// ── What's made up ────────────────────────────────────────────────────────────────────────────────────────────────
const FEATURES = ['projects', 'thread-model', 'thread-snooze', 'thread-archived', 'thread-handoff-draft', 'default-profile']
const machine = (id, rest) => ({ id, label: id, state: 'connected', features: FEATURES, extensions: [], machine: { id: `${id}-daemon`, hostname: id }, ...rest })
const vm = (id, thread, state) => machine(id, { owner: 'cloud-machines', kind: VM, thread, state, ...(state === 'connected' ? {} : { sleep: { since: Date.now() } }) })
/** All of it, changed by the scene, then told (`tell`). `real`: the thread on this computer that `vm` is said to have. */
const S = { away: false, machines: [], project: undefined, threads: {}, archived: [], jobs: {}, held: {}, places: [], describe: {}, real: undefined }
const at = (id, thread) => `${id}/${thread}`
const others = () => [machine('workbox', { colour: 4 }), ...S.machines]
const withMachines = (list) => [...list.filter((m) => m.id === 'local').map((m) => S.away ? { ...m, colour: 1, features: [...(m.features ?? []), 'places'] } : m), ...(S.project ? others() : [])]
const mine = (list) => [...(S.threads.local ?? []), ...list.filter((t) => t.id !== S.real)]
const VALUES = { jobs: () => S.jobs, held: () => S.held }
const part = (value, scope) => scope === undefined ? value : value[scope] ?? null
/** The window's watches answered here, by their sub: what each has now. */
const subs = new Map()
let count = 0
const watch = (kind, now, machine, key) => { const sub = `cloud-${++count}`; subs.set(sub, { kind, now, machine, key }); return { ok: true, result: { sub, value: now() } } }
const LISTS = new Set()

const handle = ipcMain.handle.bind(ipcMain)
const answer = (value) => ({ ok: true, result: value })
ipcMain.handle = (channel, run) => handle(channel, channel === 'superego:machines'
  ? async (...args) => withMachines(await run(...args))
  : channel !== 'superego:call' ? run : async (event, id, method, params = {}) => {
    const real = (m = method, p = params) => run(event, 'local', m, p)
    if (method === 'unwatch' && subs.delete(params.sub)) return answer(null)
    // The link went under it: nobody knows whether it was done.
    if (S.lose && ['thread.send', 'thread.start'].includes(method === 'action.run' ? params.id : method)) return { ok: false, error: { kind: 'undecided', message: 'The connection was lost' } }
    if (method === 'agent.models') return answer(id === 'local' || id === 'workbox' ? MODELS : { ...MODELS, models: group('OpenRouter') })
    if (id === 'local') {
      if (method === 'suggestions.opening') return answer({ prompts: [] })
      if (method === 'action.run' && params.id === 'thread.resolve') return answer({ profileFrom: 'none', agentTitle: "Superego's own agent", model: params.params.model ?? OPUS, modelFrom: 'machine', thinking: 'medium', available: true })
      if (method === 'value.watch' && VALUES[params.key]) return watch('value.changed', () => part(VALUES[params.key](), params.scope), id, params.key)
      if (method === 'place.list') return answer(S.places)
      if (method === 'place.describe') return answer(S.describe)
      if (method === 'job.log') return answer(params.from ? { text: '', next: params.from } : { text: '+ pnpm install --frozen-lockfile\nLockfile is up to date, resolution step is skipped\nPackages: +214\n+ pnpm build\n', next: 1 })
      if (method === 'thread.list' && params.archived) { const got = await real(); return got.ok ? answer([...S.archived, ...got.result]) : got }
      // Its lists without the thread said to be elsewhere, and with the starts.
      if (method === 'threads.watch' && !params.hidden && !params.snoozed) {
        const got = await real()
        if (got.ok) { LISTS.add(got.result.sub); S.list = got.result.value; got.result.value = mine(got.result.value) }
        return got
      }
      if (method === 'thread.watch' && params.thread.startsWith('start.')) return watch('watch.ops', () => ({ entries: [], docs: {} }), id)
      if (method === 'thread.watch' && params.thread.startsWith('kept.')) return real(method, { ...params, thread: S.real })
      return run(event, id, method, params)
    }
    if (id === 'app') return run(event, id, method, params)
    // workbox and the VMs: their threads and projects; the real thread's transcript, read here.
    if (method === 'thread.watch' || method === 'thread.history') return params.thread === '12' ? real(method, { ...params, thread: S.real }) : watch('watch.ops', () => ({ entries: [], docs: {} }), id)
    if (method === 'threads.watch') return watch('threads.changed', () => params.hidden || params.snoozed ? [] : S.threads[id] ?? [], id)
    if (method === 'value.watch') return watch('value.changed', () => params.key === 'projects' && params.scope === undefined ? [{ ...S.project, paths: ['/home/me/hamster-farm'], settings: {}, conversations: {} }] : null, id, params.key)
    if (method === 'settings.watch') return watch('settings.changed', () => ({ sections: [], values: {} }), id)
    if (method === 'thread.list' || method === 'action.list') return answer([])
    return answer(null)
  })
// What the daemon says of its threads, on its way: without the one said to be elsewhere, and with the starts.
app.on('web-contents-created', (_event, contents) => {
  const send = contents.send.bind(contents)
  contents.send = (channel, message, ...rest) => {
    if (channel === 'superego:event' && message?.method === '$machines') message = { ...message, params: withMachines(message.params) }
    if (channel === 'superego:event' && message?.method === 'threads.changed' && LISTS.has(message.params?.sub)) {
      S.list = message.params.value
      message = { ...message, params: { ...message.params, value: mine(message.params.value) } }
    }
    return send(channel, message, ...rest)
  }
})

await openApp({ name: 'cloud', timeout: 460_000 }, async (t) => {
  const { run, until } = t
  await t.resize(1100, 760)
  await t.lights()
  const event = (m, method, params) => t.contents().send('superego:event', { machine: m, method, params })
  /** Tell the window all of it as it is now. */
  const tell = async () => {
    event('app', '$machines', await run(`window.superego.machines()`))
    for (const [sub, { kind, now, machine, key }] of subs) if (kind !== 'watch.ops') event(machine, kind, { sub, ...(key ? { key } : {}), value: now() })
    for (const sub of LISTS) t.contents().send('superego:event', { machine: 'local', method: 'threads.changed', params: { sub, value: S.list } })
  }
  const both = async (name) => { await t.settled(); for (const theme of ['light', 'dark']) { await t.theme(theme); await t.shot(`${name}-${theme}`) } }
  const blur = () => run(`document.activeElement?.blur(); 1`)

  const farm = process.env.SUPEREGO_SHOWCASE_PROJECT
  S.project = await t.call('action.run', { id: 'project.create', params: { path: farm, name: 'Hamster Farm', icon: '🐹' } })
  S.away = true
  S.places = [{ id: 'cloud.cubicle', label: 'New cloud VM', kind: VM }]
  S.describe = { note: 'main as it is on this computer', models: { catalog: { ...MODELS, models: group('OpenRouter') }, from: 'keys', about: { OpenRouter: 'Key from the superego environment' } } }
  await tell()

  // ── Picking it ──────────────────────────────────────────────────────────────────────────────────────────────────
  const openDraft = async () => {
    await run(`document.querySelector('.psb [data-project="${S.project.id}"]').click()`)
    await until(`Boolean(document.querySelector('.thread-draft [aria-label="Machine"]')) && document.querySelector('.thread-draft [aria-label="Model"]')?.textContent === 'Claude Opus 5.6'`, 'its draft')
    // Its folder as a user's would read, in place of the scene's temporary one.
    await run(`document.querySelector('.thread-draft__where').textContent = '~/hamster-farm'; 1`)
    await blur()
  }
  await openDraft()
  const menu = async (items) => {
    await t.mouse('.thread-draft [aria-label="Machine"]')
    await until(`document.querySelectorAll('.machine-menu .superego-menu__item').length === ${items}`, 'the machine menu')
    await run(`document.querySelectorAll('.machine-menu .superego-menu__item')[2].setAttribute('data-shot', ''); 1`)
    await t.hover('[data-shot]')
    await until(`document.querySelector('.machine-menu [data-highlighted]')?.textContent.startsWith('New cloud VM')`, 'New cloud VM lit')
  }
  const shut = async (what) => { t.key('Escape', []); await until(`!document.querySelector('${what}')`, 'shut') }
  await menu(3)
  await both('menu')
  await shut('.machine-menu')
  S.places.push({ id: 'cloud.fly', label: 'New cloud VM', kind: { ...VM, detail: 'Fly' } })
  await menu(4)
  await both('menu-two')
  await t.mouse('[data-shot]')
  await until(`document.querySelector('.thread-draft__where')?.textContent === 'main as it is on this computer'`, 'what it starts from')
  S.places.pop()
  await t.type('.thread-draft textarea', PROMPT)
  await both('picked')
  await t.mouse('.thread-draft [aria-label="Model"]')
  await until(`document.querySelector('.model-picker__popover')?.textContent.includes('Key from the superego environment')`, 'its models')
  await both('models')
  await shut('.model-picker__popover')
  await t.type('.thread-draft textarea', '')

  // ── Its thread, and the others ──────────────────────────────────────────────────────────────────────────────────
  await t.call('thread.start', { cwd: farm, title: 'Balance the shop prices', noProfile: true }).then(({ id }) => t.call('thread.seen', { thread: id }))
  const { id } = await t.call('thread.start', { cwd: farm })
  await t.call('thread.send', { thread: id, text: PROMPT })
  await until(`window.superego.call('local', 'thread.list', {}).then((l) => ['done', 'error'].includes(l.find((x) => x.id === '${id}')?.status.state))`, 'answered', 60_000)
  await t.call('thread.seen', { thread: id })
  S.real = id
  const info = await run(`window.superego.call('local', 'thread.list', {}).then((l) => l.find((x) => x.id === '${id}'))`)
  const now = Date.now()
  const thread = (threadId, title, rest = {}) => ({
    id: threadId, title, cwd: '/home/me/hamster-farm', project: { root: '/home/me/hamster-farm', name: 'Hamster Farm', id: S.project.id, icon: '🐹' },
    createdAt: now, activeAt: now, status: { state: 'idle' }, ...rest,
  })
  const me = (rest = {}) => thread('12', ME, { createdAt: now + 2, chosen: info.chosen, model: 'claude-opus-5-6', provider: 'anthropic', ...rest })
  const base = () => {
    S.machines = [vm('tidy', '1', 'connected'), vm('beta', '2', 'asleep')]
    S.threads = { tidy: [thread('1', 'Tidy the sprite sheet', { status: { state: 'working' }, createdAt: now + 1 })], beta: [thread('2', 'Import a beta save', { createdAt: now - 60_000, copy: { at: now } })], local: [] }
    S.jobs = {}
    S.held = {}
    S.archived = []
  }
  const select = (m, threadId) => event('app', 'app.select', { machine: m, thread: threadId })
  const ready = async (what, label) => { await tell(); await until(what, label); await blur() }

  // ── Starting ────────────────────────────────────────────────────────────────────────────────────────────────────
  const START = 'start.7'
  const starting = (status, job) => {
    base()
    S.threads.local = [{ ...thread(START, ME, { status, createdAt: now + 2 }), cwd: farm, project: { root: farm, name: 'Hamster Farm', id: S.project.id } }]
    S.jobs = { [at('local', START)]: { id: 'j', token: String(++count), what: 'start', kind: VM, since: Date.now() - 72_000, ...job } }
    S.held = { [at('local', START)]: [{ id: START, at: now, text: PROMPT, prompt: true }] }
  }
  const HERE = { id: 'here', label: 'Run on this computer' }
  const running = { state: 'running', title: 'Starting a cloud VM', detail: 'Running .agents/setup', log: true, choices: [HERE, { id: 'cancel', label: 'Cancel', cancel: true }] }
  starting({ state: 'working', msg: 'Starting a cloud VM' }, running)
  await tell()
  select('local', START)
  await ready(`Boolean(document.querySelector('.job-row')) && Boolean(${threadRow(ME)}?.querySelector('.own-mark'))`, 'the start')
  await both('starting')
  await t.click('.job-row__log-button', 'Show log')
  await until(`document.querySelector('.job-row__log')?.textContent.includes('pnpm build')`, 'its log')
  await both('starting-log')
  await t.click('.job-row__log-button', 'Hide log')
  starting({ state: 'error' }, { state: 'failed', title: 'Couldn’t start a cloud VM', detail: 'Cubicle has no room for this size right now.', choices: [{ id: 'again', label: 'Try again', style: 'primary' }, HERE, { id: 'cancel', label: 'Cancel', cancel: true }] })
  await ready(`Boolean(document.querySelector('.job-row--failed'))`, 'why it failed')
  await both('start-failed')
  starting({ state: 'blocked' }, { state: 'asking', title: 'Claude Opus 5.6 isn’t on this VM. Which model instead?', models: MODELS, choices: [
    { id: 'a', label: 'Claude Sonnet 5.6', detail: 'OpenRouter' }, { id: 'b', label: 'Claude Haiku 5', detail: 'OpenRouter' }, { id: 'model', label: 'Another model…', pick: 'model' }, HERE, { id: 'cancel', label: 'Cancel', cancel: true }] })
  await ready(`Boolean(document.querySelector('.job-ask'))`, 'which model')
  await both('model-missing')

  // ── New thread ──────────────────────────────────────────────────────────────────────────────────────────────────
  const on = (state, rest = {}) => { base(); S.machines.push(vm('vm', '12', state)); S.threads.vm = [me(state === 'connected' ? rest : { copy: { at: now }, ...rest })] }
  on('connected')
  await tell()
  select('vm', '12')
  await ready(`document.querySelectorAll('.transcript .msg').length >= 2`, 'the thread on its VM')
  t.key('n')
  await until(`Boolean(document.querySelector('.new-thread__machines'))`, 'New thread')
  await t.click('.new-thread__machines .superego-segmented__item:last-child')
  await until(`document.querySelector('.new-thread__path')?.textContent === 'main as it is on this computer' && document.querySelector('.new-thread .start-summary')?.textContent.includes('OpenRouter')`, 'what it starts from')
  await blur()
  await both('new-thread')
  await shut('.new-thread')

  // ── Asleep, and waking ──────────────────────────────────────────────────────────────────────────────────────────
  const end = () => run(`document.querySelectorAll('.thread__scroll').forEach((el) => { el.scrollTop = el.scrollHeight }); 1`)
  on('asleep')
  await ready(`document.querySelector('.titlebar__crumb')?.textContent.includes('Cubicle, asleep')`, 'asleep')
  await both('asleep')
  on('waking')
  S.held = { [at('vm', '12')]: [{ id: 'm1', at: now, text: 'Good. If the clock is set back, time away comes out negative. Can it refuse that instead?' }] }
  await ready(`document.querySelector('.job-row')?.textContent === 'Waking the VM'`, 'waking')
  await end()
  await both('waking')
  on('connected')
  S.held = { [at('vm', '12')]: [{ id: 'm1', at: now, text: 'Good. If the clock is set back, can it refuse that instead?', failed: 'no model is signed in there' }, { id: 'm2', at: now, text: 'And say so in the README.' }] }
  await ready(`Boolean(document.querySelector('.held-message__failed'))`, 'refused')
  await end()
  await both('held')

  // ── Nobody answered ─────────────────────────────────────────────────────────────────────────────────────────────
  on('connected')
  S.lose = true
  await ready(`!document.querySelector('.held-message')`, 'nothing held')
  for (const words of ['Can it refuse a clock set back?', 'And say so in the README.']) { await t.type('.dock .composer textarea', words, { enter: true }); await until(`[...document.querySelectorAll('.held-message')].some((m) => m.textContent.includes(${JSON.stringify(words)}))`, words) }
  await blur()
  await end()
  await both('unanswered')
  t.key('n')
  await until(`Boolean(document.querySelector('.new-thread__machines'))`, 'New thread')
  await t.type('.new-thread textarea', PROMPT)
  await run(`document.querySelector('.new-thread textarea').focus(); 1`)
  t.key('Enter', [])
  await until(`Boolean(document.querySelector('.unsent-start'))`, 'the start nobody answered for')
  await blur()
  await both('unanswered-start')
  S.lose = false
  await t.click('.unsent-start button', 'Dismiss')
  await shut('.new-thread')
  for (let i = 0; i < 2; i++) await t.click('.held-message button', 'Dismiss')

  // ── Archiving ───────────────────────────────────────────────────────────────────────────────────────────────────
  const archive = (job) => { on('connected'); S.jobs = { [at('vm', '12')]: { id: 'j', token: String(++count), what: 'archive', kind: VM, since: Date.now(), ...job } } }
  archive({ state: 'asking', dialog: true, title: 'Commit 2 files before archiving?', detail: 'Anything not committed is deleted with the VM.', items: ['src/wheel.mjs', 'test/offline.test.mjs'],
    choices: [{ id: 'cancel', label: 'Cancel', cancel: true }, { id: 'delete', label: 'Delete them', style: 'danger' }, { id: 'commit', label: 'Commit and archive', style: 'primary' }] })
  // Asked elsewhere, it's a row here; asked for in this window, over it.
  await ready(`Boolean(document.querySelector('.job-ask'))`, 'what to do with the files, in another window')
  await end()
  await both('archive-ask-row')
  await run(`document.querySelector('.thread__archive').click(); 1`)
  await until(`Boolean(document.querySelector('.job-dialog'))`, 'what to do with the files')
  await both('archive-ask')
  archive({ state: 'running', title: 'Archiving', detail: 'Bringing fix-offline-earnings to this computer' })
  await ready(`!document.querySelector('.job-dialog') && document.querySelector('.job-row')?.textContent.startsWith('Archiving')`, 'archiving')
  await end()
  await both('archiving')
  archive({ state: 'failed', title: 'Not archived: fix-offline-earnings is already a branch here, with other commits', detail: 'The VM is kept.', choices: [{ id: 'as', label: 'Bring it as fix-offline-earnings-2', style: 'primary' }, { id: 'keep', label: 'Keep working' }] })
  await ready(`Boolean(document.querySelector('.job-row--failed'))`, 'why it isn’t')
  await end()
  await both('archive-failed')
  base()
  S.archived = [{ ...me(), id: 'kept.vm-daemon.12', cwd: farm, archived: true, copy: { at: now, ended: { title: 'fix-offline-earnings is on this computer', detail: '2 commits. The VM is deleted.', next: { cwd: farm } } } }]
  await tell()
  select('local', 'kept.vm-daemon.12')
  await ready(`document.querySelector('.job-row')?.textContent.startsWith('fix-offline-earnings is on this computer')`, 'archived')
  await end()
  await both('archived')

  // ── Keeping it ──────────────────────────────────────────────────────────────────────────────────────────────────
  on('connected')
  S.machines.push(machine('kept', { label: 'hetzner', colour: 5, owner: 'cloud-machines', kind: VM, state: 'asleep', sleep: { since: now } }))
  await tell()
  select('vm', '12')
  await ready(`Boolean(${threadRow(ME)}?.classList.contains('is-selected'))`, 'the thread on its VM')
  await run(`${threadRow(ME)}.setAttribute('data-shot', '')`)
  await t.mouse('[data-shot]', { button: 'right' })
  await until(`document.querySelector('.psb-thread-menu')?.textContent.includes('Keep this VM…')`, 'its menu')
  await both('keep-menu')
  await t.click('.psb-thread-menu .superego-menu__item', 'Keep this VM…')
  await until(`Boolean(document.querySelector('.superego-prompt'))`, 'its name')
  await both('keep')
  await shut('.superego-prompt')
  // A kept one that sleeps, among the machines.
  await openDraft()
  await t.mouse('.thread-draft [aria-label="Machine"]')
  await until(`document.querySelectorAll('.machine-menu .superego-menu__item').length === 4`, 'the machines')
  await both('menu-kept')
  await shut('.machine-menu')

  // ── A phone: the window goes no narrower than 600, so it's zoomed ───────────────────────────────────────────────
  on('asleep')
  await tell()
  select('vm', '12')
  await ready(`document.querySelectorAll('.transcript .msg').length >= 2`, 'the thread')
  await run(`document.querySelector('#lights')?.remove(); 1`)
  await t.resize(600, 1100)
  await t.zoom(1.55)
  await until(`Boolean(document.querySelector('.app__mobilebar'))`, 'the phone')
  await end()
  await both('phone')
  await run(`document.querySelector('.app__mobilebar .app__mobiletitle').click(); 1`)
  await until(`Boolean(document.querySelector('.thread-sheet [data-item="archive"]'))`, 'its sheet')
  await both('phone-sheet')
  t.key('Escape', [])
  await until(`!document.querySelector('.thread-sheet')`, 'the sheet shut')
  await run(`document.querySelector('.app__mobilebar button').click(); 1`)
  await until(`Boolean(document.querySelector('.app__drawer .app__sidebar .psb-project'))`, 'the drawer')
  await both('phone-drawer')
})
