// What unread is, and its setting. All its work is in the window, so it has a UI half only: the app's daemon lists this
// `about` among its extensions.
import type { ExtensionAbout } from '@superegotools/protocol'

export const about = { name: 'unread', version: '1.0.0', api: '^5.99', title: 'Unread', group: 'around', description: 'What agents have for you that you haven\'t seen: ⌘U lists them to pick from, ⌘. goes to the next, Home has what needs you, and a project\'s row how much waits on you there.' } satisfies ExtensionAbout

/** App setting: where ⌘. looks for the next unread thread (`Scope`). */
export const SCOPE = 'unread.scope'

/** Whether ⌘. looks for the next unread thread in every project, or only in the one you're in. */
export type Scope = 'all' | 'project'
