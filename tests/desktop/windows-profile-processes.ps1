# Read-only test observer. Inputs travel in the child environment, never source.
$ErrorActionPreference = 'Stop'

function Get-OwnedProfileProcessSummary {
    param([object[]]$Records, [string]$ApplicationPath, [string]$UserDataFolder,
        [string]$CanonicalApplicationPath = $ApplicationPath, [string]$CanonicalUserDataFolder = $UserDataFolder)
    $available = $true
    $appCount = 0
    $webviewCount = 0
    $apps = @($ApplicationPath, $CanonicalApplicationPath) | ForEach-Object { [IO.Path]::GetFullPath($_).TrimEnd('\') }
    $folders = @($UserDataFolder, $CanonicalUserDataFolder) | ForEach-Object { [IO.Path]::GetFullPath($_).TrimEnd('\') }
    $profilePatterns = $folders | ForEach-Object { $_; $_ + '\EBWebView' } | ForEach-Object {
        $escaped = [Regex]::Escape($_)
        '(?:^|\s)(?:"--user-data-dir=' + $escaped + '"|--user-data-dir=(?:"' + $escaped + '"|' + $escaped + '))(?=\s|$)'
    }
    foreach ($record in $Records) {
        if ($record.Name -ieq 'alphagsm-desktop.exe') {
            if ([string]::IsNullOrWhiteSpace($record.ExecutablePath)) { $available = $false; continue }
            if ($apps -icontains [IO.Path]::GetFullPath($record.ExecutablePath).TrimEnd('\')) { $appCount++ }
        } elseif ($record.Name -ieq 'msedgewebview2.exe') {
            if ([string]::IsNullOrWhiteSpace($record.CommandLine)) { $available = $false; continue }
            foreach ($pattern in $profilePatterns) {
                if ([Regex]::IsMatch($record.CommandLine, $pattern, [Text.RegularExpressions.RegexOptions]::IgnoreCase)) { $webviewCount++; break }
            }
        }
    }
    return @{ available = $available; appCount = $appCount; webviewCount = $webviewCount }
}

if ($MyInvocation.InvocationName -ne '.') {
    try {
        $records = @(Get-CimInstance -ClassName Win32_Process -Filter "Name='alphagsm-desktop.exe' OR Name='msedgewebview2.exe'" -ErrorAction Stop)
        Get-OwnedProfileProcessSummary -Records $records -ApplicationPath $env:ALPHAGSM_PROFILE_OBSERVER_APP -UserDataFolder $env:ALPHAGSM_PROFILE_OBSERVER_UDF -CanonicalApplicationPath $env:ALPHAGSM_PROFILE_OBSERVER_APP_CANONICAL -CanonicalUserDataFolder $env:ALPHAGSM_PROFILE_OBSERVER_UDF_CANONICAL | ConvertTo-Json -Compress
    } catch { '{"available":false,"appCount":0,"webviewCount":0}' }
}
