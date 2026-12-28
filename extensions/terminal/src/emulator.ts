// Each terminal's emulators, the one a window draws and the daemon's that answers its programs (pty.ts): ghostty-web's
// WebAssembly module, an instance of it for each. ghostty-web's terminals share one instance unless given their own, and
// its memory isn't cleared as a terminal is freed: the next one made there started with the freed one's cells under its
// own (another thread's terminal's screen showing through this one's, as switching threads frees one and makes the next),
// and one freed after a grapheme cluster (👋🏽) leaves the instance unusable (coder/ghostty-web#141). An instance is a few
// megabytes, gone with its terminal.
import type { Ghostty } from 'ghostty-web'

/** A WebAssembly instance of the emulator for one terminal, never shared: `new Terminal({ ghostty })`. */
export async function ownEmulator(): Promise<Ghostty> {
  const { Ghostty } = await import('ghostty-web')
  return Ghostty.load()
}
