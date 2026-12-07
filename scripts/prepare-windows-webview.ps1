param(
    [string]$EvidenceDirectory = (Join-Path $env:GITHUB_WORKSPACE 'windows-webview-diagnostics')
)

# CI-only prerequisite provisioning. Edge Stable is a separate product from the
# WebView2 Runtime used by the app. Select and record the actual runtime, then
# match EdgeDriver to it. Never infer this from msedge.exe's version.
# https://learn.microsoft.com/microsoft-edge/webview2/how-to/webdriver
# https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $EvidenceDirectory | Out-Null
$evidence = [ordered]@{ result = 'preparing'; candidates = @(); registry = @(); installer = $null; runtime = $null; driver = $null }

function Get-RuntimeCandidates {
    $roots = @(
        "${env:ProgramFiles(x86)}/Microsoft/EdgeWebView/Application",
        "$env:ProgramFiles/Microsoft/EdgeWebView/Application",
        "$env:LOCALAPPDATA/Microsoft/EdgeWebView/Application"
    ) | Select-Object -Unique
    foreach ($root in $roots) {
        if (!(Test-Path -LiteralPath $root)) { continue }
        foreach ($directory in Get-ChildItem -LiteralPath $root -Directory) {
            $binary = Join-Path $directory.FullName 'msedgewebview2.exe'
            if (!(Test-Path -LiteralPath $binary)) { continue }
            $match = [regex]::Match((Get-Item -LiteralPath $binary).VersionInfo.ProductVersion, '^\d+\.\d+\.\d+\.\d+')
            if ($match.Success) {
                [pscustomobject]@{ version = $match.Value; directory = $directory.FullName; binary = $binary }
            }
        }
    }
}

function Assert-MicrosoftSignature([string]$Path) {
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    if ($signature.Status -ne 'Valid' -or !$signature.SignerCertificate -or
        $signature.SignerCertificate.Subject -notmatch '(^|,\s*)O=Microsoft Corporation(,|$)') {
        throw "Refusing executable without a valid Microsoft Corporation signature: $Path ($($signature.Status))"
    }
    return [ordered]@{ status = [string]$signature.Status; publisher = $signature.SignerCertificate.Subject;
        sha256 = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }
}

function Export-CiVariable([string]$Name, [string]$Value) {
    if ($Value -match '[\r\n]') { throw "Invalid CI variable value for $Name" }
    [Environment]::SetEnvironmentVariable($Name, $Value, 'Process')
    if ($env:GITHUB_ENV) { "$Name=$Value" | Out-File -FilePath $env:GITHUB_ENV -Encoding utf8 -Append }
}

try {
    $keys = @(
        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
        'HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
        'HKCU:\Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    )
    foreach ($key in $keys) {
        $item = Get-ItemProperty -LiteralPath $key -Name pv -ErrorAction SilentlyContinue
        if ($item) { $evidence.registry += @{ key = $key; version = [string]$item.pv } }
    }
    $candidates = @(Get-RuntimeCandidates | Sort-Object { [version]$_.version } -Descending)
    $evidence.candidates = $candidates
    if ($candidates.Count -eq 0) {
        $installer = Join-Path $env:RUNNER_TEMP 'MicrosoftEdgeWebview2Setup.exe'
        Invoke-WebRequest -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $installer
        $evidence.installer = Assert-MicrosoftSignature $installer
        $process = Start-Process -FilePath $installer -ArgumentList '/silent', '/install' -PassThru
        if (!$process.WaitForExit(180000)) {
            $process.Kill()
            throw 'WebView2 runtime installation did not finish within three minutes.'
        }
        $evidence.installer.exitCode = $process.ExitCode
        # The updater may finish installing after the bootstrapper exits.
        for ($attempt = 0; $attempt -lt 30; $attempt++) {
            $candidates = @(Get-RuntimeCandidates | Sort-Object { [version]$_.version } -Descending)
            if ($candidates.Count -gt 0) { break }
            Start-Sleep -Seconds 2
        }
    }
    if ($candidates.Count -eq 0) { throw 'No installed WebView2 Runtime executable was found after provisioning.' }
    $runtime = $candidates[0]
    $evidence.runtime = [ordered]@{ version = $runtime.version; directory = $runtime.directory; binary = $runtime.binary;
        signature = (Assert-MicrosoftSignature $runtime.binary) }
    # The GUI harness isolates LOCALAPPDATA. Explicitly select the actual,
    # verified runtime so a per-user installation is still discoverable there.
    Export-CiVariable 'WEBVIEW2_BROWSER_EXECUTABLE_FOLDER' $runtime.directory
    Export-CiVariable 'ALPHAGSM_WINDOWS_WEBVIEW_EVIDENCE' $EvidenceDirectory

    $driverDirectory = Join-Path $env:RUNNER_TEMP 'alphagsm-edge-driver'
    New-Item -ItemType Directory -Force -Path $driverDirectory | Out-Null
    $archive = Join-Path $driverDirectory 'edgedriver.zip'
    $driverVersion = $runtime.version
    try {
        Invoke-WebRequest -Uri "https://msedgedriver.microsoft.com/$driverVersion/edgedriver_win64.zip" -OutFile $archive
    } catch {
        # Microsoft permits patch-version differences, but the first three
        # version components must match. Refuse a latest-major build mismatch.
        $major = $runtime.version.Split('.')[0]
        $releasePath = Join-Path $driverDirectory 'latest-release.txt'
        Invoke-WebRequest -Uri "https://msedgedriver.microsoft.com/LATEST_RELEASE_${major}_WINDOWS" -OutFile $releasePath
        # Microsoft's metadata may use UTF-16; Get-Content detects its BOM.
        $release = Get-Content -LiteralPath $releasePath -Raw
        $match = [regex]::Match($release, '\d+\.\d+\.\d+\.\d+')
        if (!$match.Success -or ($match.Value.Split('.')[0..2] -join '.') -ne ($runtime.version.Split('.')[0..2] -join '.')) {
            throw "No compatible Microsoft Edge driver was found for WebView2 $($runtime.version)."
        }
        $driverVersion = $match.Value
        Invoke-WebRequest -Uri "https://msedgedriver.microsoft.com/$driverVersion/edgedriver_win64.zip" -OutFile $archive
    }
    Expand-Archive -LiteralPath $archive -DestinationPath $driverDirectory -Force
    $driver = Join-Path $driverDirectory 'msedgedriver.exe'
    $signature = Assert-MicrosoftSignature $driver
    $driverOutput = & $driver --version
    if ($LASTEXITCODE -ne 0 -or $driverOutput -notmatch [regex]::Escape($driverVersion)) {
        throw 'Microsoft Edge driver did not report the requested version.'
    }
    $wrapper = Join-Path $driverDirectory 'alphagsm-edge-driver-logger.exe'
    & rustc --edition=2021 -O (Join-Path $PSScriptRoot 'windows-edge-driver-logger.rs') -o $wrapper
    if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $wrapper)) { throw 'Could not build the native driver diagnostic launcher.' }
    $driverLog = Join-Path $EvidenceDirectory 'msedgedriver.log'
    $evidence.driver = [ordered]@{ version = $driverVersion; binary = $driver; output = [string]$driverOutput; signature = $signature;
        diagnosticLauncher = $wrapper; log = $driverLog }
    Export-CiVariable 'ALPHAGSM_EDGE_DRIVER_BINARY' $driver
    Export-CiVariable 'ALPHAGSM_EDGE_DRIVER_LOG' $driverLog
    Export-CiVariable 'MSEDGEDRIVER_PATH' $wrapper
    $evidence.result = 'ready'
    Write-Host "WebView2 $($runtime.version): $($runtime.directory)"
    Write-Host "EdgeDriver ${driverVersion}: $driver"
} catch {
    $evidence.result = 'failed'
    $evidence.error = [string]$_
    throw
} finally {
    $evidence | ConvertTo-Json -Depth 8 | Out-File -FilePath (Join-Path $EvidenceDirectory 'provisioning.json') -Encoding utf8
}
