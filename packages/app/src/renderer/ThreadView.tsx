import { memo } from 'react'
import { isLive } from './machine-state.ts'
import { useValue } from './client.ts'
import { PROFILE_CHANGED, type ProfileChange, PROFILES_ALLOWED, type ThreadInfo } from '@superegotools/protocol'
import type { MachineEntry } from '../shared/bridge.ts'
import { useProfileUi } from './profile-ui.ts'
import { ThreadPanes } from './panes.tsx'
import { ThreadBody } from './thread-body.tsx'

/** A thread: its transcript and composer, and the panes open beside it. */
export const ThreadView = memo(function ThreadView({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  // The thread's profile may bring UI of its own (header, beside, composer, tool renderers, panes).
  // A CLI reload (even a refusal) never passes through this window's action router.
  const change = useValue<ProfileChange>(machine, PROFILE_CHANGED)
  useProfileUi(isLive(machine, thread) ? machine.id : undefined, thread, useValue(machine, PROFILES_ALLOWED), change?.revision)
  return <ThreadPanes machine={machine} thread={thread} main={<ThreadBody machine={machine} thread={thread} />} />
})
