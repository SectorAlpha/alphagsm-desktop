$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'windows-profile-processes.ps1')
$script:contractCount = 0

function Assert-Counts($Actual, [bool]$Available, [int]$AppCount, [int]$WebviewCount) {
    if ($Actual.available -ne $Available -or $Actual.appCount -ne $AppCount -or $Actual.webviewCount -ne $WebviewCount) { throw 'Owned-profile process classification did not match.' }
    $script:contractCount++
}

$app = [IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetTempPath()) 'owned-profile-test/alphagsm-desktop.exe'))
$udf = [IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetTempPath()) 'owned-profile-test/webview with spaces'))
$otherApp = [IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetTempPath()) 'unrelated-app/alphagsm-desktop.exe'))

Assert-Counts (Get-OwnedProfileProcessSummary @() $app $udf) $true 0 0
Assert-Counts (Get-OwnedProfileProcessSummary @(@{ Name='alphagsm-desktop.exe'; ExecutablePath=$app }) $app $udf) $true 1 0
Assert-Counts (Get-OwnedProfileProcessSummary @(@{ Name='alphagsm-desktop.exe'; ExecutablePath=$otherApp }) $app $udf) $true 0 0
Assert-Counts (Get-OwnedProfileProcessSummary @(@{ Name='not-the-app.exe'; ExecutablePath=$app }) $app $udf) $true 0 0

foreach ($argument in @(('--user-data-dir="' + $udf + '"'), ('"--user-data-dir=' + $udf + '"'), ('--user-data-dir="' + $udf + '\EBWebView"'))) {
    Assert-Counts (Get-OwnedProfileProcessSummary @(@{ Name='msedgewebview2.exe'; CommandLine=('browser.exe ' + $argument + ' --other') }) $app $udf) $true 0 1
}
foreach ($suffix in @('-other', '\another-profile')) {
    Assert-Counts (Get-OwnedProfileProcessSummary @(@{ Name='msedgewebview2.exe'; CommandLine=('browser.exe --user-data-dir="' + $udf + $suffix + '"') }) $app $udf) $true 0 0
}
Assert-Counts (Get-OwnedProfileProcessSummary @(@{ Name='msedgewebview2.exe'; CommandLine=('browser.exe --type=renderer --user-data-dir="' + $udf + '\EBWebView"') }) $app $udf) $true 0 1
Assert-Counts (Get-OwnedProfileProcessSummary @(@{ Name='alphagsm-desktop.exe'; ExecutablePath=$null }) $app $udf) $false 0 0
Assert-Counts (Get-OwnedProfileProcessSummary @(@{ Name='msedgewebview2.exe'; CommandLine=$null }) $app $udf) $false 0 0
$canonicalUdf = $udf + '-canonical'
Assert-Counts (Get-OwnedProfileProcessSummary @(@{ Name='msedgewebview2.exe'; CommandLine=('browser.exe --user-data-dir="' + $canonicalUdf + '\EBWebView"') }) $app $udf $app $canonicalUdf) $true 0 1
Assert-Counts (Get-OwnedProfileProcessSummary @(@{ Name='alphagsm-desktop.exe'; ExecutablePath=$otherApp }) $app $udf $otherApp $udf) $true 1 0

# Query exceptions return fixed unavailable JSON, never an empty successful list.
function Get-CimInstance { throw 'private-observer-error-marker' }
$previousApp = $env:ALPHAGSM_PROFILE_OBSERVER_APP
$previousUdf = $env:ALPHAGSM_PROFILE_OBSERVER_UDF
$previousCanonicalApp = $env:ALPHAGSM_PROFILE_OBSERVER_APP_CANONICAL
$previousCanonicalUdf = $env:ALPHAGSM_PROFILE_OBSERVER_UDF_CANONICAL
try {
    $env:ALPHAGSM_PROFILE_OBSERVER_APP = $app
    $env:ALPHAGSM_PROFILE_OBSERVER_UDF = $udf
    $env:ALPHAGSM_PROFILE_OBSERVER_APP_CANONICAL = $app
    $env:ALPHAGSM_PROFILE_OBSERVER_UDF_CANONICAL = $udf
    function Get-CimInstance { @(@{ Name='alphagsm-desktop.exe'; ExecutablePath=$app }, @{ Name='msedgewebview2.exe'; CommandLine=('browser.exe --user-data-dir="' + $udf + '"') }) }
    $output = & (Join-Path $PSScriptRoot 'windows-profile-processes.ps1')
    Assert-Counts ($output | ConvertFrom-Json) $true 1 1
    if ($output -match [Regex]::Escape($udf) -or $output -match 'CommandLine|ExecutablePath') { throw 'Observer output contained private process data.' }
    function Get-CimInstance { throw 'private-observer-error-marker' }
    $output = & (Join-Path $PSScriptRoot 'windows-profile-processes.ps1')
    Assert-Counts ($output | ConvertFrom-Json) $false 0 0
    if ($output -match 'private-observer-error-marker') { throw 'Observer leaked an underlying exception.' }
} finally {
    $env:ALPHAGSM_PROFILE_OBSERVER_APP = $previousApp
    $env:ALPHAGSM_PROFILE_OBSERVER_UDF = $previousUdf
    $env:ALPHAGSM_PROFILE_OBSERVER_APP_CANONICAL = $previousCanonicalApp
    $env:ALPHAGSM_PROFILE_OBSERVER_UDF_CANONICAL = $previousCanonicalUdf
}
if ($script:contractCount -ne 16) { throw 'The required observer contracts did not all execute.' }
Write-Output "Windows profile process observer: $script:contractCount contracts passed."
