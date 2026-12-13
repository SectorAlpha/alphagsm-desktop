param([int]$OwnedProcessId, [string]$StartedAt)

# Capture only this launch's tree and relevant crash events. No environment or
# command-line dump: game supervisor command lines can carry private values.
$ErrorActionPreference = 'Stop'
$processes = @(Get-CimInstance Win32_Process)
$owned = [System.Collections.Generic.HashSet[int]]::new()
$owned.Add($OwnedProcessId) | Out-Null
do {
    $added = $false
    foreach ($process in $processes) {
        if ($owned.Contains([int]$process.ParentProcessId) -and $owned.Add([int]$process.ProcessId)) { $added = $true }
    }
} while ($added)
$tree = @($processes | Where-Object { $owned.Contains([int]$_.ProcessId) } |
    Select-Object ProcessId, ParentProcessId, Name, ExecutablePath)
$events = @(Get-WinEvent -FilterHashtable @{ LogName = 'Application'; StartTime = [datetime]::Parse($StartedAt) } -MaxEvents 40 -ErrorAction SilentlyContinue |
    Where-Object { $_.Id -in @(1000, 1001, 1026) -and $_.Message -match 'alphagsm-desktop|msedgewebview2' } |
    ForEach-Object { @{ time = $_.TimeCreated.ToUniversalTime().ToString('o'); id = $_.Id; provider = $_.ProviderName; message = $_.Message.Substring(0, [Math]::Min(4000, $_.Message.Length)) } })
@{ tree = $tree; applicationEvents = $events } | ConvertTo-Json -Depth 6
