<#
.SYNOPSIS
  Install the dsh-status-beacon plugin into DeepSeek Harness.

.DESCRIPTION
  Copies index.mjs, package.json, cordis.patch.yml, and lib\ into
  <profile>\node_modules\dsh-status-beacon, then adds the package to
  dsh.profile.bundles in <profile>\package.json.

  No admin rights, no Node installation, no separate bridge process.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install.ps1

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -ProfileDir C:\Users\me\.dsh\profiles\web
#>
[CmdletBinding()]
param(
  [string]$ProfileDir = (Join-Path $env:USERPROFILE ".dsh\profiles\desktop")
)

$ErrorActionPreference = "Stop"
$PluginName = "dsh-status-beacon"
$PackageFiles = @("index.mjs", "package.json", "cordis.patch.yml")
$PackageDirs = @("lib")

Write-Host ""
Write-Host "dsh-status-beacon installer"
Write-Host "==========================="

foreach ($f in $PackageFiles) {
  if (-not (Test-Path (Join-Path $PSScriptRoot $f))) {
    throw "missing $f; run this script from the unzipped release folder"
  }
}
if (-not (Test-Path (Join-Path $PSScriptRoot "lib"))) {
  throw "missing lib\; run this script from the unzipped release folder"
}

if (-not (Test-Path $ProfileDir)) {
  Write-Host "DSH profile not found: $ProfileDir" -ForegroundColor Yellow
  Write-Host "Start DeepSeek Harness once so it creates the profile, then run this again." -ForegroundColor Yellow
  Write-Host "If you use the CLI/web profile instead of the desktop app, pass -ProfileDir." -ForegroundColor Yellow
  exit 1
}
$ProfileDir = (Resolve-Path $ProfileDir).Path
$PackagePath = Join-Path $ProfileDir "package.json"
if (-not (Test-Path $PackagePath)) {
  throw "not a DSH profile (missing package.json): $ProfileDir"
}

# --- copy the plugin package -------------------------------------------------
$Dest = Join-Path $ProfileDir ("node_modules\" + $PluginName)
if (Test-Path $Dest) { Remove-Item -Recurse -Force $Dest }
New-Item -ItemType Directory -Force -Path $Dest | Out-Null
foreach ($f in $PackageFiles) {
  Copy-Item (Join-Path $PSScriptRoot $f) (Join-Path $Dest $f) -Force
}
foreach ($d in $PackageDirs) {
  Copy-Item (Join-Path $PSScriptRoot $d) (Join-Path $Dest $d) -Recurse -Force
}
Write-Host "copied plugin -> $Dest" -ForegroundColor Green

# --- add to dsh.profile.bundles ---------------------------------------------
Copy-Item $PackagePath ($PackagePath + ".bak-beacon") -Force
$pkg = Get-Content $PackagePath -Raw | ConvertFrom-Json
if (-not $pkg.dsh) {
  $pkg | Add-Member -NotePropertyName dsh -NotePropertyValue ([pscustomobject]@{})
}
if (-not $pkg.dsh.profile) {
  $pkg.dsh | Add-Member -NotePropertyName profile -NotePropertyValue ([pscustomobject]@{})
}
if (-not $pkg.dsh.profile.bundles) {
  $pkg.dsh.profile | Add-Member -NotePropertyName bundles -NotePropertyValue @()
}
$bundles = @($pkg.dsh.profile.bundles)
if ($bundles -notcontains $PluginName) {
  $pkg.dsh.profile.bundles = @($bundles + $PluginName)
  $json = $pkg | ConvertTo-Json -Depth 10
  [System.IO.File]::WriteAllText($PackagePath, $json + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
  Write-Host "added to dsh.profile.bundles: $PluginName" -ForegroundColor Green
} else {
  Write-Host "already in dsh.profile.bundles: $PluginName"
}

Write-Host ""
Write-Host "Next steps:" -ForegroundColor Cyan
Write-Host "  1. Restart DeepSeek Harness (close it completely, then open it again)."
Write-Host "  2. In this folder, run:"
Write-Host "       powershell -ExecutionPolicy Bypass -File .\listen.ps1"
Write-Host "     You should see one JSON line per second."
Write-Host "  3. Power on the robot. It listens on UDP 8766 and acts out the state."
Write-Host ""
Write-Host "Uninstall: powershell -ExecutionPolicy Bypass -File .\uninstall.ps1"
Write-Host ""
