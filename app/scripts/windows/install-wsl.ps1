<#
Superego on Windows, in WSL: the Linux app in a WSL distribution of its own, its windows on the Windows desktop
(WSLg). Run it again to update or repair; -Uninstall removes it. See docs/getting-started.md.

  irm https://github.com/githubnext/superego/releases/latest/download/install-wsl.ps1 | iex
  & ([scriptblock]::Create((irm https://github.com/githubnext/superego/releases/latest/download/install-wsl.ps1))) -Uninstall

What it does, each step skipped when already done:
  1. Checks Windows (10 21H2 or later), then WSL: installs it if it's missing (a restart, after which this carries on by
     itself), and checks virtualization is on in the firmware, which WSL 2 needs.
  2. A WSL distribution named superego (Ubuntu 24.04), with a Linux user named after the Windows one.
  3. In it: FUSE, fonts, xdg-utils and the libraries Electron needs; the newest release's AppImage in ~/Applications
     (checked against the release's SHA-512 and Superego's signing key), where the app updates it in place; the
     `superego` command in ~/.local/bin, as Settings -> Command line installs it.
  4. A Start menu shortcut that opens it with wslg.exe (no console window).

Plain ASCII and Windows PowerShell 5.1: what `irm | iex` runs on a stock Windows. Tests: install-wsl.Tests.ps1 (Pester)
and packages/app/test/install-wsl.test.ts.
#>
param(
  # Remove the distribution (everything in it) and the shortcut, after asking.
  [switch]$Uninstall,
  # The WSL distribution's name.
  [string]$Distro = 'superego',
  # An AppImage to install instead of the newest release's: a Windows path or a URL. Not checked against a signature.
  [string]$AppImage = '',
  # Don't open Superego at the end.
  [switch]$NoLaunch
)

# --- Pure helpers (tested in install-wsl.Tests.ps1) --------------------------------------------------------------------

# Where the script and the release's files are.
function Get-ReleaseBase { 'https://github.com/githubnext/superego/releases/latest/download' }

# wsl.exe's text, which older versions write as UTF-16 whatever WSL_UTF8 says: read as bytes, it has a NUL after each
# character.
function ConvertFrom-WslText([string]$Text) {
  if ($null -eq $Text) { return '' }
  ($Text -replace "`0", '') -replace "^\uFEFF", ''
}

# The distributions `wsl.exe --list --quiet` names.
function Get-WslDistroNames([string]$Text) {
  @((ConvertFrom-WslText $Text) -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' })
}

# WSL's version from `wsl.exe --version` (its first line, "WSL version: 2.4.13.0", in the system's language), or $null.
function Get-WslVersionFromText([string]$Text) {
  $lines = @((ConvertFrom-WslText $Text) -split "`r?`n" | Where-Object { $_.Trim() -ne '' })
  if ($lines.Count -eq 0) { return $null }
  $match = [regex]::Match($lines[0], '\d+\.\d+\.\d+(\.\d+)?')
  if ($match.Success) { [version]$match.Value } else { $null }
}

# The WSL version (1 or 2) `wsl.exe --list --verbose` gives the distribution, or $null if it isn't listed.
function Get-WslDistroVersion([string]$Text, [string]$Name) {
  foreach ($line in ((ConvertFrom-WslText $Text) -split "`r?`n")) {
    $fields = @(($line -replace '^\s*\*?\s*', '').Trim() -split '\s+')
    if ($fields.Count -ge 3 -and $fields[0] -eq $Name -and $fields[-1] -match '^\d+$') { return [int]$fields[-1] }
  }
  $null
}

# Whether the CPU's virtualization is on. With a hypervisor already running (Hyper-V, WSL 2), Windows reports the
# firmware's as off: the hypervisor has it.
function Test-Virtualization($HypervisorPresent, $FirmwareEnabled) {
  [bool]$HypervisorPresent -or [bool]$FirmwareEnabled
}

# A Linux user name from the Windows one: lower case, letters, digits, _ and -, starting with a letter or _.
function ConvertTo-LinuxUserName([string]$Name) {
  $clean = ($Name.ToLowerInvariant() -replace '[^a-z0-9_-]', '') -replace '^[0-9-]+', ''
  if ($clean.Length -gt 32) { $clean = $clean.Substring(0, 32) }
  if ($clean -eq '' -or $clean -eq 'root') { 'superego' } else { $clean }
}

# A value as a bash word, quoted.
function ConvertTo-BashLiteral([string]$Value) {
  "'" + ($Value -replace "'", "'\''") + "'"
}

# The setup run as root in the distribution: the variables it needs, then the script below. LF only: bash reads a CR
# as part of a word.
function Get-LinuxSetupScript([string]$User, [string]$ReleaseBase, [string]$AppImageSource) {
  $vars = @(
    "user=$(ConvertTo-BashLiteral $User)"
    "release_base=$(ConvertTo-BashLiteral $ReleaseBase)"
    "appimage_source=$(ConvertTo-BashLiteral $AppImageSource)"
  ) -join "`n"
  ("#!/bin/bash`n" + $vars + "`n" + (Get-LinuxSetup)) -replace "`r`n", "`n"
}

# wsl.exe's arguments that run `$Script` with bash as root in the distribution. The script goes base64-encoded, and
# the command has no double quote: Windows PowerShell passes one to a program unescaped.
function Get-WslScriptArguments([string]$Distro, [string]$Script) {
  $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($Script))
  @('-d', $Distro, '-u', 'root', '--exec', 'bash', '-c', ('f=$(mktemp) && echo ' + $encoded + ' | base64 -d > $f && bash $f; s=$?; rm -f $f; exit $s'))
}

# An .ico holding one PNG (Windows Vista and later read them): what a shortcut's icon must be.
function ConvertTo-Ico([byte[]]$Png) {
  if ($Png.Length -lt 24 -or $Png[1] -ne 0x50 -or $Png[2] -ne 0x4E -or $Png[3] -ne 0x47) { throw 'The icon is not a PNG' }
  $width = ([int]$Png[16] -shl 24) -bor ([int]$Png[17] -shl 16) -bor ([int]$Png[18] -shl 8) -bor [int]$Png[19]
  $height = ([int]$Png[20] -shl 24) -bor ([int]$Png[21] -shl 16) -bor ([int]$Png[22] -shl 8) -bor [int]$Png[23]
  $stream = New-Object IO.MemoryStream
  $out = New-Object IO.BinaryWriter($stream)
  $out.Write([uint16]0); $out.Write([uint16]1); $out.Write([uint16]1)
  # 256 is written as 0.
  $out.Write([byte]($width % 256)); $out.Write([byte]($height % 256)); $out.Write([byte]0); $out.Write([byte]0)
  $out.Write([uint16]1); $out.Write([uint16]32); $out.Write([uint32]$Png.Length); $out.Write([uint32]22)
  $out.Write($Png)
  $out.Flush()
  , $stream.ToArray()
}

# The Start menu entry's name: Superego, and the distribution's name too for another than superego.
function Get-ShortcutName([string]$Distro) {
  if ($Distro -eq 'superego') { 'Superego' } else { "Superego ($Distro)" }
}

# What the shortcut runs: wslg.exe, which has no console window, or wsl.exe (a console, minimized) where there's none.
function Get-LaunchCommand([string]$Wslg, [string]$Wsl, [string]$Distro, [string]$AppImagePath) {
  if ($Wslg) { @{ Target = $Wslg; Arguments = "-d $Distro --cd ~ -- $AppImagePath"; WindowStyle = 1 } }
  else { @{ Target = $Wsl; Arguments = "-d $Distro --cd ~ --exec $AppImagePath"; WindowStyle = 7 } }
}

# The command that runs this again after a restart: the file it was run from, with its arguments, or the release's.
function Get-ResumeCommand([string]$ScriptPath, [hashtable]$Arguments, [string]$Url) {
  $prefix = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -NoExit'
  if (-not $ScriptPath) { return "$prefix -Command `"irm $Url | iex`"" }
  $parts = @("$prefix -File `"$ScriptPath`"")
  foreach ($key in ($Arguments.Keys | Sort-Object)) {
    $value = $Arguments[$key]
    if ($value -is [switch] -or $value -is [bool]) { if ($value) { $parts += "-$key" } }
    else { $parts += "-$key `"$value`"" }
  }
  $parts -join ' '
}

# --- Windows side ------------------------------------------------------------------------------------------------------

function Write-Step([string]$Text) { Write-Host ''; Write-Host "==> $Text" -ForegroundColor Cyan }
function Write-Done([string]$Text) { Write-Host "    $Text" }
function Stop-Install([string]$Text) {
  Write-Host ''
  Write-Host $Text -ForegroundColor Yellow
  throw 'Stopped: see above.'
}

$script:Did = New-Object Collections.Generic.List[string]

# wsl.exe with `$Arguments`: its output (text) and exit code. Never throws for an exit code; the caller decides.
function Invoke-Wsl([string[]]$Arguments) {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $output = & wsl.exe @Arguments 2>&1 | ForEach-Object { "$_" }
    @{ Output = (ConvertFrom-WslText ($output -join "`n")).Trim(); Code = $LASTEXITCODE }
  } catch {
    @{ Output = $_.Exception.Message; Code = -1 }
  } finally {
    $ErrorActionPreference = $previous
  }
}

function Get-WslVersion {
  if (-not (Get-Command wsl.exe -ErrorAction SilentlyContinue)) { return $null }
  $result = Invoke-Wsl @('--version')
  if ($result.Code -ne 0) { return $null }
  Get-WslVersionFromText $result.Output
}

function Get-StartMenuShortcut([string]$Distro) { Join-Path ([Environment]::GetFolderPath('Programs')) "$(Get-ShortcutName $Distro).lnk" }
function Get-DataFolder { Join-Path $env:LOCALAPPDATA 'Superego' }
function Get-IconPath([string]$Distro) { Join-Path (Get-DataFolder) "$Distro.ico" }
$script:RunOnceKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce'
$script:RunOnceName = 'SuperegoInstall'

function Assert-Windows {
  if ($env:OS -ne 'Windows_NT') { Stop-Install 'This installs Superego on Windows. On Linux or macOS, see docs/getting-started.md.' }
  $build = [Environment]::OSVersion.Version.Build
  if ($build -lt 19044) {
    Stop-Install "Superego in WSL needs Windows 11, or Windows 10 version 21H2 or later (this is build $build). Update Windows in Settings -> Windows Update, then run this again."
  }
  if (-not [Environment]::Is64BitOperatingSystem) { Stop-Install 'Superego needs 64-bit Windows.' }
}

function Assert-Virtualization {
  try {
    $present = (Get-CimInstance Win32_ComputerSystem).HypervisorPresent
    $firmware = @(Get-CimInstance Win32_Processor | ForEach-Object { $_.VirtualizationFirmwareEnabled }) -contains $true
  } catch {
    Write-Done "Couldn't ask Windows whether virtualization is on ($($_.Exception.Message)); trying anyway."
    return
  }
  if (Test-Virtualization $present $firmware) { Write-Done 'Virtualization is on.'; return }
  Stop-Install @'
Virtualization is turned off in this PC's firmware (BIOS/UEFI), and WSL 2 needs it. To turn it on:

  1. Restart the PC and open its firmware settings: press the key shown as it starts (often Del, F2 or F10), or in
     Windows: Settings -> System -> Recovery -> Advanced startup -> Restart now, then
     Troubleshoot -> Advanced options -> UEFI Firmware Settings.
  2. Find the setting: "SVM Mode" (AMD) or "Intel Virtualization Technology" / "VT-x" (Intel), often under
     Advanced, CPU Configuration or Overclocking. Set it to Enabled.
  3. Save and exit (often F10), let Windows start, and run this again.

Some games' anti-cheat and some drivers behave differently with a hypervisor on.
'@
}

function Install-Wsl {
  Write-Step 'Installing WSL'
  Assert-Virtualization
  Write-Done 'Running wsl.exe --install --no-distribution (Windows may ask for permission)...'
  & wsl.exe --install --no-distribution | Out-Host
  $code = $LASTEXITCODE
  if ($code -ne 0 -and $code -ne 3010) {
    Stop-Install "Installing WSL failed (wsl.exe exit code $code). Open PowerShell as administrator (right-click Start -> Terminal (Admin)) and run this again."
  }
  $resume = Get-ResumeCommand $PSCommandPath $PSBoundParametersAtStart "$(Get-ReleaseBase)/install-wsl.ps1"
  New-Item -Path $script:RunOnceKey -Force | Out-Null
  Set-ItemProperty -Path $script:RunOnceKey -Name $script:RunOnceName -Value $resume
  Write-Host ''
  Write-Host 'WSL is installed. Restart Windows to finish it: after you sign in again, this installer opens and carries on by itself.' -ForegroundColor Green
  Write-Host "If it doesn't, run the same command again."
}

# Whether WSL is ready: if it isn't, it's installed, and Windows must restart before this carries on.
function Assert-Wsl {
  Write-Step 'Checking WSL'
  $version = Get-WslVersion
  if (-not $version) { Install-Wsl; return $false }
  # `wsl --install --name` came with WSL 2.4.4.
  if ($version -lt [version]'2.4.4') {
    Write-Done "WSL $version is older than this needs: updating it (wsl.exe --update)..."
    & wsl.exe --update | Out-Host
    $version = Get-WslVersion
    if (-not $version -or $version -lt [version]'2.4.4') { Stop-Install "WSL is still $version after updating. Update it from the Microsoft Store (search for WSL), then run this again." }
    $script:Did.Add("Updated WSL to $version")
  }
  Write-Done "WSL $version"
  $true
}

function Install-Distro([string]$Name) {
  Write-Step "Setting up the WSL distribution '$Name'"
  $list = Invoke-Wsl @('--list', '--quiet')
  # With no distribution yet, wsl.exe --list fails: none.
  $names = if ($list.Code -eq 0) { Get-WslDistroNames $list.Output } else { @() }
  if ($names -contains $Name) {
    Write-Done "Using the existing '$Name'."
  } else {
    Assert-Virtualization
    Write-Done "Installing Ubuntu 24.04 as '$Name' (a download of about 350 MB)..."
    & wsl.exe --install Ubuntu-24.04 --name $Name --no-launch --web-download | Out-Host
    if ($LASTEXITCODE -ne 0) {
      Stop-Install "Installing Ubuntu as '$Name' failed (wsl.exe exit code $LASTEXITCODE): see above. If it says the Virtual Machine Platform is missing: run wsl.exe --install --no-distribution, restart Windows, and run this again."
    }
    $script:Did.Add("Installed the WSL distribution '$Name' (Ubuntu 24.04)")
  }
  $verbose = Invoke-Wsl @('--list', '--verbose')
  if ((Get-WslDistroVersion $verbose.Output $Name) -eq 1) {
    Write-Done "'$Name' runs on WSL 1, which has no WSLg: converting it to WSL 2 (a few minutes)..."
    & wsl.exe --set-version $Name 2 | Out-Host
    if ($LASTEXITCODE -ne 0) { Stop-Install "Converting '$Name' to WSL 2 failed: see above." }
    $script:Did.Add("Converted '$Name' to WSL 2")
  }
}

# Run the setup in the distribution, its output passed through. Lines starting `@@` are for this script, not the user.
function Invoke-LinuxSetup([string]$Name, [string]$User, [string]$Source) {
  Write-Step "Installing Superego in '$Name'"
  $text = Get-LinuxSetupScript $User (Get-ReleaseBase) $Source
  $result = @{}
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & wsl.exe @(Get-WslScriptArguments $Name $text) 2>&1 | ForEach-Object {
      $line = ConvertFrom-WslText "$_"
      if ($line -match '^@@(\w+)=(.*)$') { $result[$matches[1]] = $matches[2] }
      elseif ($line -match '^@@did (.*)$') { $script:Did.Add($matches[1]) }
      else { Write-Host "    $line" }
    }
    $code = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $previous
  }
  if ($code -ne 0) { Stop-Install "Setting up Superego in '$Name' failed (exit code $code): see above. Run this again to retry." }
  $result
}

function Install-Shortcut([string]$Name, [string]$AppImagePath, [string]$IconPng) {
  Write-Step 'Adding Superego to the Start menu'
  New-Item -ItemType Directory -Force -Path (Get-DataFolder) | Out-Null
  $icon = Get-IconPath $Name
  $png = Invoke-Wsl @('-d', $Name, '--exec', 'base64', '-w0', $IconPng)
  if ($png.Code -eq 0) {
    [IO.File]::WriteAllBytes($icon, (ConvertTo-Ico ([Convert]::FromBase64String($png.Output))))
  } else {
    Write-Done "No icon for the shortcut ($($png.Output))."
  }
  $wslg = Join-Path $env:ProgramFiles 'WSL\wslg.exe'
  if (-not (Test-Path $wslg)) {
    $found = Get-Command wslg.exe -ErrorAction SilentlyContinue
    $wslg = if ($found) { $found.Source } else { '' }
  }
  $wsl = (Get-Command wsl.exe).Source
  $launch = Get-LaunchCommand $wslg $wsl $Name $AppImagePath
  if (-not $wslg) { Write-Done 'No wslg.exe (WSL is older than the Store version): the shortcut opens a minimized console beside the app.' }
  $path = Get-StartMenuShortcut $Name
  $existed = Test-Path $path
  $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($path)
  $changed = -not $existed -or $shortcut.TargetPath -ne $launch.Target -or $shortcut.Arguments -ne $launch.Arguments
  $shortcut.TargetPath = $launch.Target
  $shortcut.Arguments = $launch.Arguments
  $shortcut.WindowStyle = $launch.WindowStyle
  $shortcut.Description = 'Superego, in WSL'
  if (Test-Path $icon) { $shortcut.IconLocation = "$icon,0" }
  $shortcut.Save()
  Write-Done "Start menu -> $(Get-ShortcutName $Name) ($path)"
  if ($changed) { $script:Did.Add('Added Superego to the Start menu') }
  $launch
}

function Install-Superego {
  Assert-Windows
  if (-not (Assert-Wsl)) { return }
  # Carrying on after the restart Install-Wsl asked for: done with it.
  Remove-ItemProperty -Path $script:RunOnceKey -Name $script:RunOnceName -ErrorAction SilentlyContinue
  Install-Distro $Distro

  $source = $AppImage
  if ($source -and $source -notmatch '^https?://') {
    if (-not (Test-Path -LiteralPath $source)) { Stop-Install "No AppImage at $source." }
    $full = (Resolve-Path -LiteralPath $source).Path
    $converted = Invoke-Wsl @('-d', $Distro, '--exec', 'wslpath', '-u', $full)
    if ($converted.Code -ne 0) { Stop-Install "Couldn't find $full from WSL: $($converted.Output)" }
    $source = $converted.Output
  }
  $setup = Invoke-LinuxSetup $Distro (ConvertTo-LinuxUserName $env:USERNAME) $source
  foreach ($key in 'appimage', 'icon', 'user', 'version') {
    if (-not $setup.ContainsKey($key)) { Stop-Install "The setup in '$Distro' didn't say where it put Superego ($key): see above." }
  }
  if ($setup.ContainsKey('restart')) {
    # /etc/wsl.conf changed (the default user, systemd): it takes effect as the distribution starts again.
    Write-Done "Restarting '$Distro' for its new settings..."
    & wsl.exe --terminate $Distro | Out-Null
  }
  $launch = Install-Shortcut $Distro $setup.appimage $setup.icon

  Write-Host ''
  Write-Host "Superego $($setup.version) is installed in WSL ('$Distro', user $($setup.user))." -ForegroundColor Green
  foreach ($line in $script:Did) { Write-Host "  - $line" }
  Write-Host ''
  Write-Host "Open it from the Start menu ($(Get-ShortcutName $Distro)). It updates itself; run this again to repair it."
  Write-Host "A terminal in it: wsl -d $Distro. The superego command is there, in ~/.local/bin."
  Write-Host "Keep your projects in WSL (\\wsl.localhost\$Distro\home\$($setup.user)): folders on C: are slow from Linux."
  if (-not $NoLaunch) {
    Write-Host ''
    Write-Host 'Opening Superego...'
    $style = if ($launch.WindowStyle -eq 7) { 'Minimized' } else { 'Normal' }
    Start-Process -FilePath $launch.Target -ArgumentList $launch.Arguments -WindowStyle $style
  }
}

function Uninstall-Superego {
  Assert-Windows
  $list = if (Get-Command wsl.exe -ErrorAction SilentlyContinue) { Invoke-Wsl @('--list', '--quiet') } else { @{ Code = 1; Output = '' } }
  $exists = $list.Code -eq 0 -and ((Get-WslDistroNames $list.Output) -contains $Distro)
  $shortcut = Get-StartMenuShortcut $Distro
  $icon = Get-IconPath $Distro
  Write-Host 'This removes:'
  if ($exists) {
    Write-Host "  - The WSL distribution '$Distro', with EVERYTHING in it: Superego, its data (~/.superego: threads, settings),"
    Write-Host '    and any projects or files you keep there. This cannot be undone.'
  }
  if (Test-Path $shortcut) { Write-Host "  - The Start menu shortcut ($shortcut)" }
  if (Test-Path $icon) { Write-Host "  - Its icon ($icon)" }
  Write-Host 'WSL itself and your other distributions stay.'
  $answer = Read-Host "Type 'remove' to remove them"
  if ($answer -ne 'remove') { Write-Host 'Nothing removed.'; return }
  if ($exists) {
    & wsl.exe --terminate $Distro | Out-Null
    & wsl.exe --unregister $Distro | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "wsl.exe --unregister $Distro failed: see above." }
    Write-Done "Removed the WSL distribution '$Distro'."
  }
  if (Test-Path $shortcut) { Remove-Item -Force $shortcut; Write-Done 'Removed the Start menu shortcut.' }
  if (Test-Path $icon) { Remove-Item -Force $icon; Write-Done 'Removed its icon.' }
  if ((Test-Path (Get-DataFolder)) -and -not (Get-ChildItem (Get-DataFolder))) { Remove-Item -Force (Get-DataFolder) }
  Remove-ItemProperty -Path $script:RunOnceKey -Name $script:RunOnceName -ErrorAction SilentlyContinue
  Write-Host 'Superego is uninstalled.' -ForegroundColor Green
}

# --- Linux side: run as root in the distribution, after the variables Get-LinuxSetupScript puts above it ---------------

function Get-LinuxSetup { @'
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
say() { printf '%s\n' "$*"; }
did() { printf '@@did %s\n' "$*"; }
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }
# The key releases' AppImages are signed with: update-key.ts's (the app checks its updates against it too).
update_key=RWQpoUhFhHmpvYugeVh5+VWfRNJQ9t4G1xD/gZW0TgIpVgR9aZoAclpL

# Set `key=value` in `[section]` of an ini file (wsl.conf): replaced where it is, else added. Says whether it changed.
ini_set() {
  local file=$1 section=$2 key=$3 value=$4 before=
  [ -f "$file" ] && before=$(cat "$file")
  awk -v s="[$section]" -v k="$key" -v v="$value" '
    function add() { if (in_section && !done) { print k "=" v; done = 1 } }
    /^[[:space:]]*\[/ { add(); t = $0; gsub(/[[:space:]]/, "", t); in_section = (t == s); print; next }
    in_section { t = $0; sub(/^[[:space:]]*/, "", t); if (index(t, k "=") == 1 || index(t, k " ") == 1) { if (!done) print k "=" v; done = 1; next } }
    { print }
    END { add(); if (!done) { if (NR) print ""; print s; print k "=" v } }
  ' "${file}" > "$file.new" 2> /dev/null || awk -v s="[$section]" -v k="$key" -v v="$value" 'BEGIN { print s; print k "=" v }' > "$file.new"
  mv "$file.new" "$file"
  [ "$before" != "$(cat "$file")" ]
}

case $(uname -m) in
  x86_64) arch=x64 ;;
  aarch64) arch=arm64 ;;
  *) fail "Superego has no Linux build for $(uname -m)." ;;
esac

# The user: the distribution's first (uid 1000) if it has one, else one named after the Windows user.
existing=$(getent passwd 1000 | cut -d: -f1 || true)
if [ -n "$existing" ]; then
  user=$existing
else
  if getent passwd "$user" > /dev/null; then user=superego; fi
  # In the groups Ubuntu's own first start puts its user in.
  groups=$(for group in adm cdrom sudo dip plugdev; do if getent group "$group" > /dev/null; then printf '%s,' "$group"; fi; done)
  useradd --create-home --uid 1000 --shell /bin/bash --groups "${groups%,}" "$user"
  did "Made the Linux user $user"
fi
home=$(getent passwd "$user" | cut -d: -f6)
# No password to remember: sudo asks for none in this distribution, Superego's own.
sudoers=/etc/sudoers.d/90-superego
if [ ! -f "$sudoers" ]; then
  printf '%s ALL=(ALL) NOPASSWD:ALL\n' "$user" > "$sudoers.new" && chmod 440 "$sudoers.new" && mv "$sudoers.new" "$sudoers"
  did "Let $user use sudo without a password"
fi
restart=
if ini_set /etc/wsl.conf user default "$user"; then restart=1; fi
if ini_set /etc/wsl.conf boot systemd true; then restart=1; fi
[ -n "$restart" ] && did "Set $user as the default user, with systemd (/etc/wsl.conf)"

say 'Installing packages (apt)...'
# The first name apt knows of each (Ubuntu 24.04 renamed some for 64-bit time: libasound2t64).
pick() { local name; for name; do if apt-cache show "$name" > /dev/null 2>&1; then printf '%s\n' "$name"; return; fi; done; fail "None of $* in apt"; }
apt-get update -q > /dev/null
packages=(fuse3 xdg-utils fonts-noto-color-emoji minisign curl ca-certificates openssl
  libnss3 libgbm1 libxss1 libxtst6 libsecret-1-0 libnotify4 libxkbcommon-x11-0 libdrm2 libx11-xcb1
  "$(pick libgtk-3-0t64 libgtk-3-0)" "$(pick libasound2t64 libasound2)" "$(pick libatk-bridge2.0-0t64 libatk-bridge2.0-0)"
  "$(pick libcups2t64 libcups2)" libgtk-3-bin librsvg2-common)
missing=
for name in "${packages[@]}"; do
  [ "$(dpkg-query -W -f='${db:Status-Status}' "$name" 2> /dev/null)" = installed ] || missing="$missing $name"
done
if [ -n "${missing// /}" ]; then
  apt-get install -y -q --no-install-recommends "${packages[@]}" > /tmp/superego-apt.log 2>&1 || { tail -20 /tmp/superego-apt.log >&2; fail 'apt-get install failed'; }
  did "Installed$missing"
else
  say 'All there.'
fi

# The AppImage, where the app updates it in place: a folder the user can write to, a name with no version in it.
dir=$home/Applications
name=Superego-linux-$arch.AppImage
appimage=$dir/$name
install -d -o "$user" -g "$user" "$dir"
download=$dir/.$name.download
rm -f "$download"
if [ -n "$appimage_source" ]; then
  say "Installing $appimage_source..."
  if [[ $appimage_source == http://* || $appimage_source == https://* ]]; then curl -fL --retry 3 -o "$download" "$appimage_source"
  else cp "$appimage_source" "$download"; fi
  version='(from a file)'
  did "Installed the AppImage from $appimage_source (unchecked)"
else
  feed=latest-linux.yml
  [ "$arch" = x64 ] || feed=latest-linux-$arch.yml
  yml=$(curl -fsSL --retry 3 "$release_base/$feed" 2> /dev/null) || fail "The newest release has no Linux build for $arch yet ($release_base/$feed). Try again once it has."
  field() { printf '%s\n' "$yml" | sed -n "s/^$1: \"\\(.*\\)\"\$/\\1/p" | head -1; }
  version=$(field version) url=$(field path) sha512=$(field sha512)
  [ -n "$version" ] && [ -n "$url" ] && [ -n "$sha512" ] || fail "Can't read $release_base/$feed"
  sum() { openssl dgst -sha512 -binary "$1" | base64 -w0; }
  if [ -f "$appimage" ] && [ "$(sum "$appimage")" = "$sha512" ]; then
    say "Superego $version is installed already."
  else
    say "Downloading Superego $version..."
    curl -fsSL --retry 3 -o "$download" "$url" || fail "Downloading $url failed"
    [ "$(sum "$download")" = "$sha512" ] || { rm -f "$download"; fail "$url isn't the file the release names (its SHA-512 differs): try again."; }
    curl -fsSL --retry 3 -o "$download.minisig" "$url.sig" || { rm -f "$download"*; fail "No signature at $url.sig"; }
    minisign -Vq -m "$download" -x "$download.minisig" -P "$update_key" || { rm -f "$download"*; fail "$url isn't signed by Superego's key: not installed."; }
    rm -f "$download.minisig"
    did "Downloaded Superego $version (checked against the release's SHA-512 and signature)"
  fi
fi
if [ -f "$download" ]; then
  chown "$user:$user" "$download"
  chmod 755 "$download"
  # In place, as the app's own updates replace it: a running app keeps the file it mounted.
  mv -f "$download" "$appimage"
  say "Installed $appimage"
fi

# The icon, for the Windows shortcut: out of the AppImage, which can extract without FUSE.
share=$home/.local/share/superego-wsl
install -d -o "$user" -g "$user" "$home/.local" "$home/.local/share" "$share"
extract=$(mktemp -d)
icon=usr/share/icons/hicolor/256x256/apps/superego.png
(cd "$extract" && "$appimage" --appimage-extract "$icon" > /dev/null 2>&1) || true
if [ -f "$extract/squashfs-root/$icon" ]; then
  install -o "$user" -g "$user" -m 644 "$extract/squashfs-root/$icon" "$share/icon.png"
fi
rm -rf "$extract"

# `superego` on the PATH, as Settings -> Command line installs it (command-line.ts): the CLI in the AppImage file, so
# it runs whatever version an update put there.
bin=$home/.local/bin
install -d -o "$user" -g "$user" "$bin"
cli=$(cat <<'SUPEREGO_CLI'
#!/bin/sh
# Superego's command line, installed from its Settings: the copy inside the app, so it updates with it.
ELECTRON_RUN_AS_NODE=1 exec '/bin/bash' '-c' 'for fd in /proc/$$/fd/*; do fd=${fd##*/}; case $fd in *[!0-9]*|0|1|2) ;; *) eval "exec $fd>&-" ;; esac; done 2>/dev/null; unset APPIMAGE_EXTRACT_AND_RUN; exec "$@"' 'bash' '@APPIMAGE@' '-e' 'const entry = process.env.APPDIR + "/resources/app.asar/out/main/cli.js"; process.argv.splice(1, 1, entry); process.execArgv.length = 0; import(require('\''node:url'\'').pathToFileURL(entry).href).catch((error) => { console.error(error); process.exit(1) })' '--' '--no-sandbox' "$@"
SUPEREGO_CLI
)
cli=${cli//@APPIMAGE@/$appimage}
if [ "$(cat "$bin/superego" 2> /dev/null)" != "$cli" ]; then
  printf '%s\n' "$cli" > "$bin/superego"
  chown "$user:$user" "$bin/superego"
  chmod 755 "$bin/superego"
  did "Installed the superego command ($bin/superego)"
fi

# It runs: FUSE mounts it, and its libraries are there.
if ! out=$(runuser -u "$user" -- env HOME="$home" "$bin/superego" --help 2>&1 > /dev/null); then
  printf '%s\n' "$out" | tail -5 >&2
  fail "Superego doesn't start in this distribution: see above."
fi
printf '@@appimage=%s\n@@icon=%s\n@@user=%s\n@@version=%s\n' "$appimage" "$share/icon.png" "$user" "$version"
[ -n "$restart" ] && printf '@@restart=1\n'
exit 0
'@ }

# --- Run ---------------------------------------------------------------------------------------------------------------

# The arguments, for running this again after a restart (none when run with irm | iex).
$PSBoundParametersAtStart = @{}
if ($PSBoundParameters) { foreach ($key in $PSBoundParameters.Keys) { $PSBoundParametersAtStart[$key] = $PSBoundParameters[$key] } }
# In a function: run with irm | iex, these would otherwise stay set in the user's session.
function Invoke-Main {
  $ErrorActionPreference = 'Stop'
  Set-StrictMode -Version 2
  $env:WSL_UTF8 = '1'
  if ($Uninstall) { Uninstall-Superego } else { Install-Superego }
}
try {
  Invoke-Main
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  # Run with irm | iex, `exit` would close the window: the message stays.
  if ($PSCommandPath) { exit 1 }
}
