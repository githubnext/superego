import { memo } from 'react'
import { useValue } from './client.ts'
import { PROFILES_ALLOWED, type ThreadInfo } from '@superegotools/protocol'
import type { MachineEntry } from '../shared/bridge.ts'
import { useProfileUi } from './profile-ui.ts'
import { ThreadPanes } from './panes.tsx'
import { ThreadBody } from './thread-body.tsx'

/** A thread: its transcript and composer, and the panes open beside it. */
export const ThreadView = memo(function ThreadView({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  // The thread's profile may bring UI of its own (header, beside, composer, tool renderers, panes).
  useProfileUi(machine.state === 'connected' ? machine.id : undefined, thread, useValue(machine, PROFILES_ALLOWED))
  return <ThreadPanes machine={machine} thread={thread} main={<ThreadBody machine={machine} thread={thread} />} />
})
