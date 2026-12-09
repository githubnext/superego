// Whether this app owns this computer's Superego (main/owner.ts), as the window sees it: what another install has, and
// where switching it over to this app stands.

export type OwnerState = {
  /** What another install has here: its daemon (or the service that starts it), its command line. Empty: all this app's. */
  foreign: { part: 'service' | 'daemon' | 'command-line'; install: string }[]
  /** "Leave it": the user said to, for these installs; said again once others turn up. */
  left: boolean
  /** "switching": Use this app is under way (asking first, while agents work); "error": it failed, with `error`. */
  phase: 'idle' | 'switching' | 'error'
  error?: string
  /** The service (this app's or another's) failed its last run: how it ended, and the log that says why. */
  service?: { lastExit?: string; log: string }
}
