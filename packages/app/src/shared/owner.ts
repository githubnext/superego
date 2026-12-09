// Whether this app owns this computer's Superego (main/owner.ts), as the window sees it: what another install has, and
// where switching it over to this app stands.

export type OwnerState = {
  /** What another install has here: its daemon (or the service that starts it), its command line. Empty: all this app's. */
  foreign: { part: 'service' | 'daemon' | 'command-line'; install: string }[]
  /** "Leave it": the user said to, for these installs; said again once others turn up. */
  left: boolean
  phase: 'idle' | 'switching' | 'error'
  error?: string
}
