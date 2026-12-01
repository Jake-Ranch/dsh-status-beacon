<#
.SYNOPSIS
  Print dsh-status-beacon UDP broadcasts (no Node.js required).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\listen.ps1
#>
[CmdletBinding()]
param([int]$Port = 8766)

$ErrorActionPreference = "Stop"
$socket = New-Object System.Net.Sockets.Socket(
  [System.Net.Sockets.AddressFamily]::InterNetwork,
  [System.Net.Sockets.SocketType]::Dgram,
  [System.Net.Sockets.ProtocolType]::Udp
)
$socket.SetSocketOption(
  [System.Net.Sockets.SocketOptionLevel]::Socket,
  [System.Net.Sockets.SocketOptionName]::ReuseAddress,
  $true
)
$endpoint = New-Object System.Net.IPEndPoint([System.Net.IPAddress]::Any, $Port)
$socket.Bind($endpoint)

Write-Host "Listening for DSH status on UDP $Port ... (Ctrl+C to stop)"
$buffer = New-Object byte[] 2048
while ($true) {
  $remote = New-Object System.Net.IPEndPoint([System.Net.IPAddress]::Any, 0)
  $n = $socket.ReceiveFrom($buffer, [ref]$remote)
  $text = [System.Text.Encoding]::UTF8.GetString($buffer, 0, $n)
  Write-Host ("[{0}] {1}  {2}" -f (Get-Date -Format "HH:mm:ss"), $remote.Address, $text)
}
