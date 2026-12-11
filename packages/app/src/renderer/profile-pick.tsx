// Picking a profile: for a new thread (NewThread.tsx's select, a draft's menu under its composer), or for a thread whose
// own is gone from under it (ProfileSwitch, in the composer's error).
import { useEffect, useState } from 'react'
import type { ProfileDefault, ProfileInfo, ThreadInfo } from '@superegotools/protocol'
import { shipsWithApp } from '@superegotools/protocol'
import { Button, CaretDownIcon, IdentificationBadgeIcon, Menu, Select } from '@superegotools/ui'
import { useApp, useRegistry } from './registry.tsx'
import { has } from './client.ts'
import { useMachines } from './state.tsx'

/** The pick for none, whatever the default: no profile's name has a slash. */
export const NO_PROFILE = '/none'

/** What a pick (`ProfileSelect`'s value) sends: by name, none, or nothing (the default where it starts). */
export const profileParams = (value: string | null) => value === NO_PROFILE ? { noProfile: true } : value ? { profile: value } : {}

/** The profile a pick runs: by name, none, or the default's (`fallback`: none for none, null while it isn't known). */
export const profileOf = (value: string | null, fallback: ProfileDefault | null | undefined) =>
  value === NO_PROFILE ? undefined : value ?? fallback?.profile

/**
 * Which of `profiles` (as profile.list gives them): by name, `NO_PROFILE` for none, or null for the default there
 * (`fallback`, as profile.default says it; null when the machine can't say, undefined while it's asked).
 */
export function ProfileSelect({ profiles, fallback, value, onChange }: {
  profiles: ProfileInfo[]; fallback: ProfileDefault | null | undefined; value: string | null; onChange(value: string | null): void
}) {
  const app = useApp().name
  const label = (p: ProfileInfo) => `${p.name}${p.scope === 'user' ? ' (yours)' : shipsWithApp(p) ? ` (${app}'s)` : ''}`
  const named = fallback?.profile
  const of = profiles.find((p) => p.name === named)
  return (
    <Select aria-label="Profile" value={value}
      options={[
        ...profiles.filter((p) => p.name !== named).map((p) => ({ value: p.name, label: label(p) })),
        ...named ? [{ value: NO_PROFILE, label: 'None' }] : [],
      ]}
      nullLabel={!fallback ? 'Default' : named ? `Default · ${of ? label(of) : named}` : 'None'} onChange={onChange} />
  )
}

/**
 * Which of `profiles` a thread runs as, as a menu from a quiet chip (under a draft's composer): each with what it's for,
 * the default marked, and none last. `value` as `ProfileSelect`'s; the default's shown as the profile it is.
 */
export function ProfileMenu({ profiles, fallback, value, onChange, disabled }: {
  profiles: ProfileInfo[]; fallback: ProfileDefault | null | undefined; value: string | null; onChange(value: string | null): void; disabled?: boolean | undefined
}) {
  const app = useApp().name
  const runs = profileOf(value, fallback)
  const about = (p: ProfileInfo) => p.description?.trim() || (shipsWithApp(p) ? `${app}'s own` : undefined)
  return (
    <Menu.Root>
      <Menu.Trigger className="superego-button superego-button--ghost dock__action start-chip" aria-label="Profile" disabled={disabled}>
        <IdentificationBadgeIcon size={13} aria-hidden />{runs ?? 'No profile'}<CaretDownIcon size={9} aria-hidden />
      </Menu.Trigger>
      <Menu.Popup className="profile-menu">
        <Menu.Group>
          <Menu.GroupLabel>Run this thread as</Menu.GroupLabel>
          <Menu.RadioGroup value={runs ?? NO_PROFILE} onValueChange={(name: string) => onChange(name)}>
            {profiles.map((p) => (
              <Menu.RadioItem key={p.name} value={p.name} closeOnClick hint={p.name === fallback?.profile ? 'default' : undefined}>
                <span className="profile-menu__name">{p.name}</span>
                {about(p) && <span className="profile-menu__about">{about(p)}</span>}
              </Menu.RadioItem>
            ))}
            <Menu.Separator />
            <Menu.RadioItem value={NO_PROFILE} closeOnClick><span className="profile-menu__none">No profile</span></Menu.RadioItem>
          </Menu.RadioGroup>
        </Menu.Group>
      </Menu.Popup>
    </Menu.Root>
  )
}

/** What profile.default says of `cwd` on `machine`: null where the machine can't say (`default-profile`), undefined while asked. */
export function useProfileDefault(machine: string | undefined, cwd: string, can: boolean, again: unknown = undefined) {
  const dispatch = useRegistry().router.dispatch
  const [found, setFound] = useState<{ key: string; value: ProfileDefault | null }>()
  const key = `${machine}\n${cwd}`
  useEffect(() => {
    if (!machine) return
    if (!can) return setFound({ key, value: null })
    let live = true
    dispatch('profile.default', cwd ? { cwd } : {}, { machine, source: 'profiles' }).then(
      (value) => { if (live) setFound({ key, value: value as ProfileDefault }) },
      (error: Error) => {
        console.error(`Asking ${machine} for the default profile in ${cwd || 'its home folder'} failed`, error)
        if (live) setFound({ key, value: null })
      })
    return () => { live = false }
  }, [machine, key, can, again])
  return found?.key === key ? found.value : undefined
}

/**
 * In place of the composer's error when the thread's profile is gone and none of that name is left (`profile_missing`):
 * another profile a thread in its folder could start with, or the default, for it to run from now on
 * (thread.setProfile); then what's in the box is sent. A project's profile not allowed yet is allowed with it.
 */
export function ProfileSwitch({ machine, thread, onSwitched }: { machine: string; thread: ThreadInfo; onSwitched(): void }) {
  const dispatch = useRegistry().router.dispatch
  const fallback = useProfileDefault(machine, thread.cwd, has(useMachines().find((m) => m.id === machine), 'default-profile'))
  const [profiles, setProfiles] = useState<ProfileInfo[]>()
  const [picked, setPicked] = useState<string | null>(null)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    dispatch('profile.list', { cwd: thread.cwd }, { machine, source: 'composer' })
      .then((list) => { if (live) setProfiles(list as ProfileInfo[]) }, (e: Error) => { if (live) setError(e.message) })
    return () => { live = false }
  }, [machine, thread.cwd])
  const choice = profiles?.find((p) => p.name === profileOf(picked, fallback))
  const allow = Boolean(choice && !choice.allowed)
  const go = async () => {
    setBusy(true)
    setError(undefined)
    try {
      if (allow) await dispatch('profile.allow', { cwd: thread.cwd, name: choice!.name }, { machine, source: 'composer' })
      await dispatch('thread.setProfile', { thread: thread.id, ...profileParams(picked) }, { machine, source: 'composer' })
      onSwitched()
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <div className="profile-switch">
      <span>The {thread.profile?.name ?? ''} profile is gone. Run this thread with</span>
      {profiles && <ProfileSelect profiles={profiles} fallback={fallback} value={picked} onChange={setPicked} />}
      <Button disabled={!profiles || busy} onClick={() => void go()}>{allow ? 'Allow and send' : 'Send'}</Button>
      {error && <span>{error}</span>}
    </div>
  )
}
