// A project's settings that extensions declared (`superego.projectSetting`, a machine's PROJECT_SETTINGS value): a
// minimal form drawn from each one's JSON schema. A switch for a boolean, a list for an enum (or `anyOf` constants, each
// shown by its `title` where it has one), a
// field for a string or a number, else its JSON as text. Each is saved on its own (`project.update`), kept in step on
// every machine that has the project; Reset unsets it, back to its project file's if it has one.
import { useState } from 'react'
import { PROJECT_SETTINGS, type Json, type MachineEntry, type Project, type ProjectSettingInfo } from '@superego/protocol'
import { Button, Dialog, Select, Switch, TextArea, TextField } from '@superego/ui'
import { useValue } from './client.ts'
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

/** One setting's row: its control, Reset while it's set, and what went wrong saving it. */
function ProjectSettingRow({ setting, value, apply }: { setting: ProjectSettingInfo; value: Json | undefined; apply(value: Json | null): Promise<unknown> }) {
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
  switch (control.kind) {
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

/** The settings extensions declared for projects on `machine`, as a form for `project` there (those each machine has its own of: that machine's). */
export function ProjectSettingsForm({ machine, project }: { machine: MachineEntry; project: Project }) {
  const declared = useValue<ProjectSettingInfo[]>(machine, PROJECT_SETTINGS)
  const dispatch = useDispatch()
  const settings = Array.isArray(declared) ? declared : []
  if (!settings.length) return <p className="settings__note">No extension on {machine.label} has settings for projects.</p>
  return (
    <div className="project-settings">
      {settings.map((setting) => {
        // One each machine has its own of: this machine's.
        const own = setting.machine ? project.machineSettings?.[machine.machine?.id ?? '']?.[setting.key] : project.settings[setting.key]
        return (
          <ProjectSettingRow key={setting.key} setting={setting} value={own}
            apply={(value) => dispatch('project.update', { id: project.id, [setting.machine ? 'here' : 'settings']: { [setting.key]: value } }, { machine: machine.id, source: 'project settings' })} />
        )
      })}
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
