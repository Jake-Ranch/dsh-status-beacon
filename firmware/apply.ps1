<#
.SYNOPSIS
  Add the DSH status listener to a Tiny Engineer firmware checkout.

.DESCRIPTION
  Copies dsh_status.h/.cpp into <ProjectDir>\src, generates dsh_config.h, and
  adds pollDshStatus() to src\robot_tick.cpp.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\firmware\apply.ps1 -ProjectDir C:\src\tiny-engineer

.NOTES
  Creates a backup: src\robot_tick.cpp.bak-dsh
  Default is UDP discovery; -PcIp only adds a fixed HTTP fallback.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$ProjectDir,
  [string]$PcIp,
  [int]$Port = 8765,
  [string]$Token = ""
)

$ErrorActionPreference = "Stop"
$ProjectDir = (Resolve-Path $ProjectDir).Path
$Src = Join-Path $ProjectDir "src"
$RobotTick = Join-Path $Src "robot_tick.cpp"
if (-not (Test-Path $RobotTick)) { throw "not a Tiny Engineer checkout (missing src\robot_tick.cpp): $ProjectDir" }
if (-not (Test-Path (Join-Path $ProjectDir "platformio.ini"))) { throw "missing platformio.ini: $ProjectDir" }

$Url = if ($PcIp) { "http://" + $PcIp + ":" + $Port + "/status" } else { "" }

Copy-Item (Join-Path $PSScriptRoot "src\dsh_status.h") (Join-Path $Src "dsh_status.h") -Force
Copy-Item (Join-Path $PSScriptRoot "src\dsh_status.cpp") (Join-Path $Src "dsh_status.cpp") -Force
Write-Host "copied: src\dsh_status.h, src\dsh_status.cpp"

$config = @(
  "#pragma once",
  "#define DSH_STATUS_URL " + [char]34 + $Url + [char]34,
  "#define DSH_STATUS_TOKEN " + [char]34 + $Token + [char]34,
  ""
) -join [Environment]::NewLine
[System.IO.File]::WriteAllText((Join-Path $Src "dsh_config.h"), $config, (New-Object System.Text.UTF8Encoding($false)))
if ($Url) {
  Write-Host "generated: src\dsh_config.h -> fixed fallback $Url"
} else {
  Write-Host "generated: src\dsh_config.h -> UDP discovery mode (recommended)"
}

$text = [System.IO.File]::ReadAllText($RobotTick, [System.Text.Encoding]::UTF8)
$original = $text
if ($text -notmatch '#include\s+"dsh_status\.h"') {
  $text = $text -replace '(#include\s+"robot_tick\.h")', ('$1' + [Environment]::NewLine + '#include "dsh_status.h"')
}
if ($text -notmatch "pollDshStatus\s*\(\s*\)\s*;") {
  $text = $text -replace '(\s*pollWifi\(\);)', ('$1' + [Environment]::NewLine + '  pollDshStatus();')
}
if ($text -ne $original) {
  if (-not (Test-Path ($RobotTick + ".bak-dsh"))) {
    Copy-Item $RobotTick ($RobotTick + ".bak-dsh")
  }
  [System.IO.File]::WriteAllText($RobotTick, $text, (New-Object System.Text.UTF8Encoding($false)))
  Write-Host "patched: src\robot_tick.cpp"
} else {
  Write-Host "robot_tick.cpp already patched"
}

Write-Host ""
Write-Host "Next:" -ForegroundColor Cyan
Write-Host "  1. Build and flash from $ProjectDir :"
Write-Host "       pio run -t upload"
Write-Host "  2. On the PC, install the plugin (..\install.ps1) and restart DSH."
Write-Host "  3. On first robot boot, join Wi-Fi with the TinyEngineer-XXXX wizard."
Write-Host "  4. The robot listens on UDP 8766 and logs '[dsh] bridge at ...' when it hears the PC."
Write-Host ""
Write-Host "No PC IP is needed normally. Re-run with -PcIp only if UDP broadcast is blocked."
