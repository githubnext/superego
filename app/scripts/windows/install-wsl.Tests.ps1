# Pester tests for install-wsl.ps1's pure helpers: `Invoke-Pester app/scripts/windows` (pwsh or Windows PowerShell 5.1,
# Pester 5+). The script's functions are loaded without running it.
BeforeAll {
  $path = Join-Path $PSScriptRoot 'install-wsl.ps1'
  $tokens = $null; $errors = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseFile($path, [ref]$tokens, [ref]$errors)
  if ($errors.Count) { throw "install-wsl.ps1 doesn't parse: $($errors -join '; ')" }
  foreach ($function in $ast.EndBlock.Statements | Where-Object { $_ -is [System.Management.Automation.Language.FunctionDefinitionAst] }) {
    . ([scriptblock]::Create($function.Extent.Text))
  }
  # wsl.exe's text as older versions write it: UTF-16LE, read as single bytes.
  function As-Utf16Bytes([string]$Text) { -join ($Text.ToCharArray() | ForEach-Object { "$_`0" }) }
}

Describe 'Get-WslDistroNames' {
  It 'lists the names, one a line' {
    Get-WslDistroNames "Ubuntu`r`nsuperego`r`n" | Should -Be @('Ubuntu', 'superego')
  }
  It 'reads UTF-16 output, with its byte order mark' {
    Get-WslDistroNames ([string][char]0xFEFF + (As-Utf16Bytes "Ubuntu-24.04`r`nsuperego`r`n")) | Should -Be @('Ubuntu-24.04', 'superego')
  }
  It 'is empty for nothing' {
    @(Get-WslDistroNames '').Count | Should -Be 0
  }
}

Describe 'Get-WslVersionFromText' {
  It "takes WSL's version from the first line" {
    Get-WslVersionFromText "WSL version: 2.4.13.0`nKernel version: 5.15.167.4-1`nWSLg version: 1.0.65" | Should -Be ([version]'2.4.13.0')
  }
  It 'reads it in another language, and as UTF-16' {
    Get-WslVersionFromText (As-Utf16Bytes "WSL-Version: 2.3.26.0`r`nKernelversion: 5.15.167.4-1`r`n") | Should -Be ([version]'2.3.26.0')
  }
  It 'is $null without a version (the inbox wsl.exe prints its help)' {
    Get-WslVersionFromText "Usage: wsl.exe [Argument]" | Should -BeNullOrEmpty
    Get-WslVersionFromText '' | Should -BeNullOrEmpty
  }
}

Describe 'Get-WslDistroVersion' {
  BeforeAll { $list = "  NAME            STATE           VERSION`r`n* Ubuntu          Stopped         2`r`n  superego        Running         1`r`n  my distro x     Stopped         2`r`n" }
  It "gives each distribution's WSL version, the default one too" {
    Get-WslDistroVersion $list 'Ubuntu' | Should -Be 2
    Get-WslDistroVersion (As-Utf16Bytes $list) 'superego' | Should -Be 1
  }
  It 'is $null for one not listed, and never matches the header' {
    Get-WslDistroVersion $list 'Debian' | Should -BeNullOrEmpty
    Get-WslDistroVersion $list 'NAME' | Should -BeNullOrEmpty
  }
}

Describe 'Test-Virtualization' {
  It 'is on with the firmware setting on, or a hypervisor running (which then reports the firmware as off)' {
    Test-Virtualization $false $true | Should -BeTrue
    Test-Virtualization $true $false | Should -BeTrue
    Test-Virtualization $false $false | Should -BeFalse
    Test-Virtualization $null $null | Should -BeFalse
  }
}

Describe 'ConvertTo-LinuxUserName' {
  It 'is the Windows name, as Linux takes one' {
    ConvertTo-LinuxUserName 'Mikkel' | Should -Be 'mikkel'
    ConvertTo-LinuxUserName 'John Smith' | Should -Be 'johnsmith'
    ConvertTo-LinuxUserName 'j.doe_2' | Should -Be 'jdoe_2'
    ConvertTo-LinuxUserName '2fast' | Should -Be 'fast'
    ConvertTo-LinuxUserName ('a' * 40) | Should -Be ('a' * 32)
  }
  It "is superego when nothing's left of it, or it's root" {
    ConvertTo-LinuxUserName "S$([char]0xF8)ren" | Should -Be 'sren'
    ConvertTo-LinuxUserName '???' | Should -Be 'superego'
    ConvertTo-LinuxUserName 'Root' | Should -Be 'superego'
  }
}

Describe 'ConvertTo-BashLiteral' {
  It 'quotes a value for bash, its quotes too' {
    ConvertTo-BashLiteral "it's" | Should -Be "'it'\''s'"
    ConvertTo-BashLiteral '' | Should -Be "''"
  }
}

Describe 'Get-LinuxSetupScript' {
  It 'sets the variables first, and is LF only' {
    $text = Get-LinuxSetupScript 'mikkel' 'https://example.com/dl' "/mnt/c/it's.AppImage"
    $text | Should -Match "^#!/bin/bash`nuser='mikkel'`nrelease_base='https://example.com/dl'`nappimage_source='/mnt/c/it'\\''s.AppImage'`nset -euo pipefail"
    $text | Should -Not -Match "`r"
  }
}

Describe 'Get-WslScriptArguments' {
  It 'runs the script as root, encoded, in a command with no double quote' {
    $text = Get-LinuxSetupScript 'mikkel' 'https://example.com/dl' ''
    $arguments = Get-WslScriptArguments 'superego' $text
    $arguments[0..5] | Should -Be @('-d', 'superego', '-u', 'root', '--exec', 'bash')
    $command = $arguments[7]
    $command | Should -Not -Match '"'
    $encoded = [regex]::Match($command, 'echo (\S+) \|').Groups[1].Value
    [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded)) | Should -Be $text
    # Windows' command line is at most 32767 characters.
    ($arguments -join ' ').Length | Should -BeLessThan 30000
  }
}

Describe 'ConvertTo-Ico' {
  It 'wraps the PNG in an icon directory, 256 pixels as 0' {
    $png = [byte[]](0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0, 0, 0, 0, 48, 1, 2, 3)
    $ico = ConvertTo-Ico $png
    $ico.Length | Should -Be (22 + $png.Length)
    $ico[0..5] | Should -Be @(0, 0, 1, 0, 1, 0)
    $ico[6] | Should -Be 0
    $ico[7] | Should -Be 48
    [BitConverter]::ToUInt16($ico, 12) | Should -Be 32
    [BitConverter]::ToUInt32($ico, 14) | Should -Be $png.Length
    [BitConverter]::ToUInt32($ico, 18) | Should -Be 22
    $ico[22..($ico.Length - 1)] | Should -Be $png
  }
  It 'refuses what is not a PNG' {
    { ConvertTo-Ico ([byte[]](1..30)) } | Should -Throw 'The icon is not a PNG'
  }
}

Describe 'Get-LaunchCommand' {
  It 'opens the AppImage with wslg.exe, which has no console' {
    $launch = Get-LaunchCommand 'C:\Program Files\WSL\wslg.exe' 'C:\Windows\System32\wsl.exe' 'superego' '/home/m/Applications/Superego-linux-x64.AppImage'
    $launch.Target | Should -Be 'C:\Program Files\WSL\wslg.exe'
    $launch.Arguments | Should -Be '-d superego --cd ~ -- /home/m/Applications/Superego-linux-x64.AppImage'
    $launch.WindowStyle | Should -Be 1
  }
  It 'falls back to wsl.exe, minimized' {
    $launch = Get-LaunchCommand '' 'C:\Windows\System32\wsl.exe' 'superego' '/a/b.AppImage'
    $launch.Target | Should -Be 'C:\Windows\System32\wsl.exe'
    $launch.Arguments | Should -Be '-d superego --cd ~ --exec /a/b.AppImage'
    $launch.WindowStyle | Should -Be 7
  }
}

Describe 'Get-ResumeCommand' {
  It "runs the release's script again when it was run with irm | iex" {
    Get-ResumeCommand '' @{} 'https://x/install-wsl.ps1' | Should -Be 'powershell.exe -NoProfile -ExecutionPolicy Bypass -NoExit -Command "irm https://x/install-wsl.ps1 | iex"'
  }
  It 'runs the file again, with its arguments' {
    $arguments = @{ AppImage = 'C:\a b\S.AppImage'; NoLaunch = [switch]$true; Uninstall = [switch]$false }
    Get-ResumeCommand 'C:\x\install-wsl.ps1' $arguments '' | Should -Be 'powershell.exe -NoProfile -ExecutionPolicy Bypass -NoExit -File "C:\x\install-wsl.ps1" -AppImage "C:\a b\S.AppImage" -NoLaunch'
  }
}

# The steps against a stand-in wsl.exe: a function of that name, which PowerShell runs before the program.
Describe 'Setting up WSL and the distribution' {
  BeforeAll {
    function Write-Host { }
    function Out-Host { process { } }
    $script:Did = New-Object Collections.Generic.List[string]
    function Use-Wsl([hashtable]$Answers) {
      $script:calls = New-Object Collections.Generic.List[string]
      $script:answers = $Answers
      function global:wsl.exe {
        $line = $args -join ' '
        $script:calls.Add($line)
        $answer = $script:answers[$line]
        if ($null -eq $answer) { $answer = @{ Code = 0; Output = '' } }
        $global:LASTEXITCODE = $answer.Code
        $answer.Output
      }
    }
  }
  AfterAll { Remove-Item function:global:wsl.exe -ErrorAction SilentlyContinue }

  It 'installs WSL when there is none, and stops for the restart' {
    Use-Wsl @{ '--version' = @{ Code = 1; Output = 'Usage: wsl.exe' } }
    Mock Install-Wsl { }
    Assert-Wsl | Should -BeFalse
    Should -Invoke Install-Wsl -Times 1
  }

  It 'updates a WSL too old to name a distribution' {
    $script:updated = $false
    function global:wsl.exe {
      if ($args[0] -eq '--update') { $script:updated = $true }
      $global:LASTEXITCODE = 0
      if ($script:updated) { 'WSL version: 2.6.1.0' } else { 'WSL version: 2.3.26.0' }
    }
    Assert-Wsl | Should -BeTrue
    $script:updated | Should -BeTrue
  }

  It 'reuses the distribution when it is there' {
    Use-Wsl @{ '--list --quiet' = @{ Code = 0; Output = "Ubuntu`nsuperego" }; '--list --verbose' = @{ Code = 0; Output = "  NAME STATE VERSION`n  superego Stopped 2" } }
    Mock Assert-Virtualization { }
    Install-Distro 'superego'
    $script:calls | Should -Be @('--list --quiet', '--list --verbose')
    Should -Invoke Assert-Virtualization -Times 0
  }

  It "installs Ubuntu under the distribution's name, after checking virtualization" {
    Use-Wsl @{ '--list --quiet' = @{ Code = -1; Output = 'There are no installed distributions.' }; '--list --verbose' = @{ Code = 0; Output = "  NAME STATE VERSION`n  superego Stopped 2" } }
    Mock Assert-Virtualization { }
    Install-Distro 'superego'
    $script:calls | Should -Contain '--install Ubuntu-24.04 --name superego --no-launch --web-download'
    Should -Invoke Assert-Virtualization -Times 1
  }

  It 'moves a WSL 1 distribution to WSL 2' {
    Use-Wsl @{ '--list --quiet' = @{ Code = 0; Output = 'superego' }; '--list --verbose' = @{ Code = 0; Output = "  NAME STATE VERSION`n* superego Stopped 1" } }
    Install-Distro 'superego'
    $script:calls | Should -Contain '--set-version superego 2'
  }

  It 'stops, saying why, when installing the distribution fails' {
    Use-Wsl @{ '--list --quiet' = @{ Code = 0; Output = 'Ubuntu' }; '--install Ubuntu-24.04 --name superego --no-launch --web-download' = @{ Code = 1; Output = 'HCS_E_HYPERV_NOT_INSTALLED' } }
    Mock Assert-Virtualization { }
    { Install-Distro 'superego' } | Should -Throw 'Stopped: see above.'
  }
}

Describe 'Get-ShortcutName' {
  It "is Superego, with another distribution's name after it" {
    Get-ShortcutName 'superego' | Should -Be 'Superego'
    Get-ShortcutName 'sgtest' | Should -Be 'Superego (sgtest)'
  }
}
