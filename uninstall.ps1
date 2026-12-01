<#
.SYNOPSIS
  Remove the dsh-status-beacon plugin from DeepSeek Harness.
#>
[CmdletBinding()]
param(
  [string]$ProfileDir = (Join-Path $env:USERPROFILE ".dsh\profiles\desktop")
)

$ErrorActionPreference = "Stop"
$PluginName = "dsh-status-beacon"

if (-not (Test-Path $ProfileDir)) {
  Write-Host "DSH profile not found: $ProfileDir" -ForegroundColor Yellow
  exit 1
}
$ProfileDir = (Resolve-Path $ProfileDir).Path
$PackagePath = Join-Path $ProfileDir "package.json"
$Dest = Join-Path $ProfileDir ("node_modules\" + $PluginName)

if (Test-Path $PackagePath) {
  $pkg = Get-Content $PackagePath -Raw | ConvertFrom-Json
  if ($pkg.dsh -and $pkg.dsh.profile -and $pkg.dsh.profile.bundles) {
    $bundles = @($pkg.dsh.profile.bundles) | Where-Object { $_ -ne $PluginName }
    $pkg.dsh.profile.bundles = @($bundles)
    $json = $pkg | ConvertTo-Json -Depth 10
    [System.IO.File]::WriteAllText($PackagePath, $json + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "removed from dsh.profile.bundles: $PluginName" -ForegroundColor Green
  }
}
if (Test-Path $Dest) {
  Remove-Item -Recurse -Force $Dest
  Write-Host "removed plugin: $Dest" -ForegroundColor Green
}
Write-Host "Restart DeepSeek Harness to unload the plugin."
