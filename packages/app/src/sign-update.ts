// `node sign-update.ts <file> <secret key file>`: prints <file>'s signature (its `.sig`) by Superego's update key,
// checked against the key's public half. What `pnpm release` runs on the machine that has the key (remoteSignArgs in
// release.ts): copied there beside update-signature.ts, its only import, so it runs with no checkout or install.
import { readFileSync } from 'node:fs'
import { parseSecretKey, signFile, verifyFile } from './update-signature.ts'

const [file, keyFile] = process.argv.slice(2)
if (!file || !keyFile) {
  console.error('usage: node sign-update.ts <file> <secret key file>')
  process.exit(2)
}
let key: string
try {
  key = readFileSync(keyFile, 'utf8')
} catch (error) {
  console.error(`The update signing key can't be read here (${(error as Error).message}).`)
  process.exit(1)
}
const signature = signFile(file, key)
verifyFile(file, signature, parseSecretKey(key).publicKey)
process.stdout.write(signature)
