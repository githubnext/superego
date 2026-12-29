// threads: what it is.
import type { ExtensionAbout } from '@superegotools/protocol'

/**
 * Required. A thread's rows and links name other threads whatever its agent can do, so neither a machine's switch nor
 * a profile's `without` could mean anything for it.
 */
export const about = {
  name: 'threads', version: '2.0.0', api: '^5.105', title: 'Threads', description: "A thread's details and model, and the thread tools' rows.", required: true,
} satisfies ExtensionAbout
