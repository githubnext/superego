// Linux updates are signed with Superego's own ed25519 key: `pnpm release` on Linux signs each AppImage and uploads
// the signature beside it (`<AppImage>.sig`), and the released app refuses an update whose signature doesn't verify
// against the public key built into it (update-key.ts). Without it, whoever could upload to the release (or serve the
// feed) could ship code: the feed's sha512 comes from the same place as the file.
//
// The public key and the signatures are minisign's format (https://jedisct1.github.io/minisign/), so anyone can check a
// release by hand: `minisign -Vm <AppImage> -P <public key>`. The signatures are minisign's legacy kind (`Ed`: the key
// signs the whole file, read into memory, about 150 MB for a moment), not its prehashed one (`ED`, over the file's
// BLAKE2b-512): Electron's BoringSSL has no BLAKE2b. Both are checked where the hash is there (Node, minisign's own).
// The secret key is a format of our own, unencrypted (minisign's needs a BLAKE2b-256 Node doesn't have): kept off
// GitHub, read by `pnpm release` from a file or the environment (see docs/releasing.md).
import { createHash, createPrivateKey, getHashes, createPublicKey, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from 'node:crypto'
import { closeSync, openSync, readFileSync, readSync } from 'node:fs'
import { basename } from 'node:path'

const ED = Buffer.from('Ed')
const PREHASHED = Buffer.from('ED')

type PublicKey = { id: Buffer; key: KeyObject }
type SecretKey = PublicKey & { secret: KeyObject; publicKey: string }

/** A key's id as minisign shows it: its 8 bytes as a little-endian number, in hex. */
const keyId = (id: Buffer) => Buffer.from(id).reverse().toString('hex').toUpperCase()

/** The base64 line of a minisign-style file (after its `untrusted comment:` line). */
function payload(text: string, what: string): Buffer {
  const line = text.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('untrusted comment:'))
  if (!line) throw new Error(`${what} is empty`)
  return Buffer.from(line, 'base64')
}

const jwk = (raw: Buffer) => raw.toString('base64url')

/** A public key, as minisign writes it (the base64 line alone will do). */
export function parsePublicKey(text: string): PublicKey {
  const raw = payload(text, 'The public key')
  if (raw.length !== 42 || !raw.subarray(0, 2).equals(ED)) throw new Error('The public key isn\'t an ed25519 key in minisign\'s format')
  return { id: raw.subarray(2, 10), key: createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: jwk(raw.subarray(10)) }, format: 'jwk' }) }
}

/** A secret key, as `generateUpdateKey` writes it. */
export function parseSecretKey(text: string): SecretKey {
  const raw = payload(text, 'The signing key')
  if (raw.length !== 74 || !raw.subarray(0, 2).equals(ED)) throw new Error('The signing key isn\'t one `update-key.ts` made')
  const id = raw.subarray(2, 10)
  const [seed, pub] = [raw.subarray(10, 42), raw.subarray(42)]
  return {
    id,
    key: createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: jwk(pub) }, format: 'jwk' }),
    secret: createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', x: jwk(pub), d: jwk(seed) }, format: 'jwk' }),
    publicKey: publicKeyText(id, pub),
  }
}

function publicKeyText(id: Buffer, pub: Buffer): string {
  return `untrusted comment: minisign public key ${keyId(id)}\n${Buffer.concat([ED, id, pub]).toString('base64')}\n`
}

/** A new key pair: the secret key's file, and the public key (minisign's format) the app is built with. */
export function generateUpdateKey(): { secretKey: string; publicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const id = randomBytes(8)
  const seed = Buffer.from(privateKey.export({ format: 'jwk' }).d!, 'base64url')
  const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url')
  return {
    secretKey: `untrusted comment: Superego update signing key ${keyId(id)}: secret, keep it off GitHub\n${Buffer.concat([ED, id, seed, pub]).toString('base64')}\n`,
    publicKey: publicKeyText(id, pub),
  }
}

/** `file`'s BLAKE2b-512 (a prehashed signature's), read a piece at a time; synchronous, as an install must be. */
function blake2b(file: string): Buffer {
  const hash = createHash('blake2b512')
  const fd = openSync(file, 'r')
  try {
    const buffer = Buffer.alloc(1 << 20)
    for (let read; (read = readSync(fd, buffer, 0, buffer.length, null)) > 0;) hash.update(buffer.subarray(0, read))
  } finally {
    closeSync(fd)
  }
  return hash.digest()
}

/** `file`'s signature by `secretKey` (`parseSecretKey`'s text), as `minisign -S -l` writes it: the `.sig` file's text. */
export function signFile(file: string, secretKey: string, date = new Date()): string {
  const key = parseSecretKey(secretKey)
  const signature = sign(null, readFileSync(file), key.secret)
  const trusted = `timestamp:${Math.floor(date.getTime() / 1000)}\tfile:${basename(file)}`
  const global = sign(null, Buffer.concat([signature, Buffer.from(trusted)]), key.secret)
  return [
    'untrusted comment: signature from Superego\'s update key',
    Buffer.concat([ED, key.id, signature]).toString('base64'),
    `trusted comment: ${trusted}`,
    global.toString('base64'),
    '',
  ].join('\n')
}

/**
 * Throws, in words a user reads, unless `signature` (a `.sig` file's text) is `publicKey`'s of `file`: by the same
 * key, over the file (prehashed or not, as minisign signs), its trusted comment too.
 */
export function verifyFile(file: string, signature: string, publicKey: string) {
  const key = parsePublicKey(publicKey)
  const lines = signature.split('\n').map((line) => line.trim())
  let raw: Buffer
  let trusted: string | undefined
  let global: Buffer
  try {
    raw = Buffer.from(lines[1] ?? '', 'base64')
    trusted = lines[2]?.startsWith('trusted comment: ') ? lines[2].slice('trusted comment: '.length) : undefined
    global = Buffer.from(lines[3] ?? '', 'base64')
  } catch {
    throw new Error('Its signature is unreadable.')
  }
  const algorithm = raw.subarray(0, 2)
  if (raw.length !== 74 || !(algorithm.equals(ED) || algorithm.equals(PREHASHED)) || trusted === undefined || global.length !== 64) {
    throw new Error('Its signature is unreadable.')
  }
  if (!raw.subarray(2, 10).equals(key.id)) throw new Error(`It's signed by another key (${keyId(raw.subarray(2, 10))}), not Superego's (${keyId(key.id)}).`)
  const sig = raw.subarray(10)
  if (algorithm.equals(PREHASHED) && !getHashes().includes('blake2b512')) throw new Error('Its signature is of a kind this app can\'t check (prehashed).')
  const signed = algorithm.equals(PREHASHED) ? blake2b(file) : readFileSync(file)
  if (!verify(null, signed, key.key, sig)) throw new Error('Its signature doesn\'t match: the file isn\'t the one Superego signed.')
  if (!verify(null, Buffer.concat([sig, Buffer.from(trusted)]), key.key, global)) throw new Error('Its signature\'s comment has been changed.')
}
