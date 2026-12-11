// `pnpm package`: the app for this computer's platform and architecture, in dist/. On macOS Superego.app (and a zip),
// signed ad hoc for this computer, or by SUPEREGO_SIGN_IDENTITY; on Linux an AppImage and a tar.gz (build an arm64
// package on an arm64 machine: the native modules are this machine's).
// `pnpm bundle` (`--notarize`, macOS): signed with a Developer ID and notarized, for anyone's Mac. See notary.ts for what
// that needs on this machine. `--version <v>` names the app's version (as `pnpm release` does), else package.json's.
// `--update-feed <url>` (macOS): where the app looks for updates (a release's: the app config's `updateFeed`); else it never does.
import { parseArgs } from 'node:util'
import { packageApp } from '@superegotools/app/package'
import app from '../superego.config.ts'
import { developerId, notaryAuth } from './notary.ts'

const { values } = parseArgs({ options: { notarize: { type: 'boolean' }, version: { type: 'string' }, 'update-feed': { type: 'string' } } })
const signing = values.notarize
  ? { identity: developerId(), notarize: notaryAuth() }
  : { identity: process.env.SUPEREGO_SIGN_IDENTITY || null }
const built = await packageApp(new URL('..', import.meta.url).pathname, app, {
  ...signing, ...(values.version ? { version: values.version } : {}), ...(values['update-feed'] ? { updateFeed: values['update-feed'] } : {}),
})
for (const path of built) console.log(path)
