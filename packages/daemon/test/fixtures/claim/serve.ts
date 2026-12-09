// A plain daemon on SUPEREGO_HOME, run from source: what `superego daemon` runs without the app's extensions.
import { defineApp } from '@superego/protocol'
import { serveDaemon } from '../../../src/index.ts'

await serveDaemon({ app: defineApp({ name: 'superego', id: 'superego' }), defaultCwd: process.env.SUPEREGO_HOME! })
