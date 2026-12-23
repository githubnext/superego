// Settings → Manage machines… (the machines this app connects to: this computer, and any reached over ssh) and All machines'
// pages (every connected machine's settings at once).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { remoteCommand, type Json, type ProfileRef, type SettingsSnapshot } from '@superegotools/protocol'
import { Button, CaretRightIcon, ColourSwatches, ConfirmDialog, DotsThreeIcon, Glyph, IconButton, machineStyle, Menu, MoonIcon, Popover, Select, TextField, Tooltip, type GlyphShape } from '@superegotools/ui'
import type { AllowedUi } from '@superegotools/client'
import type { MachineEntry } from '../../shared/bridge.ts'
import { useMachineJob } from '../away.tsx'
import { MachineJob } from '../job-row.tsx'
import { isLive } from '../machine-state.ts'
import { sayFailure } from '../sidebar/state.ts'
import { useSettings } from '../client.ts'
import { useApp, useRegistry } from '../registry.tsx'
import { driftNote, MachineDrift } from '../machine-drift.tsx'
import { machineAuthUrl, openAuthUrl } from '../MachineAuthNotice.tsx'
import { useMachineProblems } from '../machine-problems.ts'
import { mergeSettings, type MergedSetting } from '../merge-settings.ts'
import { useAllowedUi, useDeclinedUi, usePendingUis, type PendingUi } from '../profile-ui.ts'
import { RevokedUiNotice, sizeOf } from '../profile-ui-notice.tsx'
import { Setting } from './controls.tsx'
import { APP } from '../../shared/app-settings.ts'
import { sectionPage, type MachinePage } from './tabs.ts'

/** A machine's connection, as a status glyph. */
export const machineGlyph = (state: MachineEntry['state']): GlyphShape =>
  state === 'connected' || state === 'disabled' || state === 'asleep' ? 'idle' : state === 'connecting' || state === 'waking' ? 'connecting' : 'offline'

/** What failed between this window and a connected machine (see machine-problems.ts), on its row. */
function MachineProblems({ machine }: { machine: string }) {
  return useMachineProblems(machine).map((p) => <div key={p.what} className="settings__note machine-row__warning">{p.what} failed: {p.message}</div>)
}

/** A span of time, as the Update button says it: "5m", "14h", "3d". */
const shortly = (ms: number) => {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  return minutes < 60 ? `${minutes}m` : minutes < 48 * 60 ? `${Math.round(minutes / 60)}h` : `${Math.round(minutes / 1440)}d`
}

/** A machine's state, as a word: none when it's connected, as it should be. */
const stateWord = (m: MachineEntry) =>
  m.state === 'connected' ? undefined : m.state === 'needs-login' ? 'needs login' : m.state === 'host-key' ? 'host key changed' : m.state

const filesOf = (ui: Pick<AllowedUi, 'files'>) => `${ui.files.length === 1 ? '1 file' : `${ui.files.length} files`}, ${sizeOf(ui.files.reduce((sum, f) => sum + f.size, 0))}`
/** How many, and of what: "1 profile", "2 extensions", "3 profiles and extensions". */
const uis = (list: { profile: ProfileRef }[]) => {
  const n = list.length
  const kinds = new Set(list.map((u) => Boolean(u.profile.extension)))
  const what = kinds.size > 1 ? 'profiles and extensions' : kinds.has(true) ? (n === 1 ? 'extension' : 'extensions') : (n === 1 ? 'profile' : 'profiles')
  return `${n} ${what}`
}
/** A UI's name on its row: an installed extension's says so. */
const name = (ui: { profile: ProfileRef }) => <><b>{ui.profile.name}</b>{ui.profile.extension ? ' extension' : ''}</>

/**
 * Its profiles' and installed extensions' UI this computer lets run in its window (see profile-ui.ts), the ones waiting
 * to be allowed, and the ones put off ("Not now"): one line, opening to each, to revoke or allow.
 */
function ProfileUis({ allowed, waiting, declined, act }: { allowed: AllowedUi[]; waiting: PendingUi[]; declined: AllowedUi[]; act: Act }) {
  const [open, setOpen] = useState(false)
  if (!allowed.length && !waiting.length && !declined.length) return null
  // "UI from 2 profiles runs here · 1 waiting · 1 not allowed": the first in full, the rest by how many.
  const groups = ([[allowed, 'runs here'], [waiting, 'waiting'], [declined, 'not allowed']] as const).filter(([list]) => list.length)
  const summary = groups.map(([list, word], i) => i ? `${list.length} ${word}` : `UI from ${uis(list)} ${word}`).join(' · ')
  const allow = (ui: AllowedUi | PendingUi) => void act('profile.allowUi', { machine: ui.machine, profile: ui.profile, hash: ui.hash, files: ui.files }).catch(() => {})
  return (
    <div className="machine-row__uis">
      <button type="button" className="machine-row__ui-summary" aria-expanded={open} onClick={() => setOpen(!open)}
        title={allowed.length ? 'It runs with this window’s full access' : undefined}>
        <CaretRightIcon className="machine-row__caret" size={10} weight="bold" aria-hidden />{summary}
      </button>
      {open && <>
        {(allowed.length > 0 || waiting.length > 0) && <div className="settings__note">{allowed.length ? 'It runs' : 'Allowed, it runs'} with this window’s full access, to every machine.</div>}
        {allowed.map((a) => (
          <div key={a.profile.dir} className="machine-row__ui" title={a.profile.dir}>
            <span>{name(a)} · {filesOf(a)}</span>
            <Button title="Takes out its views and actions. Reload the window after, to stop anything its code left running"
              onClick={() => void act('profile.revokeUi', { machine: a.machine, dir: a.profile.dir }).catch(() => {})}>Revoke</Button>
          </div>
        ))}
        {/* Fetched by this window, not allowed for what they are now. */}
        {waiting.map((w) => (
          <div key={w.profile.dir} className="machine-row__ui" title={w.profile.dir}>
            <span>{name(w)} · waiting · {filesOf(w)}</span>
            <Button variant="primary" onClick={() => allow(w)}>Allow</Button>
          </div>
        ))}
        {/* Put off for the sources they were then: to allow from here too. */}
        {declined.map((d) => (
          <div key={d.profile.dir} className="machine-row__ui" title={d.profile.dir}>
            <span>{name(d)} · not allowed · {filesOf(d)}</span>
            <Button onClick={() => allow(d)}>Allow</Button>
          </div>
        ))}
      </>}
    </div>
  )
}

type Act = (id: string, params: Record<string, unknown>) => Promise<unknown>

/**
 * A machine's state as its glyph, in its colour: pressed, the palette's swatches to pick another. In a browser, only the
 * glyph: the list is kept on the serving computer.
 */
function MachineColour({ m, web, act }: { m: MachineEntry; web: boolean; act: Act }) {
  const [open, setOpen] = useState(false)
  const shape = machineGlyph(m.state)
  const label = stateWord(m) ?? 'connected'
  // At rest (connected, or switched off), a dot of its colour big enough to see it by; else its state's ring or spinner.
  const glyph = m.state === 'asleep' ? <MoonIcon size={13} role="img" aria-label={label} />
    : shape === 'idle' && m.colour
    ? <span className={`machine-row__dot ${m.state === 'disabled' ? 'is-off' : ''}`} role="img" aria-label={label} title={label} />
    : <Glyph shape={shape} label={label} />
  if (web || m.owner) return <span className="machine-row__colour" style={machineStyle(m.colour)}>{glyph}</span>
  return (
    <Popover open={open} onOpenChange={setOpen} side="bottom" align="start" className="machine-row__swatches"
      trigger={<button type="button" className="machine-row__colour" style={machineStyle(m.colour)} aria-label={`${m.label}: colour`} title="Colour">{glyph}</button>}>
      <ColourSwatches value={m.colour} label={`${m.label}’s colour`} onPick={(colour) => {
        setOpen(false)
        if (colour !== m.colour) void act('machine.edit', { id: m.id, colour }).catch(() => {})
      }} />
    </Popover>
  )
}

/** One machine: its state, name and host on a line, the one thing it needs done beside them, the rest in its ··· menu. */
function MachineRow({ m, web, onOpen }: { m: MachineEntry; web: boolean; onOpen(id: string): void }) {
  const appConfig = useApp()
  const dispatch = useRegistry().router.dispatch
  const [error, setError] = useState<string>()
  const [installing, setInstalling] = useState(false)
  const [said, setSaid] = useState<string>()
  // Asked about: whose it was as the question was put, which is what's agreed to.
  const [deleting, setDeleting] = useState<{ thread: string | null }>()
  const mine = useMachineJob(m.id)
  const job = m.owner ? mine : undefined
  // Its own failures, on its row.
  const act: Act = (id, params) => {
    setError(undefined)
    return dispatch(id, params, { machine: APP, source: 'settings' }).catch((e: Error) => { setError(e.message); throw e })
  }
  const allowed = useAllowedUi().filter((a) => a.machine === m.id)
  // Asked about again (or not put off at all): its row says it waits, not that it was put off.
  const waiting = usePendingUis(m.id).filter((p) => !p.declined)
  const declined = useDeclinedUi().filter((d) => d.machine === m.id && !waiting.some((w) => w.profile.dir === d.profile.dir))
  const drift = driftNote(m, appConfig.name)
  const word = stateWord(m)
  const facts = [m.machine && m.machine.hostname !== m.label ? m.machine.hostname : undefined, word].filter(Boolean).join(' · ')
  const updating = m.update?.state === 'running'
  // An extension's to look after (its page updates it): woken and deleted here, by this computer's daemon, a browser's window too.
  const updatable = Boolean(m.remote && m.state !== 'disabled' && !web && !m.owner)
  const update = () => void act('machine.update', { machine: m.id }).catch(() => {})
  // Running another Superego than this computer's, older or not known: Update is what it needs.
  const stale = updatable && m.drift && (m.drift.state === 'behind' || m.drift.state === 'differs' || m.drift.state === 'unknown')
  const stopsEarly = m.remote && !m.owner && isLive(m) && m.keepsRunning && (m.keepsRunning.service === null || m.keepsRunning.afterLogout === false)
  const install = () => {
    setInstalling(true)
    setSaid(undefined)
    void act('machine.installService', { id: m.id }).then((answer) => setSaid((answer as { said?: string } | null)?.said), () => {}).finally(() => setInstalling(false))
  }

  // The one thing it needs, if anything: to sign in (in a browser for Tailscale check mode, even on web, or in a
  // terminal on desktop), be tried again or trusted, or updated.
  const authUrl = machineAuthUrl(m)
  const needed = authUrl ? <Button variant="primary" className="machine-row__action" onClick={() => openAuthUrl(authUrl)} title="Opens the Tailscale sign-in page in your browser">Authenticate</Button>
    : web ? null
    : m.state === 'needs-login' ? <Button variant="primary" className="machine-row__action" onClick={() => void act('machine.login', { id: m.id }).catch(() => {})} title="Opens a terminal where ssh can ask for your password or code">Log in</Button>
    : m.state === 'host-key' ? <Button variant="primary" className="machine-row__action" onClick={() => void act('machine.reconnect', { id: m.id }).catch(() => {})}>Retry</Button>
    : m.errorKind === 'wrong_machine' ? <Button variant="primary" className="machine-row__action" onClick={() => void act('machine.trust', { id: m.id }).catch(() => {})} title="Use whichever machine answers there now, e.g. after a reinstall">Trust this machine</Button>
    : m.errorKind === 'version_mismatch' || m.errorKind === 'duplicate_machine' ? <Button variant="primary" className="machine-row__action" onClick={() => void act('machine.reconnect', { id: m.id }).catch(() => {})}>Retry</Button>
    : updating ? <Button className="machine-row__action" disabled>Updating…</Button>
    : stale && drift ? (
      <Tooltip content={drift.text} side="top">
        <Button variant="primary" className="machine-row__action" onClick={update}>
          {m.drift?.state === 'behind' ? `Update · ${shortly(m.drift.by)} behind` : 'Update'}
        </Button>
      </Tooltip>
    ) : null

  return (
    <div className="machine-row" data-machine={m.id} data-state={m.state}>
      <div className="machine-row__head">
        <MachineColour m={m} web={web} act={act} />
        <div className="machine-row__title">
          {m.remote && !web && !m.owner ? <input className="machine-row__label" defaultValue={m.label} aria-label="Name"
            onBlur={(e) => { if (e.target.value.trim() && e.target.value !== m.label) void act('machine.edit', { id: m.id, label: e.target.value.trim() }).catch(() => {}) }} />
            : <span className="machine-row__name">{m.label}</span>}
          {facts && <span className="machine-row__facts" title={m.remote?.route}>{facts}</span>}
          {/* Another Superego, not one to update to (a newer one), or updating: said by a dot. */}
          {drift && !stale && !updating && <MachineDrift machine={m} side="top" />}
          {needed}
        </div>
        <MachineMenu m={m} web={web} offerUpdate={updatable && !stale && !updating} update={update} act={act} onOpen={onOpen} onDelete={() => setDeleting({ thread: m.thread ?? null })} busy={Boolean(job)} />
      </div>
      <div className="machine-row__notes">
        {m.sleep?.problem && <div className="settings__note machine-row__warning superego-selectable">{m.sleep.problem}</div>}
        {m.error && !isLive(m) && <div className="settings__note machine-row__warning">{m.error}</div>}
        {isLive(m) && <MachineProblems machine={m.id} />}
        {isLive(m) && m.problems?.map((problem) => <div key={problem} className="settings__note machine-row__warning">{problem}</div>)}
        {m.update?.state === 'failed' && <div className="settings__note machine-row__warning">{drift?.text}</div>}
        {m.update && m.update.state !== 'done' && m.update.log && <pre className="machine-row__log">{m.update.log.trimEnd().split('\n').slice(-12).join('\n')}</pre>}
        {stopsEarly && (
          <div className="settings__note machine-row__line">
            <span className="machine-row__warning" title="The daemon there stops at logout or reboot, and so does the work in it">Stops at logout and reboot</span>
            {web ? <span>· run <code>{appConfig.id} daemon install</code> there</span>
              : <Button className="machine-row__small" disabled={installing} title={`Runs ${appConfig.id} daemon install on ${m.label}`} onClick={install}>{installing ? 'Installing…' : 'Install service'}</Button>}
          </div>
        )}
        {stopsEarly && said && <div className="settings__note">{said}</div>}
        <ProfileUis allowed={allowed} waiting={waiting} declined={declined} act={act} />
        {/* Revoked after it ran here: a reload clears what its code may have left going. */}
        <RevokedUiNotice machine={m.id} />
        {error && <div className="setting__error">{error}</div>}
        {m.owner && <MachineJob machine={m} />}
        {deleting && (
          <ConfirmDialog title={`Delete ${m.label}?`} description="Its branches are brought here and its conversations kept." confirmLabel="Delete" tone="danger"
            onConfirm={async () => {
              try { await dispatch('machine.delete', { id: m.id, ...deleting }, { machine: 'local', source: 'settings' }) } catch (error) {
                // Another's by now: said, and asked again for what it is.
                if ((error as { kind?: string }).kind === 'stale') setDeleting({ thread: m.thread ?? null })
                throw error
              }
            }} onClose={() => setDeleting(undefined)} />
        )}
      </div>
    </div>
  )
}

/** A machine's ··· menu: its route, its settings, and what's done to it now and then. */
function MachineMenu({ m, web, offerUpdate, update, act, onOpen, onDelete, busy }: {
  m: MachineEntry; web: boolean; offerUpdate: boolean; update(): void; act: Act; onOpen(id: string): void; onDelete(): void; busy: boolean
}) {
  const appConfig = useApp()
  const dispatch = useRegistry().router.dispatch
  const wake = () => void dispatch('machine.wake', { id: m.id }, { machine: 'local', source: 'settings' }).catch((error: unknown) => sayFailure('Machines', `Couldn’t wake ${m.label}`, error))
  return (
    <Menu.Root>
      <Menu.Trigger render={<IconButton label={`${m.label}: more`} className="view-menu__button machine-row__menu" />}>
        <DotsThreeIcon size={16} weight="bold" aria-hidden />
      </Menu.Trigger>
      <Menu.Popup align="end">
        {m.remote && <Menu.Group><Menu.GroupLabel className="superego-menu__label machine-row__route">{m.remote.route}</Menu.GroupLabel></Menu.Group>}
        <Menu.Item disabled={!isLive(m)} onClick={() => onOpen(m.id)}>Settings</Menu.Item>
        {offerUpdate && <Menu.Item onClick={update}>Update {appConfig.name}</Menu.Item>}
        {m.owner && <>
          {m.state === 'asleep' && <Menu.Item onClick={wake}>Wake</Menu.Item>}
          <Menu.Separator />
          <Menu.Item disabled={busy} onClick={onDelete}>Delete…</Menu.Item>
        </>}
        {web && m.remote && !m.owner && m.state !== 'disabled' && <Menu.Item onClick={() => void act('machine.reconnect', { id: m.id }).catch(() => {})}>Reconnect</Menu.Item>}
        {m.remote && !web && !m.owner && <>
          <Menu.CheckboxItem checked={m.remote.enabled} onCheckedChange={(enabled) => void act('machine.edit', { id: m.id, enabled }).catch(() => {})}>Connect</Menu.CheckboxItem>
          <Menu.Separator />
          <Menu.Item onClick={() => void act('machine.remove', { id: m.id }).catch(() => {})}>Remove</Menu.Item>
        </>}
      </Menu.Popup>
    </Menu.Root>
  )
}

/** Settings → Manage machines…: this computer, and any reached over ssh. */
export function Machines({ machines, onOpen }: { machines: MachineEntry[]; onOpen(id: string): void }) {
  const appConfig = useApp()
  const DEFAULT_REMOTE_COMMAND = remoteCommand(appConfig)
  const [adding, setAdding] = useState(false)
  const [via, setVia] = useState(false)
  const [error, setError] = useState<string>()
  const dispatch = useRegistry().router.dispatch
  // In a browser, the machines are those the daemon serving the page reaches: they are managed on its computer.
  const web = Boolean(window.superego.web)
  const serving = machines.find((m) => m.id === 'local')?.label ?? 'this machine'

  return (
    <section className="settings-section">
      <p className="settings__note">
        {web ? <>The machines {serving} reaches. Add, remove and update them in the desktop app there, or with <code>{appConfig.id} machines</code>.</>
          : <>Each machine runs its own {appConfig.name}, with its own threads, models and credentials.</>}
      </p>
      {machines.length > 0 && <div className="settings-card">{machines.map((m) => <MachineRow key={m.id} m={m} web={web} onOpen={onOpen} />)}</div>}
      {web ? null : adding ? (
        <form className="machine-add" onSubmit={(e) => {
          e.preventDefault()
          const form = new FormData(e.currentTarget)
          const fields = via ? { label: form.get('label'), via: form.get('via') } : { label: form.get('label'), target: form.get('target'), command: form.get('command') }
          setError(undefined)
          void dispatch('machine.add', fields, { machine: APP, source: 'settings' }).then(() => setAdding(false), (e: Error) => setError(e.message))
        }}>
          <Select aria-label="Connect with" value={via ? 'via' : 'ssh'} onChange={(value) => setVia(value === 'via')}
            options={[{ value: 'ssh', label: 'Connect with ssh' }, { value: 'via', label: 'Connect with a command (docker exec, fly ssh, …)' }]} />
          {via ? <>
            <TextField name="via" autoFocus required placeholder={`A command piping stdio to ${appConfig.name}, e.g. docker exec -i box ${DEFAULT_REMOTE_COMMAND}`} />
          </> : <>
            <TextField name="target" autoFocus required placeholder="ssh target: user@host, or a Host from ~/.ssh/config" />
            <TextField name="command" placeholder={`Remote command (default: ${DEFAULT_REMOTE_COMMAND})`} />
            <div className="settings__note">It needs ssh access (keys, or Log in for a password or code) and {appConfig.name} there: on a Mac, the app with its command line (Settings → App & CLI → Command line); on Linux, from a checkout of {appConfig.name} here, <code>ssh &lt;host&gt; 'bash -s -- --release' &lt; scripts/install-machine.sh</code>.</div>
          </>}
          <TextField name="label" placeholder="Name (optional)" />
          <div className="provider__actions">
            <Button type="submit" variant="primary">Add machine</Button>
            <Button onClick={() => setAdding(false)}>Cancel</Button>
          </div>
          {error && <p className="setting__error">{error}</p>}
        </form>
      ) : <div className="machine-add__open"><Button onClick={() => setAdding(true)}>Add machine…</Button></div>}
    </section>
  )
}

/** Report a machine's settings snapshot up, so the parent can merge them; hooks can't run in a loop. */
function MachineSnapshot({ machine, onSnapshot }: { machine: MachineEntry; onSnapshot(id: string, snapshot: SettingsSnapshot | undefined): void }) {
  const snapshot = useSettings(machine.id, isLive(machine))
  useEffect(() => { onSnapshot(machine.id, snapshot) }, [snapshot])
  useEffect(() => () => onSnapshot(machine.id, undefined), [])
  return null
}

/**
 * Edit every connected machine's settings at once, those on a machine's `page`. A bulk edit, not a stored default: it
 * changes the machines connected now; machines that are offline or added later keep their own values.
 */
export function AllMachines({ machines, page }: { machines: MachineEntry[]; page: MachinePage }) {
  const [snapshots, setSnapshots] = useState<Record<string, SettingsSnapshot>>({})
  const onSnapshot = useCallback((id: string, snapshot: SettingsSnapshot | undefined) => setSnapshots((all) => {
    if (all[id] === snapshot) return all
    const { [id]: _, ...rest } = all
    return snapshot ? { ...rest, [id]: snapshot } : rest
  }), [])
  const sections = useMemo(() => mergeSettings(snapshots).filter((s) => sectionPage(s) === page), [snapshots, page])
  const labels = machines.map((m) => m.label)
  return (
    <>
      {machines.map((m) => <MachineSnapshot key={m.id} machine={m} onSnapshot={onSnapshot} />)}
      <p className="settings__note">
        Changes go to {machines.length === 1 ? '1 machine' : `the ${machines.length} machines`} connected now: {labels.join(', ')}.
        Machines that are offline or added later keep their own settings. Model lists show only what every machine offers.
      </p>
      {Object.keys(snapshots).length > 0 && sections.length === 0 && <p className="settings__note">Nothing on this page can be changed on every machine at once.</p>}
      {sections.map((section) => (
        <section key={section.id} className="settings-section" data-section={section.id}>
          <h2>{section.title}</h2>
          <div className="settings-card">
            {section.settings.map((setting) => <MergedRow key={setting.key} setting={setting} machines={machines} />)}
          </div>
        </section>
      ))}
    </>
  )
}

/** One setting of every machine's: changed on each that has it, its `apply` the same while the setting is. */
function MergedRow({ setting, machines }: { setting: MergedSetting; machines: MachineEntry[] }) {
  const dispatch = useRegistry().router.dispatch
  const known = useRef(machines)
  known.current = machines
  const label = (id: string) => known.current.find((m) => m.id === id)?.label ?? id
  const apply = useCallback(async (value: Json) => {
    const results = await Promise.allSettled(setting.machines.map((id) => dispatch('settings.set', { key: setting.key, value }, { machine: id, source: 'all machines' })))
    const failed = results.flatMap((result, index) => result.status === 'rejected' ? [`${label(setting.machines[index]!)}: ${(result.reason as Error).message}`] : [])
    if (failed.length) throw new Error(failed.join('; '))
  }, [dispatch, setting])
  return (
    <Setting setting={setting} value={setting.value} mixed={setting.mixed} apply={apply}
      note={setting.machines.length < machines.length ? `Only on ${setting.machines.map(label).join(', ')}.` : undefined} />
  )
}
