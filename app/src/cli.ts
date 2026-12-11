// `superego` inside the packaged app: this file, built to out/main/cli.js, run on the app's own Electron as Node by the
// script Settings → App & CLI → Command line installs. From a checkout, bin/superego.ts runs instead.
import { join } from 'node:path'
import { runCli } from '@superegotools/cli'
import { leaveAppImage } from '@superegotools/daemon/client'
import { mcpServersCommand } from '@superegotools/mcp-servers/cli'
import app from '../superego.config.ts'

const appDir = join(import.meta.dirname, '..', '..')
// Run from an AppImage (the script installs that way on Linux): its environment isn't what this starts, and it's the
// AppImage that starts the app and the daemon, not this run's mount.
const appImage = leaveAppImage()
runCli(app, {
  appDir, bin: join(import.meta.dirname, 'cli.js'), daemon: join(import.meta.dirname, 'daemon.js'), executable: process.execPath, ...(appImage ? { appImage } : {}),
  types: join(import.meta.dirname, '..', 'types'), authorTest: join(import.meta.dirname, 'author-test.js'),
  commands: [mcpServersCommand],
})
