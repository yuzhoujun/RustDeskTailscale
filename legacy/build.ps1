$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$src = Join-Path $root 'src\RustDeskTailscale.cs'
$outDir = Join-Path $root 'bin'
$out = Join-Path $outDir 'RustDeskTailscale.exe'
$ico = Join-Path $root 'assets\rustdesk.ico'

$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) {
    throw "csc.exe not found: $csc"
}
if (-not (Test-Path $src)) {
    throw "source not found: $src"
}

New-Item -ItemType Directory -Force $outDir | Out-Null

if (-not (Test-Path $ico)) {
    $rd = 'C:\Program Files\RustDesk\RustDesk.exe'
    if (Test-Path $rd) {
        Add-Type -AssemblyName System.Drawing
        $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($rd)
        $fs = [System.IO.File]::Create($ico)
        $icon.Save($fs)
        $fs.Close()
        Write-Output "extracted icon: $ico"
    }
}

$args = @(
    '-nologo',
    '-target:winexe',
    "-out:$out",
    '-r:System.Windows.Forms.dll',
    '-r:System.Drawing.dll',
    '-r:System.Web.Extensions.dll'
)
if (Test-Path $ico) { $args += "-win32icon:$ico" }
$args += $src

& $csc @args
if ($LASTEXITCODE -ne 0) {
    throw "csc failed with exit code $LASTEXITCODE"
}

Write-Output "built: $out"
