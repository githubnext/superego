// What Project pages is. All its work is in the window, so it has a UI half only: the app's daemon lists this `about`
// among its extensions. Experimental, off until the user turns it on (Settings → Extensions & MCP).
import type { ExtensionAbout } from '@superegotools/protocol'

export const about = {
  name: 'project-pages', version: '1.0.0', api: '^5.83', title: 'Project pages', group: 'around', experimental: 'off',
  description: 'A page for each project, opened from its row: its conversation, pinned panes, cards on deck and threads. On deck in the sidebar.',
} satisfies ExtensionAbout

