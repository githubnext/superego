// What Project pages is. All its work is in the window, so it has a UI half only: the app's daemon lists this `about`
// among its extensions. Experimental, off until the user turns it on (Settings → Extensions & MCP).
import type { ExtensionAbout } from '@superegotools/protocol'

export const about = {
  name: 'project-pages', version: '1.0.0', api: '^5.83', title: 'Project pages', group: 'around', experimental: 'off',
  description: 'Open a project to see its conversation, pinned panes, cards and threads. The sidebar lists projects with cards waiting for you.',
} satisfies ExtensionAbout

