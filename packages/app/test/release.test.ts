// What `pnpm release` publishes where: one repository for every URL, and the Linux feed only after its packages.
import { describe, expect, it } from 'vitest'
import { linuxSigningKey, linuxUploads, publicKeyInSource, releaseArgs, releaseRepo, releaseUrls } from '../src/release.ts'
import { generateUpdateKey, parseSecretKey } from '../src/update-signature.ts'

describe('releaseRepo', () => {
  it("is the repository of the app config's updateFeed", () => {
    expect(releaseRepo('https://github.com/githubnext/superego/releases/latest/download/update.json')).toBe('githubnext/superego')
    expect(releaseRepo('https://github.com/me/superego-fork/releases/latest/download/update.json')).toBe('me/superego-fork')
  })

  it("refuses a feed that isn't a GitHub repository's newest release's", () => {
    expect(() => releaseRepo(undefined)).toThrow(/updateFeed \(none\)/)
    expect(() => releaseRepo('https://example.com/update.json')).toThrow(/isn't a GitHub repository's newest release's update.json/)
    expect(() => releaseRepo('https://github.com/me/repo/releases/download/v1.0.0/update.json')).toThrow()
  })
})

describe('releaseUrls', () => {
  it("puts the feeds and the files they name in the one repository, a fork's too", () => {
    const urls = releaseUrls(releaseRepo('https://github.com/me/fork/releases/latest/download/update.json'), 'v0.3.0')
    expect(urls.macFeed).toBe('https://github.com/me/fork/releases/latest/download/update.json')
    expect(urls.feedFolder).toBe('https://github.com/me/fork/releases/latest/download/')
    expect(urls.file('Superego-linux-x64.AppImage')).toBe('https://github.com/me/fork/releases/download/v0.3.0/Superego-linux-x64.AppImage')
  })
})

describe('linuxUploads', () => {
  it('uploads the packages, then the feed on its own, each replacing what a partial run left', () => {
    const uploads = linuxUploads({
      repo: 'githubnext/superego', tag: 'v0.3.0',
      packages: ['/dist/Superego-linux-x64.AppImage', '/dist/Superego-0.3.0-linux-x64.tar.gz', '/dist/Superego-linux-x64.AppImage.sig'], feed: '/dist/latest-linux.yml',
    })
    expect(uploads).toEqual([
      ['release', 'upload', 'v0.3.0', '/dist/Superego-linux-x64.AppImage', '/dist/Superego-0.3.0-linux-x64.tar.gz', '/dist/Superego-linux-x64.AppImage.sig', '--clobber', '--repo', 'githubnext/superego'],
      ['release', 'upload', 'v0.3.0', '/dist/latest-linux.yml', '--clobber', '--repo', 'githubnext/superego'],
    ])
    expect(uploads[0]!.some((arg) => arg.endsWith('.yml'))).toBe(false)
  })

  it('refuses an AppImage without its signature', () => {
    expect(() => linuxUploads({ repo: 'r/r', tag: 'v1.0.0', packages: ['/dist/Superego-linux-x64.AppImage'], feed: '/dist/latest-linux.yml' }))
      .toThrow('/dist/Superego-linux-x64.AppImage has no signature beside it (/dist/Superego-linux-x64.AppImage.sig): the app would refuse it as an update.')
  })
})

describe('releaseArgs', () => {
  it('takes the version, --no-publish and --signing-key <file> in any order', () => {
    expect(releaseArgs(['v0.3.0'])).toEqual({ version: '0.3.0', publish: true })
    expect(releaseArgs(['--signing-key', '/keys/update.key', '0.3.0', '--no-publish'])).toEqual({ version: '0.3.0', publish: false, signingKeyFile: '/keys/update.key' })
    expect(releaseArgs(['0.3.0', '--signing-key=/keys/update.key'])).toEqual({ version: '0.3.0', publish: true, signingKeyFile: '/keys/update.key' })
  })
})

describe('linuxSigningKey', () => {
  const key = generateUpdateKey()
  const files: Record<string, string> = { '/keys/update.key': key.secretKey }
  const options = { env: {}, appPublicKey: key.publicKey, parse: parseSecretKey, readFile: (path: string) => { if (!(path in files)) throw new Error(`ENOENT: ${path}`); return files[path]! } }

  it('is the file --signing-key names, or the key in SUPEREGO_UPDATE_SIGNING_KEY', () => {
    expect(linuxSigningKey({ ...options, file: '/keys/update.key' })).toBe(key.secretKey)
    expect(linuxSigningKey({ ...options, file: undefined, env: { SUPEREGO_UPDATE_SIGNING_KEY: key.secretKey } })).toBe(key.secretKey)
  })

  it('refuses the release without one, saying how to give it', () => {
    expect(() => linuxSigningKey({ ...options, file: undefined })).toThrow(/^Linux updates are signed, and there's no signing key: pass --signing-key <file>, or put the key in SUPEREGO_UPDATE_SIGNING_KEY/)
    expect(() => linuxSigningKey({ ...options, file: '/keys/missing.key' })).toThrow("The signing key can't be read (ENOENT: /keys/missing.key).")
    expect(() => linuxSigningKey({ ...options, file: undefined, env: { SUPEREGO_UPDATE_SIGNING_KEY: 'not a key' } })).toThrow(/^The signing key isn't usable/)
  })

  it("refuses a key that isn't the one the app trusts", () => {
    expect(() => linuxSigningKey({ ...options, file: '/keys/update.key', appPublicKey: generateUpdateKey().publicKey })).toThrow(/^The signing key isn't the one the app trusts/)
  })

  it('reads the app\'s key from update-key.ts as the commit has it', () => {
    expect(publicKeyInSource(`// …\nexport const UPDATE_PUBLIC_KEY = \`${key.publicKey}\`\n`)).toBe(key.publicKey)
  })
})
