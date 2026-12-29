param([string]$CmdLine = "")

# Never prompt or remove companion apps during silent or in-place update runs
if ($CmdLine -match '/UPDATE|/S\b') {
    exit 0
}

$ErrorActionPreference = "SilentlyContinue"

# Clean up optional Tailscale boot watchdog scheduled task created by RustDeskTailscale
Unregister-ScheduledTask -TaskName 'RustDeskTailscale-BootWatchdog' -Confirm:$false -ErrorAction SilentlyContinue | Out-Null

function Find-UninstallEntry([string]$Pattern) {
    $roots = @(
        "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*",
        "HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*",
        "HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*"
    )
    $item = Get-ItemProperty $roots | Where-Object {
        $_.DisplayName -and $_.DisplayName -match $Pattern -and ($_.UninstallString -or $_.QuietUninstallString)
    } | Select-Object -First 1

    if (-not $item) { return $null }
    return [PSCustomObject]@{
        DisplayName          = [string]$item.DisplayName
        UninstallString      = [string]$item.UninstallString
        QuietUninstallString = [string]$item.QuietUninstallString
    }
}

$rdEntry = Find-UninstallEntry "^RustDesk"
$tsEntry = Find-UninstallEntry "^Tailscale"

if (-not $rdEntry -and -not $tsEntry) {
    exit 0
}

$isZh = [System.Globalization.CultureInfo]::CurrentUICulture.Name -like "zh*"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$form = New-Object System.Windows.Forms.Form
$form.Text = if ($isZh) { "RustDeskTailscale 卸载选项" } else { "RustDeskTailscale Uninstall Options" }
$form.Size = New-Object System.Drawing.Size(440, 235)
$form.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
$form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedDialog
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $true
$form.AutoScaleMode = [System.Windows.Forms.AutoScaleMode]::Dpi

$label = New-Object System.Windows.Forms.Label
$label.Text = if ($isZh) {
    "是否同时卸载以下关联软件？（默认不勾选，推荐保留以便继续使用）"
} else {
    "Optionally remove companion apps below (unchecked by default):"
}
$label.Location = New-Object System.Drawing.Point(20, 18)
$label.Size = New-Object System.Drawing.Size(390, 40)
$form.Controls.Add($label)

$y = 66
$cbRd = $null
if ($rdEntry) {
    $cbRd = New-Object System.Windows.Forms.CheckBox
    $cbRd.Text = if ($isZh) { "同时卸载 RustDesk ($($rdEntry.DisplayName))" } else { "Also uninstall RustDesk ($($rdEntry.DisplayName))" }
    $cbRd.Location = New-Object System.Drawing.Point(22, $y)
    $cbRd.Size = New-Object System.Drawing.Size(385, 26)
    $cbRd.Checked = $false
    $form.Controls.Add($cbRd)
    $y += 32
}

$cbTs = $null
if ($tsEntry) {
    $cbTs = New-Object System.Windows.Forms.CheckBox
    $cbTs.Text = if ($isZh) { "同时卸载 Tailscale ($($tsEntry.DisplayName))" } else { "Also uninstall Tailscale ($($tsEntry.DisplayName))" }
    $cbTs.Location = New-Object System.Drawing.Point(22, $y)
    $cbTs.Size = New-Object System.Drawing.Size(385, 26)
    $cbTs.Checked = $false
    $form.Controls.Add($cbTs)
    $y += 32
}

$btnSkip = New-Object System.Windows.Forms.Button
$btnSkip.Text = if ($isZh) { "跳过（保留）" } else { "Skip (Keep)" }
$btnSkip.Location = New-Object System.Drawing.Point(202, 146)
$btnSkip.Size = New-Object System.Drawing.Size(102, 32)
$btnSkip.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
$form.Controls.Add($btnSkip)

$btnOk = New-Object System.Windows.Forms.Button
$btnOk.Text = if ($isZh) { "确认" } else { "Continue" }
$btnOk.Location = New-Object System.Drawing.Point(312, 146)
$btnOk.Size = New-Object System.Drawing.Size(96, 32)
$btnOk.DialogResult = [System.Windows.Forms.DialogResult]::OK
$form.Controls.Add($btnOk)

$form.AcceptButton = $btnSkip
$form.CancelButton = $btnSkip

$result = $form.ShowDialog()
if ($result -ne [System.Windows.Forms.DialogResult]::OK) {
    exit 0
}

function Invoke-OfficialUninstall($Entry) {
    if (-not $Entry) { return }
    $cmd = $Entry.UninstallString.Trim()
    if (-not $cmd) { return }

    if ($cmd -match '(?i)msiexec(?:\.exe)?\s+(.*)') {
        $argsPart = $Matches[1] -replace '(?i)/I', '/X'
        Start-Process -FilePath "msiexec.exe" -ArgumentList $argsPart -Wait | Out-Null
        return
    }

    if ($cmd.StartsWith('"')) {
        $endQuote = $cmd.IndexOf('"', 1)
        if ($endQuote -gt 1) {
            $exe = $cmd.Substring(1, $endQuote - 1)
            $argsPart = $cmd.Substring($endQuote + 1).Trim()
            if ($argsPart) {
                Start-Process -FilePath $exe -ArgumentList $argsPart -Wait | Out-Null
            } else {
                Start-Process -FilePath $exe -Wait | Out-Null
            }
            return
        }
    }

    Start-Process -FilePath "cmd.exe" -ArgumentList "/c", "`"$cmd`"" -Wait -WindowStyle Hidden | Out-Null
}

if ($cbRd -and $cbRd.Checked) {
    Invoke-OfficialUninstall $rdEntry
}
if ($cbTs -and $cbTs.Checked) {
    Invoke-OfficialUninstall $tsEntry
}
exit 0
