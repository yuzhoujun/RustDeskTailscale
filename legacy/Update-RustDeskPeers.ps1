# Generate one-click RustDesk shortcuts for online Tailscale peers.
# Run this script after Tailscale peers change.
$ErrorActionPreference = 'SilentlyContinue'
$rd = "C:\Program Files\RustDesk\RustDesk.exe"
if(-not (Test-Path $rd)){ Write-Output "RustDesk not installed: $rd"; exit 1 }
$out = Join-Path (Split-Path -Parent $PSScriptRoot) "runtime\peers"
New-Item -ItemType Directory -Force $out | Out-Null
$ts = (Get-Command tailscale.exe -ErrorAction SilentlyContinue).Source
if(-not $ts){ $ts = "C:\Program Files\Tailscale\tailscale.exe" }
$json = & $ts status --json | ConvertFrom-Json
$self = $json.Self.HostName
$ws = New-Object -ComObject WScript.Shell
$count = 0
foreach($p in $json.Peer.PSObject.Properties.Value){
  if(-not $p.Online){ continue }
  $ip = ($p.TailscaleIPs | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' } | Select-Object -First 1)
  if(-not $ip){ continue }
  $name = $p.HostName
  if($name -eq $self){ continue }
  $lnk = Join-Path $out ("RustDesk - " + $name + ".lnk")
  $s = $ws.CreateShortcut($lnk)
  $s.TargetPath = $rd
  $s.Arguments = "--connect $ip`:21118"
  $s.WorkingDirectory = "C:\Program Files\RustDesk"
  $s.IconLocation = "$rd,0"
  $s.Description = "RustDesk direct IP over Tailscale: $ip`:21118 ($($p.OS))"
  $s.Save()
  Write-Output ("created " + $lnk + " -> " + $ip + ":21118 (" + $p.OS + ")")
  $count++
}
Write-Output ("total " + $count + " shortcuts in " + $out)
