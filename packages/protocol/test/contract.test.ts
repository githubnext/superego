// The extension contract: versions and ranges, what an extension's declaration says the host must be, and how a client
// asks a machine about an extension.
import { describe, expect, it } from 'vitest'
import { clipAnswer, compareVersion, contractProblem, EXTENSION_API, extensionVersion, offers, PANE_ANSWER_CHARS, PANE_REFUSAL_CHARS, parseVersion, revOf, satisfies, validRange } from '../src/index.ts'

describe('versions and ranges', () => {
  it('reads major.minor.patch and nothing looser', () => {
    expect(parseVersion('1.2.3')).toEqual([1, 2, 3])
    for (const bad of ['1.2', 'v1.2.3', '1.2.3-beta', '01.2.3', '']) expect(parseVersion(bad), bad).toBeUndefined()
    expect(compareVersion('1.10.0', '1.9.9')).toBeGreaterThan(0)
    expect(compareVersion('not', '0.0.0')).toBe(0)
  })

  it('takes the ranges package managers do', () => {
    const cases: [string, string, boolean][] = [
      ['1.0.0', '^1', true], ['1.9.0', '^1', true], ['2.0.0', '^1', false], ['0.9.0', '^1', false],
      ['1.2.0', '^1.2', true], ['1.1.9', '^1.2', false], ['1.9.0', '^1.2', true],
      ['0.2.5', '^0.2', true], ['0.3.0', '^0.2', false], ['0.0.3', '^0.0.3', true], ['0.0.4', '^0.0.3', false],
      ['1.2.9', '~1.2', true], ['1.3.0', '~1.2', false], ['1.2.3', '~1.2.3', true], ['1.9.0', '~1', true],
      ['1.2.0', '>=1.2', true], ['1.1.0', '>=1.2', false], ['1.9.9', '<2', true], ['2.0.0', '<2', false],
      ['0.0.0', '<2', true], ['1.3.0', '>1.2', true], ['1.2.5', '>1.2', false], ['1.2.5', '<=1.2', true],
      ['1.2.7', '1.2', true], ['1.3.0', '1.2', false], ['1.2.3', '1.2.3', true], ['1.2.3', '=1.2.4', false],
      ['5.0.0', '*', true], ['1.5.0', '>=1 <3', true], ['3.0.0', '>=1 <3', false], ['2.1.0', '^1 || ^2', true],
    ]
    for (const [version, range, expected] of cases) expect(satisfies(version, range), `${version} in ${range}`).toBe(expected)
    for (const bad of ['', '^', 'one', '^1.x', '>=1 ||', '1.2.3.4']) expect(validRange(bad), bad).toBe(false)
  })
})

describe("an extension's declaration", () => {
  it('needs a host in its api range, and says which side to update', () => {
    expect(EXTENSION_API).toBe('5.108.0')
    expect(contractProblem({ name: 'x', version: '1.0.0', api: '^5' })).toBeUndefined()
    expect(contractProblem({ name: 'x' })).toBeUndefined()
    expect(contractProblem({ name: 'x', api: '^6' })).toBe('Extension x needs extension API ^6, and this Superego has 5.108.0: update Superego')
    expect(contractProblem({ name: 'x', api: '^5.109' })).toMatch(/update Superego$/)
    expect(contractProblem({ name: 'x', api: '^2' })).toBe('Extension x needs extension API ^2, and this Superego has 5.108.0: update the extension')
    expect(contractProblem({ name: 'x', version: '1.0' })).toMatch(/version "1.0" isn't major.minor.patch/)
    expect(contractProblem({ name: 'x', api: 'latest' })).toMatch(/isn't a version range/)
    // A pane kind described as an object, which an older host drops unsaid, asks for one that reads it.
    const kinds = { board: { about: 'a board', shares: ['id'] }, plain: 'words' }
    expect(contractProblem({ name: 'x', api: '^5.92', panes: kinds })).toBeUndefined()
    expect(contractProblem({ name: 'x', api: '^5', panes: { plain: 'words' } })).toBeUndefined()
    expect(contractProblem({ name: 'x', api: '^5.80', panes: kinds })).toBe('Extension x describes pane kind board as an object, which needs extension API ^5.92: ask for it in its api')
    expect(contractProblem({ name: 'x', panes: kinds })).toMatch(/needs extension API \^5.92/)
    // One with a key, read or acts asks for a host that does them.
    const acting = { board: { about: 'a board', key: ['id'], acts: { reveal: { about: 'show a card' } } } }
    expect(contractProblem({ name: 'x', api: '^5.93', panes: acting })).toBeUndefined()
    expect(contractProblem({ name: 'x', api: '^5.92', panes: acting })).toBe('Extension x gives pane kind board a key, read or acts, which need extension API ^5.93: ask for it in its api')
    expect(contractProblem({ name: 'x', api: '^5.92', panes: { board: { about: 'a board', read: 'where it is' } } })).toMatch(/\^5.93/)
    // What it has instead (5.94).
    const instead = { board: { about: 'a board', instead: 'board_read reads it' } }
    expect(contractProblem({ name: 'x', api: '^5.94', panes: instead })).toBeUndefined()
    expect(contractProblem({ name: 'x', api: '^5.93', panes: instead })).toBe('Extension x says what pane kind board has instead, which needs extension API ^5.94: ask for it in its api')
    // One that says where it resumes asks for a host that keeps it.
    const resuming = { board: { about: 'a board', resume: { about: 'the card it was on' } } }
    expect(contractProblem({ name: 'x', api: '^5.95', panes: resuming })).toBeUndefined()
    expect(contractProblem({ name: 'x', api: '^5.94', panes: resuming })).toBe('Extension x says where pane kind board resumes, which needs extension API ^5.95: ask for it in its api')
    // One that's quiet asks for a host that keeps it out of <panes_open>.
    const quiet = { board: { about: 'a board', quiet: true } }
    expect(contractProblem({ name: 'x', api: '^5.100', panes: quiet })).toBeUndefined()
    expect(contractProblem({ name: 'x', api: '^5.99', panes: quiet })).toBe('Extension x says pane kind board is quiet, which needs extension API ^5.100: ask for it in its api')
  })

  it('says a version of a text the same way each time, and another for another', () => {
    expect(revOf('a\nb')).toBe(revOf('a\nb'))
    expect(revOf('a\nb')).not.toBe(revOf('a\nc'))
    expect(revOf('')).toMatch(/^[0-9a-z]+$/)
  })

  it("cuts a pane's long answer short to what a machine takes, and says so", () => {
    const long = clipAnswer({ ok: true, text: 'x'.repeat(30_000), rev: 'r' })
    expect(long.ok && long.text.length).toBe(PANE_ANSWER_CHARS)
    expect(long.ok && long.text.endsWith('\n… (cut short)')).toBe(true)
    expect(clipAnswer({ ok: true, text: 'short' })).toEqual({ ok: true, text: 'short' })
    const refused = clipAnswer({ ok: false, refused: 'invalid', message: 'y'.repeat(5_000) })
    expect(!refused.ok && refused.message.length).toBe(PANE_REFUSAL_CHARS)
  })
})

describe('asking a machine about an extension', () => {
  const now = { features: ['soon'], extensions: [{ name: 'git', version: '1.3.0' }, { name: 'mine' }] }
  it('by presence', () => {
    expect(offers(now, 'soon')).toBe(true)
    expect(offers(now, 'later')).toBe(false)
    expect(offers(now, 'ext:git')).toBe(true)
    expect(offers(now, 'ext:files')).toBe(false)
    expect(offers(undefined, 'ext:git')).toBe(false)
  })
  it('by version', () => {
    expect(offers(now, 'ext:git@^1.2')).toBe(true)
    expect(offers(now, 'ext:git@^1.4')).toBe(false)
    expect(offers(now, 'ext:git@^2')).toBe(false)
    expect(extensionVersion(now, 'git')).toBe('1.3.0')
    // One that says no version counts as 0.0.0.
    expect(extensionVersion(now, 'mine')).toBe('0.0.0')
    expect(offers(now, 'ext:mine@^1')).toBe(false)
    expect(offers(now, 'ext:mine@<2')).toBe(true)
  })
  it("by what's on: one switched off isn't there at any version", () => {
    const off = { features: [], extensions: [] }
    expect(offers(off, 'ext:git')).toBe(false)
    expect(offers(off, 'ext:git@^1')).toBe(false)
    expect(extensionVersion(off, 'git')).toBeUndefined()
  })
})
