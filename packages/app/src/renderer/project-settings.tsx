// A project's settings: its default profile (what its new threads start with: `profile.setDefault`), then those
// extensions declared (`superego.projectSetting`, a machine's PROJECT_SETTINGS value), a minimal form drawn from each
// one's JSON schema. A switch for a boolean, a list for an enum (or `anyOf` constants, each
// shown by its `title` where it has one), a
// field for a string or a number, else its JSON as text; a profile one, a list of the project's profiles there. Each is saved on its own (`project.update`), kept in step on
// every machine that has the project; Reset unsets it, back to its project file's if it has one. Then rows extensions draw
// themselves (the `project.settings` slot).
import { useEffect, useState } from 'react'
import { PROJECT_SETTINGS, shipsWithApp, type Json, type MachineEntry, type ProfileDefault, type ProfileInfo, type Project, type ProjectSettingInfo } from '@superegotools/protocol'
import { Button, Dialog, Select, Switch, TextArea, TextField } from '@superegotools/ui'
import { useValue } from './client.ts'
import { Slot } from './placement.tsx'
import { useApp } from './registry.tsx'
import { useDispatch } from './Shell.tsx'

type Schema = { type?: string | string[]; enum?: unknown[]; anyOf?: Schema[]; const?: unknown; title?: string }

/**
 * The control a schema gets: by its type, a list of strings for an enum (an `anyOf` constant shown by its `title`), JSON
 * text for anything else.
 */
type Control = { kind: 'boolean' } | { kind: 'string' } | { kind: 'number'; integer: boolean } | { kind: 'choice'; options: { value: string; label: string }[] } | { kind: 'json' }

export function controlOf(schema: unknown): Control {
  const s = (schema ?? {}) as Schema
  const choices = s.enum?.map((value) => ({ value, title: undefined })) ?? (s.anyOf?.every((o) => 'const' in o) ? s.anyOf.map((o) => ({ value: o.const, title: o.title })) : undefined)
  if (choices?.length && choices.every((c) => typeof c.value === 'string')) {
    return { kind: 'choice', options: choices.map((c) => ({ value: c.value as string, label: c.title ?? c.value as string })) }
  }
  switch (s.type) {
    case 'boolean': return { kind: 'boolean' }
    case 'string': return { kind: 'string' }
    case 'number': return { kind: 'number', integer: false }
    case 'integer': return { kind: 'number', integer: true }
    default: return { kind: 'json' }
  }
}

/** A profile as the project's lists offer it: its name, and whose it is where it isn't the project's. */
function profileOption(p: ProfileInfo, app: string) {
  return { value: p.name, label: `${p.name}${p.scope === 'user' ? ' (yours)' : shipsWithApp(p) ? ` (${app}'s)` : ''}` }
}

/** The profiles there are for `project`'s folder on `machine`, asked as it's drawn (and again by `ask`). */
function useProjectProfiles(machine: MachineEntry, project: Project, onError: (e: Error) => void) {
  const dispatch = useDispatch()
  const [profiles, setProfiles] = useState<ProfileInfo[]>()
  const cwd = project.paths[0]
  useEffect(() => {
    if (!cwd) return
    dispatch('profile.list', { cwd }, { machine: machine.id, source: 'project settings' }).then((listed) => setProfiles(listed as ProfileInfo[])).catch((e: Error) => {
      console.error(`Asking ${machine.label} for ${project.name}'s profiles`, e)
      onError(e)
    })
  }, [machine.id, project.id, cwd])
  return profiles
}

/** A profile setting's list: the project's profiles there, and the one it names if that isn't among them. */
function ProfileSettingSelect({ machine, project, setting, value, set, onError }: {
  machine: MachineEntry; project: Project; setting: ProjectSettingInfo; value: Json | undefined; set(value: string | null): void; onError(e: Error): void
}) {
  const app = useApp().name
  const profiles = useProjectProfiles(machine, project, onError)
  if (!profiles) return <span className="settings__note">Loading…</span>
  const named = typeof value === 'string' ? value : null
  const options = profiles.map((p) => profileOption(p, app))
  if (named && !options.some((o) => o.value === named)) options.push({ value: named, label: `${named} (not on ${machine.label})` })
  return <Select aria-label={setting.title} options={options} value={named} nullLabel={setting.profile?.nullLabel ?? 'Not set'} onChange={set} />
}

/** One setting's row: its control, Reset while it's set, and what went wrong saving it. */
function ProjectSettingRow({ machine, project, setting, value, apply }: {
  machine: MachineEntry; project: Project; setting: ProjectSettingInfo; value: Json | undefined; apply(value: Json | null): Promise<unknown>
}) {
  const [error, setError] = useState<string>()
  const set = (next: Json | null) => {
    setError(undefined)
    apply(next).catch((e: Error) => {
      console.error(`Setting the project's ${setting.key}`, e)
      setError(e.message)
    })
  }
  const control = controlOf(setting.schema)
  // Fields are keyed by the value they show, so a change from elsewhere (another machine) shows in them.
  const shown = JSON.stringify(value ?? null)
  let field
  if (setting.profile) field = <ProfileSettingSelect machine={machine} project={project} setting={setting} value={value} set={set} onError={(e) => setError(e.message)} />
  else switch (control.kind) {
    case 'boolean': field = <Switch label={setting.title} checked={value === true} onChange={set} />; break
    case 'choice': field = <Select aria-label={setting.title} options={control.options} value={typeof value === 'string' ? value : null}
      nullLabel="Not set" onChange={set} />; break
    case 'string': field = <TextField key={shown} type="text" aria-label={setting.title} defaultValue={typeof value === 'string' ? value : ''}
      onBlur={(e) => { if (e.target.value !== (value ?? '')) set(e.target.value || null) }} />; break
    case 'number': field = <TextField key={shown} type="number" aria-label={setting.title} step={control.integer ? 1 : 'any'} defaultValue={typeof value === 'number' ? String(value) : ''}
      onBlur={(e) => { const next = e.target.value.trim(); if (next !== (typeof value === 'number' ? String(value) : '')) set(next ? Number(next) : null) }} />; break
    case 'json': field = <TextArea key={shown} className="superego-selectable" aria-label={setting.title} maxRows={8} defaultValue={value === undefined ? '' : JSON.stringify(value, null, 2)}
      onBlur={(e) => {
        const text = e.target.value.trim()
        if (!text) { if (value !== undefined) set(null); return }
        let next: Json
        try { next = JSON.parse(text) as Json } catch (parse) { setError(`Not JSON: ${(parse as Error).message}`); return }
        if (JSON.stringify(next) !== shown) set(next)
      }} />; break
  }
  return (
    <div className="setting project-setting" data-key={setting.key}>
      <div className="setting__label">
        <div>{setting.title}</div>
        {setting.description && <div className="settings__note superego-selectable">{setting.description}</div>}
        {error && <div className="setting__error superego-selectable">{error}</div>}
      </div>
      <div className="setting__control">
        {field}
        {value !== undefined && <Button onClick={() => set(null)}>Reset</Button>}
      </div>
    </div>
  )
}

/** The default profile's pick of none (no profile's name has a slash). */
const NO_PROFILE = '/none'

/**
 * The profile a project's new threads start with: its own pick (kept in step on every machine that has the project),
 * else what it'd be unpicked (the repository's own named default, else yours), or none, or any profile there. Its
 * profiles asked of `machine` as it's drawn.
 */
function DefaultProfileRow({ machine, project }: { machine: MachineEntry; project: Project }) {
  const dispatch = useDispatch()
  const app = useApp().name
  const [said, setSaid] = useState<{ profiles: ProfileInfo[]; now: ProfileDefault }>()
  const [error, setError] = useState<string>()
  const cwd = project.paths[0]
  const ask = (source = 'project settings') => Promise.all([
    dispatch('profile.list', { cwd }, { machine: machine.id, source }),
    dispatch('profile.default', { cwd }, { machine: machine.id, source }),
  ]).then(([profiles, now]) => setSaid({ profiles: profiles as ProfileInfo[], now: now as ProfileDefault }))
  useEffect(() => {
    if (!cwd) return
    ask().catch((e: Error) => {
      console.error(`Asking ${machine.label} for ${project.name}'s profiles`, e)
      setError(e.message)
    })
  }, [machine.id, project.id, cwd])
  const pick = (value: string | null) => {
    setError(undefined)
    const params = value === NO_PROFILE ? { noProfile: true } : value === null ? {} : { profile: value }
    dispatch('profile.setDefault', { id: project.id, ...params }, { machine: machine.id, source: 'project settings' }).then(() => ask()).catch((e: Error) => {
      console.error(`Picking ${project.name}'s default profile`, e)
      setError(e.message)
    })
  }
  const fallback = said?.now.fallback
  const unpicked = !fallback || fallback.from === 'none' || !fallback.profile ? 'No default' : `${fallback.from === 'project' ? "The repository's" : 'Your default'} (${fallback.profile})`
  return (
    <div className="setting project-setting" data-key="profile">
      <div className="setting__label">
        <div>Default profile</div>
        <div className="settings__note">What its new threads start with.</div>
        {error && <div className="setting__error superego-selectable">{error}</div>}
      </div>
      <div className="setting__control">
        {said
          ? <Select aria-label="Default profile" nullLabel={unpicked} value={said.now.picked === undefined ? null : said.now.picked ?? NO_PROFILE} onChange={pick}
            options={[
              ...said.profiles.map((p) => profileOption(p, app)),
              { value: NO_PROFILE, label: 'None' },
            ]} />
          : !error && <span className="settings__note">Loading…</span>}
      </div>
    </div>
  )
}

/**
 * A project's settings on `machine`, as a form for `project` there: its default profile, then those extensions declared
 * (those each machine has its own of: that machine's).
 */
export function ProjectSettingsForm({ machine, project }: { machine: MachineEntry; project: Project }) {
  const declared = useValue<ProjectSettingInfo[]>(machine, PROJECT_SETTINGS)
  const dispatch = useDispatch()
  const settings = Array.isArray(declared) ? declared : []
  return (
    <div className="project-settings">
      <DefaultProfileRow machine={machine} project={project} />
      {settings.map((setting) => {
        // One each machine has its own of: this machine's.
        const own = setting.machine ? project.machineSettings?.[machine.machine?.id ?? '']?.[setting.key] : project.settings[setting.key]
        return (
          <ProjectSettingRow key={setting.key} machine={machine} project={project} setting={setting} value={own}
            apply={(value) => dispatch('project.update', { id: project.id, [setting.machine ? 'here' : 'settings']: { [setting.key]: value } }, { machine: machine.id, source: 'project settings' })} />
        )
      })}
      <Slot name="project.settings" props={{ machine, project }} />
    </div>
  )
}

/** The form in a dialog, titled for the project. */
export function ProjectSettingsDialog({ machine, project, onClose }: { machine: MachineEntry; project: Project; onClose(): void }) {
  return (
    <Dialog title={`${project.name} settings`} onClose={onClose} size="medium">
      <ProjectSettingsForm machine={machine} project={project} />
    </Dialog>
  )
}
