// Linux updates' signatures: minisign's format, made and checked with Node's ed25519.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { generateUpdateKey, parsePublicKey, parseSecretKey, signFile, verifyFile } from '../src/update-signature.ts'
import { UPDATE_PUBLIC_KEY } from '../src/update-key.ts'

let root: string
let file: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'update-signature-'))
  file = join(root, 'Superego-linux-x64.AppImage')
  writeFileSync(file, 'Superego AppImage\n')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('update signatures', () => {
  it('verify the file signed, by the key that signed it', () => {
    const key = generateUpdateKey()
    const signature = signFile(file, key.secretKey, new Date(1_700_000_000_000))
    // minisign's legacy kind (`Ed`, over the whole file): Electron has no BLAKE2b for the prehashed one.
    expect(signature).toMatch(/^untrusted comment: .*\nRW[QRST][\w+/]+=*\ntrusted comment: timestamp:1700000000\tfile:Superego-linux-x64.AppImage\n[\w+/]+=*\n$/)
    expect(() => verifyFile(file, signature, key.publicKey)).not.toThrow()
    // The secret key's public half is the pair's public key.
    expect(parseSecretKey(key.secretKey).publicKey).toBe(key.publicKey)
  })

  it('refuse another file, another key, and a changed trusted comment', () => {
    const key = generateUpdateKey()
    const signature = signFile(file, key.secretKey)
    writeFileSync(file, 'Superego AppImage, changed\n')
    expect(() => verifyFile(file, signature, key.publicKey)).toThrow("Its signature doesn't match: the file isn't the one Superego signed.")
    writeFileSync(file, 'Superego AppImage\n')
    expect(() => verifyFile(file, signature, generateUpdateKey().publicKey)).toThrow(/^It's signed by another key/)
    expect(() => verifyFile(file, signature.replace('AppImage\n', 'AppImage\tversion:9.9.9\n'), key.publicKey)).toThrow("Its signature's comment has been changed.")
  })

  it('read and check what minisign itself writes, prehashed (minisign 0.12: -G -W, then -S)', () => {
    const publicKey = 'untrusted comment: minisign public key C78950E2DF7D555C\nRWRcVX3f4lCJxztu+FWAni4PHQx4IOlK51YWOy432oH68M1xXmMfzYYf\n'
    const signature = [
      'untrusted comment: signature from minisign secret key',
      'RURcVX3f4lCJx1GtBTVnnxXHTO61dd5D0k6UIyHmuWCiYe+ydOA4GIbb8NcnXjtp7JzqGPRh/SP3pWFU4oI27ww5TykJTOrDdQk=',
      'trusted comment: timestamp:1700000000\tfile:small.bin\thashed',
      'sSZe9bdAocvEWlDX7eybeQElsWAdwxI+h/+0IG+XLkFghPujm2NZZDo6R2TvMOhi/+RjRx1bZyxjtFQ+HL1EAA==',
      '',
    ].join('\n')
    expect(() => verifyFile(file, signature, publicKey)).not.toThrow()
  })

  it('read and check what minisign itself writes, legacy (minisign 0.12: -S -l), as Superego signs', () => {
    const publicKey = 'untrusted comment: minisign public key C78950E2DF7D555C\nRWRcVX3f4lCJxztu+FWAni4PHQx4IOlK51YWOy432oH68M1xXmMfzYYf\n'
    const signature = [
      'untrusted comment: signature from minisign secret key',
      'RWRcVX3f4lCJx6mdvzIcAmPYp274uttlIWCfLBSOSIurnR2miM/+jny90OWBOzOGiWD3LbT7AldVyik11auFUDTRKhXDpbVBzAQ=',
      'trusted comment: timestamp:1700000000\tfile:small.bin',
      'Wyb8n7T4G3ylLSNKi9uv81Ppc3QpV9XXhtHxp5mPr7r3knRLNNUbr81Egz91fstDVbub3sRpz5bd8DC+/XcUBg==',
      '',
    ].join('\n')
    expect(() => verifyFile(file, signature, publicKey)).not.toThrow()
  })

  it('built into the app is a public key', () => {
    expect(() => parsePublicKey(UPDATE_PUBLIC_KEY)).not.toThrow()
  })
})
