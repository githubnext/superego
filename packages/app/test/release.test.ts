// What `pnpm release` publishes where: one repository for every URL, and the Linux feed only after its packages.
import { describe, expect, it } from 'vitest'
import { linuxUploads, releaseRepo, releaseUrls } from '../src/release.ts'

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
      packages: ['/dist/Superego-linux-x64.AppImage', '/dist/Superego-0.3.0-linux-x64.tar.gz'], feed: '/dist/latest-linux.yml',
    })
    expect(uploads).toEqual([
      ['release', 'upload', 'v0.3.0', '/dist/Superego-linux-x64.AppImage', '/dist/Superego-0.3.0-linux-x64.tar.gz', '--clobber', '--repo', 'githubnext/superego'],
      ['release', 'upload', 'v0.3.0', '/dist/latest-linux.yml', '--clobber', '--repo', 'githubnext/superego'],
    ])
    expect(uploads[0]!.some((arg) => arg.endsWith('.yml'))).toBe(false)
  })
})
