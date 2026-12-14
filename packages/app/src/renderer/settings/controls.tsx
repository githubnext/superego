// Settings' controls: one setting's row, drawn by its type, and the controls only Settings uses (a stepped slider, a
// colour field, the layout's buttons).
import { memo, useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react'
import type { Json, SettingInfo, SettingOption } from '@superegotools/protocol'
import { Button, FontPicker, Select, Slider, Switch, TextField } from '@superegotools/ui'
import { fonts } from '../fonts.ts'
import { Keymap } from '../Keymap.tsx'
import { useRegistry } from '../registry.tsx'
import { useSettingsDialog } from '../state.tsx'
import { ThemePicker } from '../themes.tsx'
import { CHOICE_PREVIEWS } from './choice-previews.tsx'

/** The layout's row: to its text, and back to the defaults. Always here, whatever the layout hides. */
function LayoutControl() {
  const dispatch = useRegistry().router.dispatch
  const { close } = useSettingsDialog()
  const run = (id: string) => void dispatch(id, {}, { source: 'settings' }).catch((error) => console.error(error))
  return (
    <span className="setting__buttons">
      <Button onClick={() => { close(); run('layout.edit') }}>Edit layout…</Button>
      <Button onClick={() => run('layout.reset')}>Reset</Button>
    </span>
  )
}

/**
 * A value changed optimistically: `change` shows the new one at once and applies it; it shows until `value` comes back
 * as it (or, once applied, as anything: changed since, elsewhere), and goes back to `value` if applying fails, with
 * `fail` told why. A later change takes over from one still under way.
 */
function usePending<T extends Json>(value: T, apply: (value: T) => Promise<unknown>, fail: (error: Error) => void) {
  const [pending, setPending] = useState<{ value: T; given: T; applied: boolean; n: number }>()
  const count = useRef(0)
  const given = useRef(value)
  given.current = value
  // The change come back, or (applied) another since: what's given shows again.
  if (pending && (Object.is(pending.value, value) || (pending.applied && !Object.is(pending.given, value)))) setPending(undefined)
  const change = (next: T) => {
    const n = ++count.current
    setPending({ value: next, applied: false, n, given: value })
    apply(next).then(
      () => setPending((p) => p?.n !== n ? p : Object.is(given.current, next) ? undefined : { ...p, applied: true }),
      (error: Error) => {
        setPending((p) => p?.n === n ? undefined : p)
        fail(error)
      },
    )
  }
  return { shown: pending ? pending.value : value, pending: Boolean(pending), change }
}

/**
 * One setting's row. `apply` changes it wherever it lives; `mixed` shows that the machines it spans disagree; `note`,
 * a word on it under its description. A switch, a choice or a slider shows its new value as it's changed, before it's
 * applied (back as it was, with why, if that fails). Drawn again only as what it's given changes.
 */
export const Setting = memo(function Setting({ setting, value, apply, mixed, note }: {
  setting: SettingInfo; value: Json; apply(value: Json): Promise<unknown>; mixed?: boolean; note?: string | undefined
}) {
  const [error, setError] = useState<string>()
  const knownFonts = useSyncExternalStore(fonts.subscribe, fonts.get)
  const set = (next: Json) => {
    setError(undefined)
    apply(next).catch((e: Error) => setError(e.message))
  }
  if (mixed) value = null
  const optimistic = usePending(value, apply, (e) => { console.error(`Changing ${setting.key} failed`, e); setError(e.message) })
  const change = (next: Json) => { setError(undefined); optimistic.change(next) }
  const shown = optimistic.shown
  if (optimistic.pending) mixed = false
  const disabled = Boolean(setting.disabled)
  const previews = CHOICE_PREVIEWS[setting.key]
  const options = setting.type === 'choice' && !setting.slider && !setting.nullable && setting.options.length <= MAX_SPELLED_OUT
    && (previews || setting.options.some((o) => o.description)) ? setting.options : undefined
  let control
  switch (setting.type) {
    case 'boolean': control = <Switch label={setting.title} checked={!mixed && shown === true} disabled={disabled} onChange={change} />; break
    case 'choice': control = options
      ? <Choices label={setting.title} options={options} previews={previews} value={typeof shown === 'string' ? shown : null} disabled={disabled} onChange={change} />
      : setting.slider
      ? <StepSlider label={setting.title} options={setting.options} value={typeof shown === 'string' ? shown : null} disabled={disabled} onChange={change} />
      : <Select aria-label={setting.title} options={setting.options} value={typeof shown === 'string' ? shown : null} disabled={disabled}
      placeholder={mixed ? 'Mixed' : undefined} nullLabel={setting.nullable ? setting.nullLabel ?? 'Default' : undefined} onChange={change} />; break
    case 'number': control = <TextField type="number" aria-label={setting.title} defaultValue={String(value ?? '')} min={setting.min} max={setting.max} step={setting.step}
      disabled={disabled} onBlur={(e) => set(Number(e.target.value))} />; break
    case 'font': control = <FontPicker label={setting.title} value={typeof value === 'string' ? value : null} monospace={setting.monospace}
      nullLabel={setting.nullLabel} fonts={knownFonts} loadFonts={fonts.load} onChange={set} />; break
    case 'color': control = <ColorField label={setting.title} value={typeof value === 'string' ? value : String(setting.default ?? '')} fallback={String(setting.default ?? '')} disabled={disabled} onChange={set} onInvalid={setError} />; break
    case 'theme': control = <ThemePicker label={setting.title} value={value} disabled={disabled} onChange={set} />; break
    case 'keymap': return <Keymap setting={setting} value={value} apply={apply} />
    case 'layout': control = <LayoutControl />; break
    // Pinned and unpinned from the threads themselves, never in Settings.
    case 'pins': return null
    case 'ids': return null
    // The Model section's own list draws them (settings/models.tsx).
    case 'models': return null
    case 'string': control = <TextField type="text" aria-label={setting.title} defaultValue={typeof value === 'string' ? value : ''}
      placeholder={setting.placeholder} disabled={disabled} onBlur={(e) => set(e.target.value)} />; break
    case 'secret': control = <SecretField label={setting.title} isSet={value === true} placeholder={setting.placeholder} disabled={disabled} apply={(next) => { setError(undefined); return apply(next).catch((e: Error) => { setError(e.message); throw e }) }} />; break
  }
  return (
    <div className={options ? 'setting setting--choices' : 'setting'} data-key={setting.key} data-pending={optimistic.pending || undefined}>
      <div className="setting__label">
        <div>{setting.title}</div>
        {(setting.description || setting.disabled) && <div className="settings__note">{setting.disabled ?? setting.description}</div>}
        {(mixed || note || setting.note) && <div className="settings__note">{[mixed && 'Mixed: the machines differ.', note, setting.note].filter(Boolean).join(' ')}</div>}
        {setting.problem && <div className="setting__error">{setting.problem}</div>}
        {error && <div className="setting__error">{error}</div>}
      </div>
      <div className="setting__control">{control}</div>
    </div>
  )
})

/** A choice with this many options or fewer, any of them described (or drawn), shows them all, not a menu. */
const MAX_SPELLED_OUT = 5

/**
 * A choice spelled out: each option a radio with its name and what it does (and, with `previews`, a drawing of it, the
 * options side by side as cards). None checked when `value` is none of them (the machines differ). Arrow keys move the
 * choice, as a radio group's do; the checked one (or the first) is the one Tab reaches.
 */
function Choices({ label, options, previews, value, disabled, onChange }: {
  label: string; options: SettingOption[]; previews: Record<string, ReactNode> | undefined; value: string | null; disabled: boolean
  onChange(value: string): void
}) {
  const id = useId()
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const at = options.findIndex((o) => o.value === value)
  const pick = (index: number) => { if (index !== at) onChange(options[index]!.value) }
  const onKeyDown = (event: KeyboardEvent, index: number) => {
    const last = options.length - 1
    const to = { ArrowDown: index + 1, ArrowRight: index + 1, ArrowUp: index - 1, ArrowLeft: index - 1, Home: 0, End: last }[event.key]
    if (to === undefined) return
    event.preventDefault()
    const next = to > last ? 0 : to < 0 ? last : to
    buttons.current[next]?.focus()
    pick(next)
  }
  return (
    <div role="radiogroup" aria-label={label} aria-disabled={disabled || undefined} className={previews ? 'choices choices--previews' : 'choices'}>
      {options.map((option, index) => (
        <button key={option.value} ref={(el) => { buttons.current[index] = el }} type="button" role="radio" className="choice"
          aria-checked={index === at} aria-labelledby={`${id}-${index}`} aria-describedby={option.description ? `${id}-${index}-d` : undefined}
          tabIndex={index === Math.max(at, 0) ? 0 : -1} disabled={disabled} onClick={() => pick(index)} onKeyDown={(e) => onKeyDown(e, index)}>
          {previews?.[option.value]}
          <span className="choice__mark" aria-hidden />
          <span className="choice__text">
            <span id={`${id}-${index}`} className="choice__label">{option.label}</span>
            {option.description && <span id={`${id}-${index}-d`} className="choice__description">{option.description}</span>}
          </span>
        </button>
      ))}
    </div>
  )
}

/**
 * A secret (`apply`: its value, or null to clear it): the window never has it back, so set, it shows as Set with Replace
 * and Clear; replacing, or not set, a masked field saved with Enter or Save (Escape leaves it as it was).
 */
function SecretField({ label, isSet, placeholder, disabled, apply }: {
  label: string; isSet: boolean; placeholder?: string; disabled: boolean; apply(value: string | null): Promise<unknown>
}) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const run = (value: string | null) => {
    setBusy(true)
    // A failure shows as the setting's error (apply); the field stays open to try again.
    apply(value).then(() => { setText(''); setEditing(false) }, () => {}).finally(() => setBusy(false))
  }
  if (isSet && !editing) {
    return (
      <span className="setting__buttons">
        <span className="settings__note">Set</span>
        <Button onClick={() => setEditing(true)} disabled={disabled || busy}>Replace</Button>
        <Button onClick={() => run(null)} disabled={disabled || busy}>Clear</Button>
      </span>
    )
  }
  // Trimmed where it's kept (the settings registry): here, only whether there's anything to save.
  const save = () => { if (text.trim()) run(text) }
  return (
    <span className="setting__buttons setting__secret">
      <TextField type="password" aria-label={label} value={text} placeholder={placeholder} disabled={disabled || busy} autoComplete="off" spellCheck={false}
        autoFocus={editing} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') save()
          // Taken here: Settings, as a phone's dialog, would close on it too.
          if (e.key === 'Escape' && editing) { e.preventDefault(); e.stopPropagation(); setText(''); setEditing(false) }
        }} />
      <Button onClick={save} disabled={disabled || busy || !text.trim()}>Save</Button>
      {editing && <Button onClick={() => { setText(''); setEditing(false) }} disabled={busy}>Cancel</Button>}
    </span>
  )
}

/**
 * A choice along a scale: a slider that stops at each option, named under its stops. Dragged, it follows the pointer
 * and changes the setting once, where it's let go (a text size doesn't redraw the window at every stop on the way).
 */
function StepSlider({ label, options, value, disabled, onChange }: {
  label: string; options: { value: string; label: string }[]; value: string | null; disabled: boolean; onChange(value: string): void
}) {
  const [dragged, setDragged] = useState<number>()
  const given = Math.max(0, options.findIndex((o) => o.value === value))
  const at = dragged ?? given
  return (
    <span className="step-slider">
      <Slider label={label} valueText={(i) => options[i]?.label ?? ''} min={0} max={options.length - 1} step={1} value={given} disabled={disabled}
        onChange={setDragged}
        onCommit={(i) => { setDragged(undefined); if (i !== given) onChange(options[i]!.value) }} />
      <span className="step-slider__stops" aria-hidden>
        {options.map((option, index) => <span key={option.value} className={index === at ? 'is-current' : ''}>{option.label}</span>)}
      </span>
    </span>
  )
}

/** A colour as the page draws it now: `light-dark()` taken for the window's appearance, which a canvas can't. */
function resolved(color: string) {
  if (!color.includes('light-dark(')) return color
  const probe = document.body.appendChild(document.createElement('span'))
  probe.style.color = color
  const drawn = getComputedStyle(probe).color
  probe.remove()
  return drawn
}

/** A colour as sRGB hex, for the system picker (which knows no other): drawn and read back, so any CSS colour works. */
function hexOf(color: string) {
  const context = document.createElement('canvas').getContext('2d')
  if (!context || !CSS.supports('color', color)) return '#000000'
  context.fillStyle = color
  context.fillRect(0, 0, 1, 1)
  const [r, g, b] = context.getImageData(0, 0, 1, 1).data
  return `#${[r, g, b].map((n) => (n ?? 0).toString(16).padStart(2, '0')).join('')}`
}

/**
 * A colour: its swatch (click it for the system picker) and the CSS it is, to type any colour the browser reads
 * (display-p3, oklch, a name); back to the default when it isn't that.
 */
function ColorField({ label, value, fallback, disabled, onChange, onInvalid }: {
  label: string; value: string; fallback: string; disabled?: boolean; onChange(value: string): void; onInvalid(message: string): void
}) {
  const [text, setText] = useState(value)
  useEffect(() => { setText(value) }, [value])
  const commit = (next: string) => {
    const trimmed = next.trim()
    if (trimmed === value) return
    if (!CSS.supports('color', trimmed)) { onInvalid(`“${trimmed}” isn't a colour`); setText(value); return }
    onChange(trimmed)
  }
  return (
    <span className="color-field">
      <label className="color-field__swatch" style={{ background: value }} title="Pick a colour">
        <input type="color" aria-label={`${label}: pick`} value={hexOf(resolved(value))} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
      </label>
      <TextField aria-label={label} value={text} disabled={disabled} spellCheck={false} onChange={(e) => setText(e.target.value)}
        onBlur={(e) => commit(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') commit(e.currentTarget.value) }} />
      {value !== fallback && <Button onClick={() => onChange(fallback)} disabled={disabled}>Reset</Button>}
    </span>
  )
}

