// A plain daemon on SUPEREGO_HOME (else ~/.superego), run from source: what `superego daemon` runs without the app's
// extensions. CLAIM_CLOSE=hang: an extension whose teardown never ends; CLAIM_CLOSE=reject: closing fails, as the
// database's last close would on a full disk. Either way the daemon gives closing CLAIM_CLOSE_WITHIN ms.
import { DatabaseSync } from 'node:sqlite'
import { defineApp } from '@superegotools/protocol'
import { serveDaemon } from '../../../src/index.ts'
import type { DaemonExtension } from '../../../src/extension.ts'

const close = process.env.CLAIM_CLOSE
const extensions: DaemonExtension[] = []
if (close === 'hang') extensions.push({ name: 'hangs', required: true, setup: () => () => new Promise(() => {}) })
if (close === 'reject') {
  const shut = DatabaseSync.prototype.close
  // Every database but the claim's: it's let go as the daemon leaves.
  DatabaseSync.prototype.close = function (this: DatabaseSync) {
    if (this.location()?.endsWith('daemon.lock')) return shut.call(this)
    throw new Error('disk full')
  }
}
await serveDaemon({
  app: defineApp({ name: 'superego', id: 'superego' }), defaultCwd: process.env.SUPEREGO_HOME ?? process.env.HOME!, extensions,
  ...(process.env.CLAIM_CLOSE_WITHIN ? { closeWithin: Number(process.env.CLAIM_CLOSE_WITHIN) } : {}),
})
