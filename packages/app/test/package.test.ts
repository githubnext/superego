import { describe, expect, it } from 'vitest'
import { builderTarget, linuxArtifactName, stagedPackageJson } from '../src/package.ts'

const app = { name: 'Superego', id: 'superego', bundleId: 'com.githubnext.superego' }
const staged = { version: '0.12.0', description: 'Superego', appId: 'com.githubnext.superego', updateFeed: 'https://example.com/update.json' }

describe('stagedPackageJson', () => {
  it('carries the update feed on macOS, and no desktop name', () => {
    const pkg = stagedPackageJson('darwin', app, staged)
    expect(pkg.updateFeed).toBe('https://example.com/update.json')
    expect(pkg).not.toHaveProperty('desktopName')
  })

  it('never carries an update feed on Linux, and names the desktop entry by the bundle id', () => {
    const pkg = stagedPackageJson('linux', app, staged)
    expect(pkg).not.toHaveProperty('updateFeed')
    expect(pkg.desktopName).toBe('com.githubnext.superego.desktop')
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

it('names Linux artifacts by version and architecture', () => {
  expect(linuxArtifactName(app, '0.12.0', 'arm64', 'AppImage')).toBe('Superego-0.12.0-linux-arm64.AppImage')
})
