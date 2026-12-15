import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { UPDATE_PUBLIC_KEY } from '../src/update-key.ts'
import { generateUpdateKey, signFile } from '../src/update-signature.ts'

const source = readFileSync(join(import.meta.dirname, '../../../site/install.sh'), 'utf8')
const key = UPDATE_PUBLIC_KEY.split('\n')[1]!
const pair = generateUpdateKey()
const payload = '#!/bin/sh\ntouch "$HOME/launched"\n'
const digest = 'sha256:' + createHash('sha256').update(payload).digest('hex')
const home = () => mkdtempSync(join(tmpdir(), 'desktop install '))
let dir: string
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function fixture(platform: string, name: string, signature = true) {
  dir = home()
  const apps = join(dir, 'Applications')
  function mock(cmd: string, body: string) {
    const path = join(dir, cmd)
    writeFileSync(path, '#!/bin/bash\nset -eu\n' + body)
    chmodSync(path, 0o755)
  }
  mock('uname', `if [[ $1 == -s ]]; then echo ${platform.split('-')[0]}; else echo ${platform.split('-')[1]}; fi`)
  mock('curl', `url=\${!#}
case $url in
  https://api.github.com/repos/githubnext/superego/releases/latest) cp "$HOME/json" release.json ;;
  https://github.com/githubnext/superego/releases/download/v0.18.0/${name}|https://github.com/githubnext/superego/releases/download/v0.18.0/${name}.sig) cp "$HOME/\${url##*/}" . ;;
  *) exit 1 ;;
esac`)
  if (process.platform === 'darwin') mock('sha256sum', 'shasum -a 256 "$@"')
  mock('ditto', 'mkdir -p unpacked/Superego.app')
  mock('codesign', `echo "$*" >> "$HOME/checks"; [[ "$*" != *DDB8SQMXS9* || ! -f "$HOME/reject" ]]`)
  if (process.platform !== 'darwin') mock('plutil', `python3 - "$4" "$2" <<'PY'
import json,sys
v=json.load(open(sys.argv[1]))
for k in sys.argv[2].split('.'): v=v[int(k) if k.isdigit() else k]
print(v)
PY`)
  const path = join(dir, name)
  writeFileSync(path, payload)
  writeFileSync(path + '.sig', signFile(path, pair.secretKey))
  const assets = [{ name: 'update.json' }, { name, digest }, ...(signature ? [{ name: name + '.sig' }] : [])]
  writeFileSync(join(dir, 'json'), JSON.stringify({ tag_name: 'v0.18.0', assets }))
  const run = () => {
    const result = spawnSync('/bin/bash', [], {
      input: source.replace(key, pair.publicKey.split('\n')[1]!).replace('$EUID', '501')
        .replace('absent /Applications/', 'absent "$HOME"/system/').replaceAll('/dev/fuse', '/missing-fuse'),
      env: { HOME: dir, PATH: `${dir}:${process.env.PATH}` }, encoding: 'utf8', timeout: 15000,
    })
    expect(readdirSync(dir)).not.toContain('launched')
    return result
  }
  return { apps, run, path }
}

it.each(['arm64', 'mac-arm64'])('checks the Mac %s ZIP and refuses a second install', suffix => {
  const { apps, run } = fixture('Darwin-arm64', `Superego-0.18.0-${suffix}.zip`)
  const result = run()
  expect(result.status, result.stderr).toBe(0)
  expect(readFileSync(join(dir, 'checks'), 'utf8')).toMatch(/--deep --strict.*\n.*com.githubnext.superego.*DDB8SQMXS9/)
  expect(readdirSync(apps)).toEqual(['Superego.app'])
  expect(run().stderr).toContain('already exists')
})

it('rejects a different signing identity', () => {
  const { apps, run } = fixture('Darwin-arm64', 'Superego-0.18.0-arm64.zip')
  writeFileSync(join(dir, 'reject'), '')
  expect(run().stderr).toContain('signing identity')
  expect(readdirSync(apps)).toEqual([])
})

it.each([['x86_64', 'x64'], ['aarch64', 'arm64']] as const)('checks a real test signature on Linux %s', (cpu, arch) => {
  const name = `Superego-linux-${arch}.AppImage`
  const { apps, run } = fixture(`Linux-${cpu}`, name)
  expect(source).toContain(key)
  const result = run()
  expect(result.status, result.stderr).toBe(0)
  expect(result.stderr).toContain('FUSE')
  expect(readdirSync(apps)).toEqual([name])
  expect(run().stderr).toContain('already exists')
})

it('rejects a corrupt download and a wrong signature', () => {
  const { apps, run, path } = fixture('Linux-x86_64', 'Superego-linux-x64.AppImage')
  writeFileSync(path, 'changed')
  expect(run().stderr).toContain('SHA-256 mismatch')
  writeFileSync(path + '.sig', signFile(path, pair.secretKey))
  writeFileSync(path, payload)
  expect(run().stderr).toContain('Signature verification failed')
  expect(readdirSync(apps)).toEqual([])
})

it('reports an incomplete Linux release', () => {
  const { apps, run } = fixture('Linux-x86_64', 'Superego-linux-x64.AppImage', false)
  expect(run().stderr).toContain('still be building')
  expect(readdirSync(apps)).toEqual([])
})

it('rejects Intel Macs', () => {
  expect(fixture('Darwin-x86_64', 'unused').run().stderr).toContain('Unsupported')
})
