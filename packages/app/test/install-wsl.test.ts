// app/scripts/windows/install-wsl.ps1, the Windows installer for the AppImage in WSL: what it copies from the app
// stays the app's, and it's text Windows PowerShell 5.1 reads as `irm | iex` gives it. Its PowerShell is tested by
// install-wsl.Tests.ps1 (Pester), run here where pwsh is.
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { appImageCommand } from '@superegotools/daemon/client'
import app from '../../../app/superego.config.ts'
import { script } from '../src/main/command-line.ts'
import { UPDATE_PUBLIC_KEY } from '../src/update-key.ts'

const folder = join(import.meta.dirname, '..', '..', '..', 'app', 'scripts', 'windows')
const source = readFileSync(join(folder, 'install-wsl.ps1'), 'utf8')

describe('install-wsl.ps1', () => {
  it('installs the superego command as Settings → App & CLI → Command line does, so the app sees it installed', () => {
    const template = source.match(/<<'SUPEREGO_CLI'\n([\s\S]*?)\nSUPEREGO_CLI\n/)?.[1]
    expect(template).toBeDefined()
    const appImage = '/home/someone/Applications/Superego-linux-x64.AppImage'
    // The setup writes it with printf '%s\n', after $(...) took the heredoc's last newline.
    expect(`${template!.replaceAll('@APPIMAGE@', appImage)}\n`).toBe(script(app, appImageCommand(appImage, 'cli.js')))
  })

  it("checks the AppImage against the app's update key", () => {
    const key = source.match(/^update_key=(\S+)$/m)?.[1]
    expect(key).toBeDefined()
    expect(UPDATE_PUBLIC_KEY).toContain(`\n${key}\n`)
  })

  it('is ASCII with LF line endings: Windows PowerShell reads a file without a BOM in the ANSI code page', () => {
    expect(source).toMatch(/^[\x00-\x7F]*$/)
    expect(source).not.toContain('\r')
  })

  const pwsh = spawnSync('pwsh', ['-NoProfile', '-Command', 'exit [int](-not (Get-Module -ListAvailable Pester))']).status === 0
  it.skipIf(!pwsh)("passes its Pester tests (where pwsh and Pester are)", () => {
    execFileSync('pwsh', ['-NoProfile', '-Command', `$r = Invoke-Pester -Path '${folder}' -PassThru -Output None; if ($r.FailedCount) { $r.Failed | % { $_.ExpandedPath + ': ' + $_.ErrorRecord } ; exit 1 }`], { stdio: 'pipe' })
  }, 60_000)
})
