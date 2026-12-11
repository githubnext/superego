// `pnpm update-key <file>`: make the key pair Linux updates are signed with (see docs/releasing.md). Writes the secret
// key to <file> (readable by you alone; it refuses to overwrite one), and prints the public key, which goes into
// packages/app/src/update-key.ts: every app built after that trusts updates signed by the new key only.
import { existsSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { generateUpdateKey } from '@superegotools/app/update-signature'

const file = process.argv[2]
if (!file) {
  console.error('usage: pnpm update-key <file>   (where the secret key goes, e.g. ~/.config/superego/update-signing.key)')
  process.exit(1)
}
const path = resolve(process.env.INIT_CWD ?? process.cwd(), file)
if (existsSync(path)) {
  console.error(`${path} is there already: a new key would lock out every app that trusts the old one. Pick another file.`)
  process.exit(1)
}
const { secretKey, publicKey } = generateUpdateKey()
writeFileSync(path, secretKey, { mode: 0o600, flag: 'wx' })
console.log(`The secret key is in ${path}: keep it off GitHub, on the machines that release for Linux (and a backup).`)
console.log(`Its public key, for UPDATE_PUBLIC_KEY in packages/app/src/update-key.ts:\n\n${publicKey}`)
