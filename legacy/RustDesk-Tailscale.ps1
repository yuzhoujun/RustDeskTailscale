$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase

$ts = 'C:\Program Files\Tailscale\tailscale.exe'
if (-not (Test-Path $ts)) { $ts = (Get-Command tailscale.exe -ErrorAction SilentlyContinue).Source }
$rd = 'C:\Program Files\RustDesk\RustDesk.exe'

function Get-TsPeers {
    $json = & $ts status --json | ConvertFrom-Json
    $rows = @()
    foreach ($p in $json.Peer.PSObject.Properties.Value) {
        $ip = ($p.TailscaleIPs | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' } | Select-Object -First 1)
        if (-not $ip) { continue }
        $status = if ($p.Online) { 'Online' } else { 'Offline' }
        $rows += [pscustomobject]@{
            Device = $p.HostName
            OS     = $p.OS
            Status = $status
            IP     = $ip
            DNS    = $p.DNSName
        }
    }
    return $rows
}

$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="RustDesk over Tailscale" Height="540" Width="860"
        WindowStartupLocation="CenterScreen">
  <Grid Margin="12">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="*"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>
    <StackPanel Grid.Row="0" Orientation="Horizontal" Margin="0,0,0,8">
      <TextBlock Text="Local Tailscale IP:" FontWeight="Bold" VerticalAlignment="Center"/>
      <TextBlock x:Name="LocalIp" Margin="8,0,16,0" VerticalAlignment="Center"/>
      <Button x:Name="BtnRefresh" Content="Refresh" Width="90" Margin="0,0,8,0"/>
      <Button x:Name="BtnConnect" Content="Connect" Width="90" Margin="0,0,8,0"/>
      <Button x:Name="BtnCopy" Content="Copy IP" Width="90"/>
    </StackPanel>
    <ListView x:Name="PeerList" Grid.Row="1">
      <ListView.View>
        <GridView>
          <GridViewColumn Header="Device" DisplayMemberBinding="{Binding Device}" Width="300"/>
          <GridViewColumn Header="OS" DisplayMemberBinding="{Binding OS}" Width="100"/>
          <GridViewColumn Header="Status" DisplayMemberBinding="{Binding Status}" Width="80"/>
          <GridViewColumn Header="Tailscale IP" DisplayMemberBinding="{Binding IP}" Width="140"/>
          <GridViewColumn Header="MagicDNS" DisplayMemberBinding="{Binding DNS}" Width="180"/>
        </GridView>
      </ListView.View>
    </ListView>
    <TextBlock x:Name="StatusText" Grid.Row="2" Margin="0,8,0,0" Text="Ready"/>
  </Grid>
</Window>
"@

$reader = New-Object System.Xml.XmlNodeReader ([xml]$xaml)
$win = [Windows.Markup.XamlReader]::Load($reader)
$list = $win.FindName('PeerList')
$status = $win.FindName('StatusText')
$localIp = $win.FindName('LocalIp')

function Update-List {
    try {
        $rows = Get-TsPeers | Sort-Object @{ Expression = { $_.Status -eq 'Online' }; Descending = $true }, Device
        $list.ItemsSource = $rows
        $ip = (& $ts ip -4 2>$null | Select-Object -First 1)
        if ($ip) { $localIp.Text = $ip } else { $localIp.Text = 'not connected' }
        $status.Text = "Peers: $($rows.Count). Double-click a device or select it and click Connect."
    } catch {
        $status.Text = "Tailscale error: $($_.Exception.Message)"
    }
}

function Connect-Selected {
    $item = $list.SelectedItem
    if (-not $item) { $status.Text = 'Select a device first.'; return }
    if ($item.Status -ne 'Online') { $status.Text = "$($item.Device) is offline."; return }
    if (-not (Test-Path $rd)) { $status.Text = "RustDesk not found: $rd"; return }
    $target = "$($item.IP):21118"
    Start-Process -FilePath $rd -ArgumentList "--connect $target"
    $status.Text = "Connecting to $($item.Device) via $target"
}

$win.FindName('BtnRefresh').Add_Click({ Update-List })
$win.FindName('BtnConnect').Add_Click({ Connect-Selected })
$win.FindName('BtnCopy').Add_Click({
    $item = $list.SelectedItem
    if ($item) { [System.Windows.Clipboard]::SetText($item.IP); $status.Text = "Copied $($item.IP)" }
})
$list.Add_MouseDoubleClick({ Connect-Selected })
Update-List
$win.ShowDialog() | Out-Null
