// Windows' display scale under WSLg: read from Windows as the app starts, so it draws at it; nothing elsewhere.
import { describe, expect, it } from 'vitest'
import { wslgScale, type WslgIO } from '../src/main/wslg.ts'

const answer = (dpi: string) => `\r\nHKEY_CURRENT_USER\\Control Panel\\Desktop\\WindowMetrics\r\n    AppliedDPI    REG_DWORD    ${dpi}\r\n\r\n`
const wslg = (run: WslgIO['run']): WslgIO => ({ env: { WSL_DISTRO_NAME: 'Ubuntu' }, exists: (path) => path === '/mnt/wslg', run })

describe('wslgScale', () => {
  it("is Windows' scale under WSLg: 150% and 125% as Windows applies them", () => {
    const asked: string[][] = []
    expect(wslgScale(wslg((program, args) => { asked.push([program, ...args]); return answer('0x90') }))).toBe(1.5)
    expect(asked).toEqual([['reg.exe', 'query', 'HKCU\\Control Panel\\Desktop\\WindowMetrics', '/v', 'AppliedDPI']])
    expect(wslgScale(wslg(() => answer('0x78')))).toBe(1.25)
  })

  it('is none at 100%', () => {
    expect(wslgScale(wslg(() => answer('0x60')))).toBeUndefined()
  })

  it('is none outside WSLg, without asking Windows: Linux, WSL without WSLg', () => {
    const run = () => { throw new Error('asked') }
    expect(wslgScale({ env: {}, exists: () => true, run })).toBeUndefined()
    expect(wslgScale({ env: { WSL_DISTRO_NAME: 'Ubuntu' }, exists: () => false, run })).toBeUndefined()
  })

  it("is none when WSL can't run Windows programs", () => {
    expect(wslgScale(wslg(() => { throw new Error('spawn reg.exe ENOENT') }))).toBeUndefined()
  })

  it('says so when Windows answers what it can\'t read', () => {
    expect(() => wslgScale(wslg(() => 'ERROR: The system was unable to find the specified registry key or value.'))).toThrow(/reg.exe said/)
  })
})
