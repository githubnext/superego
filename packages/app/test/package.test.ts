import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { builderTarget, linuxArtifactName, linuxUpdateFeed, linuxUpdateFeedName, stagedPackageJson } from '../src/package.ts'

const app = { name: 'Superego', id: 'superego', bundleId: 'com.githubnext.superego' }
const staged = { version: '0.12.0', description: 'Superego', appId: 'com.githubnext.superego', updateFeed: 'https://example.com/update.json' }

describe('stagedPackageJson', () => {
  it('carries the update feed on macOS, and no desktop name', () => {
    const pkg = stagedPackageJson('darwin', app, staged)
    expect(pkg.updateFeed).toBe('https://example.com/update.json')
    expect(pkg).not.toHaveProperty('desktopName')
  })

  it('carries the update feed on Linux too, and names the desktop entry by the bundle id', () => {
    const pkg = stagedPackageJson('linux', app, { ...staged, updateFeed: 'https://example.com/releases/latest/download/' })
    expect(pkg.updateFeed).toBe('https://example.com/releases/latest/download/')
    expect(pkg.desktopName).toBe('com.githubnext.superego.desktop')
  })

  it('carries no update feed unless given one', () => {
    expect(stagedPackageJson('linux', app, { ...staged, updateFeed: undefined })).not.toHaveProperty('updateFeed')
  })
})

describe('builderTarget', () => {
  it('builds for this machine\'s architecture on Linux', () => {
    expect(builderTarget('linux', 'x64')).toEqual(['--linux', '--x64'])
    expect(builderTarget('linux', 'arm64')).toEqual(['--linux', '--arm64'])
    expect(() => builderTarget('linux', 'ia32')).toThrow(/x64 or arm64/)
    expect(builderTarget('darwin', 'arm64')).toEqual(['--mac'])
  })
})

it('names Linux artifacts by architecture, and the tar.gz by version too: an update replaces the AppImage under its name', () => {
  expect(linuxArtifactName(app, '0.12.0', 'arm64', 'AppImage')).toBe('Superego-linux-arm64.AppImage')
  expect(linuxArtifactName(app, '0.12.0', 'x64', 'tar.gz')).toBe('Superego-0.12.0-linux-x64.tar.gz')
})

// The YAML parser electron-updater reads the feed with.
const require = createRequire(import.meta.url)
const { load } = createRequire(require.resolve('electron-updater'))('js-yaml') as { load(text: string): unknown }

describe('linuxUpdateFeed', () => {
  it('names the feed file as electron-updater looks for it on each architecture', () => {
    expect(linuxUpdateFeedName('x64')).toBe('latest-linux.yml')
    expect(linuxUpdateFeedName('arm64')).toBe('latest-linux-arm64.yml')
  })

  it("says the version, and the AppImage's address, hash, size and blockmap's size", () => {
    const dir = mkdtempSync(join(tmpdir(), 'linux-feed-'))
    try {
      // An AppImage as electron-builder leaves it: the blockmap (here 3 bytes) and its size appended.
      const appImage = join(dir, 'Superego-linux-x64.AppImage')
      writeFileSync(appImage, Buffer.concat([Buffer.from('squashfs…'), Buffer.from('map'), Buffer.from([0, 0, 0, 3])]))
      const url = 'https://github.com/githubnext/superego/releases/download/v0.13.0/Superego-linux-x64.AppImage'
      const feed = load(linuxUpdateFeed({ version: '0.13.0', appImage, url, date: new Date('2025-01-02T03:04:05Z') })) as Record<string, unknown>
      expect(feed).toEqual({
        version: '0.13.0',
        files: [{ url, sha512: expect.any(String), size: 18, blockMapSize: 3 }],
        path: url, sha512: (feed.files as { sha512: string }[])[0]!.sha512, releaseDate: '2025-01-02T03:04:05.000Z',
      })
      expect(Buffer.from((feed.sha512 as string), 'base64')).toHaveLength(64)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses an AppImage without a blockmap', () => {
    const dir = mkdtempSync(join(tmpdir(), 'linux-feed-'))
    try {
      writeFileSync(join(dir, 'a.AppImage'), Buffer.from([1, 2, 3, 4, 0, 0, 0, 0]))
      expect(() => linuxUpdateFeed({ version: '1.0.0', appImage: join(dir, 'a.AppImage'), url: 'a.AppImage' })).toThrow(/no blockmap/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
