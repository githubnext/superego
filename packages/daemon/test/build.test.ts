// Which build a bundle is: as written in when it was built, or, where that's missing, hashed from the bundle itself
// (said on the console), the same either way.
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readBuild, readBundledBuild, writeBuild } from '../src/build.ts'

let dir: string | undefined
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; vi.restoreAllMocks() })

it('reads a bundle whose build.txt is missing by hashing it, as writeBuild would, and says so', async () => {
  dir = mkdtempSync(join(tmpdir(), 'superego-build-'))
  const main = join(dir, 'out', 'main')
  mkdirSync(main, { recursive: true })
  writeFileSync(join(main, 'daemon.js'), 'console.log("daemon")')
  writeFileSync(join(main, 'chunk-abc.js'), 'export const x = 1')
  writeFileSync(join(main, 'main.js'), 'the window')
  writeBuild(main)
  const written = await readBundledBuild(main)
  expect(written).toMatch(/^[0-9a-f]{12}$/)
  expect(readBuild(main)).toBe(written)

  unlinkSync(join(main, 'build.txt'))
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await readBundledBuild(main)).toBe(written)
  expect(readBuild(main)).toBe(written)
  expect(said).toHaveBeenCalledWith(expect.stringMatching(/build\.txt is missing, so the build was hashed instead/))
  // Hashed once, for the app's looks every few seconds.
  said.mockClear()
  expect(await readBundledBuild(main)).toBe(written)
  expect(said).not.toHaveBeenCalled()
})
