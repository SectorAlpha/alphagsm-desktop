param(
    [string]$Repository = $env:GITHUB_WORKSPACE,
    [string]$EvidenceDirectory = (Join-Path $env:GITHUB_WORKSPACE 'windows-webview-diagnostics')
)

# Run only on a disposable hosted CI runner. Validate the real NSIS artifact and
# use its installed executable/resources for the native GUI acceptance journey.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'This silent installer check is restricted to disposable Windows GitHub Actions runners.'
}
New-Item -ItemType Directory -Force -Path $EvidenceDirectory | Out-Null
$destination = Join-Path $env:RUNNER_TEMP ("alphagsm-installed-" + [guid]::NewGuid().ToString('N'))
$evidence = [ordered]@{ result = 'installing'; destination = $destination; installer = $null; installedBinary = $null; runtimePack = $null; files = @() }

try {
    $installers = @(Get-ChildItem -LiteralPath (Join-Path $Repository 'src-tauri/target/release/bundle/nsis') -Filter '*_x64-setup.exe' -File)
    if ($installers.Count -ne 1) { throw "Expected one Windows x64 NSIS installer, found $($installers.Count)." }
    $installer = $installers[0].FullName
    $evidence.installer = [ordered]@{ file = $installer; sha256 = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant() }
    $stdout = Join-Path $EvidenceDirectory 'installer.stdout.log'
    $stderr = Join-Path $EvidenceDirectory 'installer.stderr.log'
    # NSIS requires /D last, with no embedded quotes, even for directories with
    # spaces. Keep its normal CRC verification enabled.
    # https://nsis.sourceforge.io/Docs/Chapter3.html#installerusage
    $process = Start-Process -FilePath $installer -ArgumentList "/S /D=$destination" -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    if (!$process.WaitForExit(300000)) {
        & (Join-Path $env:SystemRoot 'System32/taskkill.exe') /PID $process.Id /T /F | Out-Null
        throw 'The CI installer did not finish within five minutes.'
    }
    $process.Refresh()
    $evidence.installer.exitCode = $process.ExitCode
    if ($process.ExitCode -ne 0) { throw "The NSIS installer failed with exit code $($process.ExitCode)." }

    $builtBinary = Join-Path $Repository 'src-tauri/target/release/alphagsm-desktop.exe'
    $installedBinary = Join-Path $destination 'alphagsm-desktop.exe'
    if (!(Test-Path -LiteralPath $installedBinary -PathType Leaf)) { throw 'The NSIS installer did not create the expected installed desktop executable.' }
    $binaryHash = (Get-FileHash -LiteralPath $installedBinary -Algorithm SHA256).Hash.ToLowerInvariant()
    $verificationFile = Join-Path $EvidenceDirectory 'installed-binary.json'
    & python (Join-Path $PSScriptRoot 'verify-windows-installed-binary.py') --built $builtBinary --installed $installedBinary --output $verificationFile
    $verificationExit = $LASTEXITCODE
    $verification = Get-Content -LiteralPath $verificationFile -Raw | ConvertFrom-Json
    $evidence.installedBinary = [ordered]@{ file = $installedBinary; sha256 = $binaryHash; verification = $verification }
    if ($verificationExit -ne 0 -or $verification.result -ne 'verified') { throw 'The installed executable differs beyond the known Tauri NSIS marker patch. See installed-binary.json.' }

    $manifests = @(
        (Join-Path $destination 'resources/runtime-packs/manifest.json'),
        (Join-Path $destination 'runtime-packs/manifest.json')
    ) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf }
    $manifests = @($manifests)
    if ($manifests.Count -ne 1) { throw 'The installed app does not contain exactly one bundled runtime-pack manifest at its resource location.' }
    $manifest = Get-Content -LiteralPath $manifests[0] -Raw | ConvertFrom-Json
    $packs = @($manifest.packs)
    if ($manifest.schemaVersion -ne 1 -or $packs.Count -ne 1 -or $packs[0].target -ne 'windows-x86_64') {
        throw 'The installed runtime manifest does not describe this Windows x64 build.'
    }
    $pack = $packs[0]
    if ([IO.Path]::GetFileName([string]$pack.archive) -ne $pack.archive -or $pack.archive -match '[\\/:]') {
        throw 'The installed runtime manifest contains an unsafe archive name.'
    }
    $archive = Join-Path (Split-Path -Parent $manifests[0]) $pack.archive
    if (!(Test-Path -LiteralPath $archive -PathType Leaf) -or (Get-Item -LiteralPath $archive).Length -ne $pack.archiveBytes) {
        throw 'The installed runtime archive is missing or truncated.'
    }
    $archiveHash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($archiveHash -ne $pack.sha256) { throw 'The installed runtime archive does not match its bundled manifest.' }
    $evidence.runtimePack = [ordered]@{ manifest = $manifests[0]; archive = $archive; version = $pack.version; sha256 = $archiveHash }
    foreach ($helper in @('game_requirements_helper.py', 'first_start_helper.py', 'server_connection_helper.py')) {
        if (!(Test-Path -LiteralPath (Join-Path $destination "resources/scripts/$helper")) -and
            !(Test-Path -LiteralPath (Join-Path $destination "scripts/$helper"))) {
            throw "The installed desktop helper is missing: $helper"
        }
    }
    "ALPHAGSM_DESKTOP_BINARY=$installedBinary" | Out-File -FilePath $env:GITHUB_ENV -Encoding utf8 -Append
    $evidence.result = 'installed-and-verified'
    Write-Host "Installed candidate executable: $installedBinary"
    Write-Host "Verified installed runtime archive: $archiveHash"
} catch {
    $evidence.result = 'failed'
    $evidence.error = [string]$_
    throw
} finally {
    if (Test-Path -LiteralPath $destination) {
        $evidence.files = @(Get-ChildItem -LiteralPath $destination -Recurse -File | ForEach-Object {
            @{ path = $_.FullName.Substring($destination.Length).TrimStart('\', '/'); bytes = $_.Length }
        })
    }
    $evidence | ConvertTo-Json -Depth 8 | Out-File -FilePath (Join-Path $EvidenceDirectory 'installer.json') -Encoding utf8
}
