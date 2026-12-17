// schedules, UI half: the form that makes a schedule or changes one (Edit, New schedule…, "Schedule…" in the thread's
// menu and ⌘K): what it says, when (and what that comes to, as it's typed), until, and what it does; and a command to
// run first, acting only when its result says.
import { useEffect, useState } from 'react'
import { Button, Dialog, Select, TextArea, TextField, useDispatch, useMethod, useValue, type MachineEntry } from '@superegotools/app/ui'
import { SegmentedControl } from '@superegotools/ui'
import { useNow } from './clock.tsx'
import { ACTION_WORDS, ACTIONS, THREAD_VALUE, UNDERSTAND_METHOD, type Action, type Schedule, type Understood, type WakeIf } from './shared.ts'
import { capital, clockTime, dayWord, repeats } from './when.ts'

const ACTION_OPTIONS = (['wake', 'notify', 'both'] as const).map((value) => ({ value, label: ACTION_WORDS[value] }))
/** When a command's run acts, as the form offers it. */
const WAKE_IF_OPTIONS: { value: WakeIf; label: string }[] = [
  { value: 'nonzero', label: 'It fails' }, { value: 'zero', label: 'It succeeds' }, { value: 'changed', label: 'Its output changes' },
  { value: 'appears', label: 'Its output shows…' }, { value: 'disappears', label: 'Its output no longer shows…' },
]
const needsPattern = (wakeIf: WakeIf) => wakeIf === 'appears' || wakeIf === 'disappears'

/** `value`, once it's stayed so for `ms`: what's typed, asked about when typing pauses. */
function useSettled<T>(value: T, ms = 250) {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return settled
}

/**
 * A schedule's form: new in a thread, or one to change (`id`). Its time says what it comes to as it's typed (the
 * machine reads it, in its timezone); Save says why it can't, there.
 */
export function ScheduleForm({ machine, thread, id, onClose }: { machine: MachineEntry; thread: string; id?: string | undefined; onClose(): void }) {
  const list = useValue<Schedule[]>(machine, THREAD_VALUE, { scope: thread })
  const was = id ? list?.find((s) => s.id === id) : undefined
  const [fields, setFields] = useState<{ label: string; message: string; when: string; until: string; action: Action; command: string; wakeIf: WakeIf; pattern: string } | undefined>(
    id ? undefined : { label: '', message: '', when: '', until: '', action: 'wake', command: '', wakeIf: 'nonzero', pattern: '' })
  // Changing one: its fields, once it's come.
  useEffect(() => {
    if (was && !fields) {
      setFields({
        label: was.label, message: was.message, when: was.said, until: was.until ?? '', action: was.action,
        command: was.command?.run ?? '', wakeIf: was.command?.wakeIf ?? 'nonzero', pattern: was.command?.pattern ?? '',
      })
    }
  }, [was, fields])
  const dispatch = useDispatch()
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const said = useSettled(fields?.when.trim() ?? '')
  const action = fields?.action ?? 'wake'
  const runs = Boolean(fields?.command.trim())
  const understood = useMethod<Understood>(machine.id, UNDERSTAND_METHOD, { when: said, action, ...(runs ? { command: true } : {}) }, { enabled: Boolean(said) })
  const now = useNow()
  if (id && list !== undefined && !was) {
    return <Dialog title="Edit schedule" onClose={onClose} size="small"><div className="schedules-form__gone">This schedule has ended or is gone.</div></Dialog>
  }
  if (!fields) return null
  const set = (patch: Partial<typeof fields>) => setFields({ ...fields, ...patch })
  const repeating = understood.data?.repeats ?? (was ? repeats(was.when) : false)
  const save = async () => {
    setError(undefined)
    setSaving(true)
    try {
      const command = fields.command.trim()
      const ran = command ? { command, wakeIf: fields.wakeIf, ...(needsPattern(fields.wakeIf) ? { pattern: fields.pattern.trim() } : {}) } : {}
      const params = { when: fields.when.trim(), message: fields.message.trim(), label: fields.label.trim(), action: fields.action, ...(repeating || was?.until ? { until: fields.until.trim() } : {}), ...ran }
      // Its command taken away: said so (an empty one), as `until`.
      if (was) await dispatch(ACTIONS.update, { id: was.id, ...params, ...(!command && was.command ? { command: '' } : {}) }, { machine: machine.id })
      else await dispatch(ACTIONS.add, { thread, ...params, ...(params.until ? {} : { until: undefined }) }, { machine: machine.id })
      onClose()
    } catch (e) {
      console.error('schedules: saving failed:', e)
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }
  const hint = !said ? '' : understood.error ? understood.error.message
    : understood.data ? `${understood.data.repeats ? `${capital(understood.data.how)}: ` : ''}${understood.data.times.map((t) => `${dayWord(t, now)} ${clockTime(t)}`).join(', ')}${understood.data.tz !== Intl.DateTimeFormat().resolvedOptions().timeZone ? ` (${understood.data.tz})` : ''}`
    : '…'
  const footer = (
    <>
      {was && <span className="schedules-form__by">{[was.by === 'agent' ? 'Made by the agent' : was.by !== 'user' ? `Made by ${was.by}` : '', repeats(was.when) ? was.runs ? `run ${was.runs} of ${was.maxRuns}` : `up to ${was.maxRuns} runs` : ''].filter(Boolean).join(' · ')}</span>}
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" disabled={saving || !fields.message.trim() || !fields.when.trim() || (runs && needsPattern(fields.wakeIf) && !fields.pattern.trim())} onClick={() => void save()}>{was ? 'Save' : 'Schedule'}</Button>
    </>
  )
  return (
    <Dialog title={was ? 'Edit schedule' : 'New schedule'} onClose={onClose} size="small" footer={footer} unsaved className="schedules-form-dialog">
      <form className="schedules-form" onSubmit={(e) => { e.preventDefault(); void save() }}>
        <label htmlFor="schedules-message">Says</label>
        <TextArea id="schedules-message" className="superego-field schedules-form__says" value={fields.message} maxRows={6} placeholder={action === 'notify' ? "Review Mia's PR" : 'Check CI on #212, and say what still fails'}
          onChange={(e) => set({ message: e.target.value })} />
        <label htmlFor="schedules-when">When</label>
        <div className="schedules-form__when">
          <TextField id="schedules-when" value={fields.when} placeholder="in 30m, tomorrow 9:00, every weekday at 9" onChange={(e) => set({ when: e.target.value })} />
          <div className={`schedules-form__hint ${understood.error && said ? 'is-error' : ''}`} aria-live="polite">{hint}</div>
        </div>
        {(repeating || fields.until) && <>
          <label htmlFor="schedules-until">Until</label>
          <TextField id="schedules-until" value={fields.until} placeholder="CI is green (the agent checks each run)" onChange={(e) => set({ until: e.target.value })} />
        </>}
        <label htmlFor="schedules-command">Runs</label>
        <TextField id="schedules-command" className="schedules-form__command" value={fields.command} spellCheck={false} autoComplete="off"
          placeholder="A command first, optional: gh pr checks 212" onChange={(e) => set({ command: e.target.value })} />
        {runs && <>
          <label htmlFor="schedules-wake-if">Only if</label>
          <div className="schedules-form__if">
            <Select id="schedules-wake-if" options={WAKE_IF_OPTIONS} value={fields.wakeIf} onChange={(next) => { if (next) set({ wakeIf: next as WakeIf }) }} />
            {needsPattern(fields.wakeIf) && (
              <TextField id="schedules-pattern" aria-label="Text, or /regex/" className="schedules-form__pattern" value={fields.pattern} spellCheck={false}
                placeholder="text, or /regex/" onChange={(e) => set({ pattern: e.target.value })} />
            )}
          </div>
        </>}
        <label>Then</label>
        <SegmentedControl label="What it does" options={ACTION_OPTIONS} value={fields.action} onChange={(next) => set({ action: next })} />
        <label htmlFor="schedules-label">Name</label>
        <TextField id="schedules-label" value={fields.label} maxLength={60} placeholder="The first words of what it says" onChange={(e) => set({ label: e.target.value })} />
        <button type="submit" hidden />
      </form>
      {error && <div className="schedules-form__error" role="alert">{error}</div>}
    </Dialog>
  )
}

