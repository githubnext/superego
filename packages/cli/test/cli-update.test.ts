import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { runUpdate } from '@superegotools/client'
import app from '../../../app/superego.config.ts'

it('runs connect --update only for its own checkout and keeps its explicit selection', async () => {
  const home = mkdtempSync(join(tmpdir(), 'via-update-'))
  onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  const dir = join(home, 'my checkout')
  const bin = join(home, 'custom bin')
  mkdirSync(bin, { recursive: true })
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  writeFileSync(join(dir, 'scripts/machine-path.sh'), 'PATH="$SUPEREGO_BIN:$PATH"\n')
  writeFileSync(join(bin, 'git'), '#!/bin/sh\necho "$1" >&2\n', { mode: 0o755 })
  writeFileSync(join(dir, 'scripts/install-machine.sh'), '#!/bin/sh\necho "install $* now=$SUPEREGO_RESTART_NOW"\n', { mode: 0o755 })
  const cli = join(home, 'cli.mjs')
  writeFileSync(cli, `import { runCli } from '${new URL('../src/index.ts', import.meta.url)}'
    import app from '${new URL('../../../app/superego.config.ts', import.meta.url)}'
    runCli(app, { appDir: process.env.HOME + '/my checkout/app', bin: process.argv[1], daemon: '', executable: process.env.PACKAGED || undefined })`)
  let output = ''
  const update = (owner: string, packaged = false) => {
    output = ''
    writeFileSync(join(bin, 'superego'), `#!/bin/sh\n# Written by ${owner}/scripts/install-machine.sh --checkout\nexec node "${owner}/app/bin/superego.ts" "$@"\n`)
    const via = `HOME='${home}' SUPEREGO_BIN='${bin}' SUPEREGO_HOME='${home}/data' PACKAGED=${packaged ? 'app' : ''} '${process.execPath}' '${cli}' connect --start`
    return runUpdate({ id: 'm', label: 'test', target: '', enabled: true, via }, app, { now: true, onOutput: text => { output += text } })
  }
  await update(dir)
  expect(output).toContain('install --checkout now=1')
  await expect(update(home)).rejects.toThrow(/another install/)
  expect(output).not.toContain('pull')
  await expect(update(dir, true)).rejects.toThrow(/app/)
  expect(output).not.toContain('pull')
}, 60_000)
