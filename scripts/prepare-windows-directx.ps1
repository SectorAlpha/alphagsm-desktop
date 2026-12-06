param([string]$OutputPath)

# Disposable CI only. Desktop installation uses Microsoft's interactive UI.
# https://www.microsoft.com/en-us/download/details.aspx?id=8109
# https://learn.microsoft.com/windows/win32/dxtecharts/directx-setup-for-game-developers
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$script:DirectXPackage = [ordered]@{
    version = '9.29.1974.1'
    url = 'https://download.microsoft.com/download/8/4/a/84a35bf1-dafe-4ae8-82af-ad2ae20b6b14/directx_Jun2010_redist.exe'
    bytes = 100275120
    sha256 = '053f76dcbb28802e23341b6a787e3b0791c0fa5c8d4d011b1044172dbf89c73b'
}
$script:DirectXSetupPins = @{
    'DXSETUP.exe' = @{ bytes=517976; sha256='8f47d7121ef6532ad9ad9901e44e237f5c30448b752028c58a9d19521414e40d' }
    'DSETUP.dll' = @{ bytes=95576; sha256='2a61679eeedabf7d0d0ac14e5447486575622d6b7cfa56f136c1576ff96da21f' }
    'dsetup32.dll' = @{ bytes=1566040; sha256='fb0e534f9b0926e518f1c2980640dfd29f14217cdfa37cf3a0c13349127ed9a8' }
}

function Assert-DirectXCiRunner {
    if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or
        $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or [Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
        throw 'Silent DirectX preparation is restricted to disposable Windows GitHub Actions runners.'
    }
}

function Assert-DirectXMicrosoftSignatureMetadata([string]$Status, [string]$Subject) {
    if ($Status -ne 'Valid' -or $Subject -notmatch '(^|,\s*)CN=Microsoft Corporation(,|$)' -or
        $Subject -notmatch '(^|,\s*)O=Microsoft Corporation(,|$)') {
        throw 'The DirectX installer requires a valid Microsoft Corporation Authenticode signature.'
    }
}

function Assert-DirectXMicrosoftSignature([string]$Path) {
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    $subject = if ($signature.SignerCertificate) { $signature.SignerCertificate.Subject } else { '' }
    Assert-DirectXMicrosoftSignatureMetadata -Status ([string]$signature.Status) -Subject $subject
    return [ordered]@{ status=[string]$signature.Status; publisher=$subject }
}

function Assert-DirectXPackageMetadata([long]$Bytes, [string]$Sha256) {
    if ($Bytes -ne $script:DirectXPackage.bytes -or $Sha256 -ne $script:DirectXPackage.sha256) {
        throw 'The DirectX download does not match the pinned Microsoft package.'
    }
}

function Assert-DirectXPackage([string]$Path) {
    $bytes = (Get-Item -LiteralPath $Path).Length
    $hash = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
    Assert-DirectXPackageMetadata -Bytes $bytes -Sha256 $hash
    return Assert-DirectXMicrosoftSignature $Path
}

function Assert-DirectXFilePin([string]$Name, [long]$Bytes, [string]$Sha256) {
    $pin = $script:DirectXSetupPins[$Name]
    if (!$pin -or $Bytes -ne $pin.bytes -or $Sha256 -ne $pin.sha256) {
        throw 'An extracted DirectX setup file does not match the verified Microsoft package.'
    }
}

function Assert-DirectXOwnedPath([string]$Root, [string]$Path) {
    $rootPath = [IO.Path]::GetFullPath($Root)
    $target = [IO.Path]::GetFullPath($Path)
    $rootItem = Get-Item -LiteralPath $rootPath -Force
    if (!$rootItem.PSIsContainer -or ($rootItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $rootItem.Name -notlike 'alphagsm-directx-*' -or
        ![string]::Equals($rootItem.Parent.FullName, [IO.Path]::GetFullPath($env:RUNNER_TEMP), [StringComparison]::OrdinalIgnoreCase)) {
        throw 'DirectX extraction requires its owned temporary directory.'
    }
    $marker = Join-Path $rootPath '.alphagsm-directx-ci'
    $markerItem = Get-Item -LiteralPath $marker -Force
    if ($markerItem.PSIsContainer -or ($markerItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        [IO.File]::ReadAllText($marker) -ne 'owned-directx-june2010') { throw 'The DirectX temporary ownership marker is invalid.' }
    $relative = [IO.Path]::GetRelativePath($rootPath, $target)
    if ([IO.Path]::IsPathRooted($relative) -or $relative -eq '..' -or $relative.StartsWith('../') -or $relative.StartsWith('..\')) {
        throw 'DirectX extraction escaped its owned temporary directory.'
    }
    $current = $rootPath
    foreach ($part in $relative.Split([char[]]@('/', '\'), [StringSplitOptions]::RemoveEmptyEntries)) {
        if ($part -eq '.') { continue }
        $current = Join-Path $current $part
        if ((Get-Item -LiteralPath $current -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw 'DirectX extraction must not traverse a symbolic link or junction.'
        }
    }
}

function Assert-DirectXExtractedSetup([string]$Root, [string]$Directory) {
    Assert-DirectXOwnedPath -Root $Root -Path $Directory
    # The pinned package extracts a flat directory. Reject redirections before
    # DXSETUP loads its adjacent setup DLLs and signed component cabinets.
    foreach ($file in Get-ChildItem -LiteralPath $Directory -Force) {
        Assert-DirectXOwnedPath -Root $Root -Path $file.FullName
        if ($file.PSIsContainer) { throw 'Unexpected directory in the DirectX setup payload.' }
    }
    foreach ($name in $script:DirectXSetupPins.Keys) {
        $path = Join-Path $Directory $name
        Assert-DirectXFilePin -Name $name -Bytes (Get-Item -LiteralPath $path).Length -Sha256 (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
    }
    return Assert-DirectXMicrosoftSignature (Join-Path $Directory 'DXSETUP.exe')
}

function Get-DirectXPeMachine([string]$Path) {
    $stream = [IO.File]::OpenRead($Path)
    try {
        $reader = [IO.BinaryReader]::new($stream)
        if ($stream.Length -lt 64 -or $reader.ReadUInt16() -ne 0x5a4d) { return $null }
        $stream.Position = 0x3c
        $offset = $reader.ReadUInt32()
        if ($offset -gt $stream.Length - 6) { return $null }
        $stream.Position = $offset
        if ($reader.ReadUInt32() -ne 0x00004550) { return $null }
        return $reader.ReadUInt16()
    } finally { $stream.Dispose() }
}

function Get-DirectXRuntimeInDirectory([string]$Directory, [scriptblock]$VersionReader = {
    param($Path)
    $v = [Diagnostics.FileVersionInfo]::GetVersionInfo($Path)
    return [version]::new($v.FileMajorPart, $v.FileMinorPart, $v.FileBuildPart, $v.FilePrivatePart)
}) {
    $files = @()
    foreach ($component in @(@{name='d3dx9_41.dll'; version='9.26.952.2844'}, @{name='X3DAudio1_7.dll'; version='9.28.1886.0'})) {
        $path = Join-Path $Directory $component.name
        $file = [ordered]@{ name=$component.name; exists=(Test-Path -LiteralPath $path -PathType Leaf); machine=$null; version=$null; ready=$false }
        if ($file.exists) {
            $file.machine = Get-DirectXPeMachine $path
            $version = & $VersionReader $path
            if ($version) {
                $file.version = $version.ToString()
                $file.ready = $file.machine -eq 0x14c -and $version.Major -eq 9 -and $version -ge [version]$component.version
            }
        }
        $files += $file
    }
    return [ordered]@{ ready=@($files | Where-Object { !$_.ready }).Count -eq 0; files=$files }
}

function Get-DirectXRuntime {
    $windows = [Environment]::GetFolderPath([Environment+SpecialFolder]::Windows)
    $system = Join-Path $windows $(if ([Environment]::Is64BitOperatingSystem) { 'SysWOW64' } else { 'System32' })
    return Get-DirectXRuntimeInDirectory $system
}

function Invoke-DirectXOwnedProcess([string]$Path, [string[]]$Arguments, [string]$WorkingDirectory) {
    $process = Start-Process -FilePath $Path -ArgumentList $Arguments -WorkingDirectory $WorkingDirectory -PassThru
    if (!$process.WaitForExit(180000)) {
        & (Join-Path $env:SystemRoot 'System32/taskkill.exe') /PID $process.Id /T /F | Out-Null
        throw 'The owned DirectX setup process did not finish within three minutes.'
    }
    $process.Refresh()
    return $process.ExitCode
}

function Prepare-DirectXCiPrerequisite([string]$OutputPath) {
    Assert-DirectXCiRunner
    if (!$OutputPath) { $OutputPath = Join-Path $env:GITHUB_WORKSPACE 'windows-directx-prerequisite.json' }
    $OutputPath = [IO.Path]::GetFullPath($OutputPath)
    New-Item -ItemType Directory -Force -Path ([IO.Path]::GetDirectoryName($OutputPath)) | Out-Null
    $report = [ordered]@{ schemaVersion=1; prerequisite='directx-june2010-x86'; result='failed'; restartRequired=$false;
        package=$script:DirectXPackage; packageSignature=$null; setupSignature=$null; extractionExitCode=$null; installerExitCode=$null; before=$null; after=$null }
    $directory = $null
    $locks = @()
    try {
        $report.before = Get-DirectXRuntime
        if ($report.before.ready) { $report.after=$report.before; $report.result='ready'; return }
        $directory = Join-Path $env:RUNNER_TEMP ('alphagsm-directx-' + [Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $directory | Out-Null
        [IO.File]::WriteAllText((Join-Path $directory '.alphagsm-directx-ci'), 'owned-directx-june2010')
        $extracted = Join-Path $directory 'extracted'
        New-Item -ItemType Directory -Path $extracted | Out-Null
        Assert-DirectXOwnedPath -Root $directory -Path $extracted
        $archive = Join-Path $directory 'directx_Jun2010_redist.exe'
        Invoke-WebRequest -Uri $script:DirectXPackage.url -OutFile $archive
        $locks += [IO.File]::Open($archive, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
        $report.packageSignature = Assert-DirectXPackage $archive
        $report.extractionExitCode = Invoke-DirectXOwnedProcess -Path $archive -Arguments @('/Q', '/C', ('/T:"{0}"' -f $extracted)) -WorkingDirectory $extracted
        if ($report.extractionExitCode -ne 0) { throw 'The verified DirectX package could not be extracted.' }
        Assert-DirectXOwnedPath -Root $directory -Path $extracted
        foreach ($name in $script:DirectXSetupPins.Keys) {
            $path = Join-Path $extracted $name
            Assert-DirectXOwnedPath -Root $directory -Path $path
            $locks += [IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
        }
        $report.setupSignature = Assert-DirectXExtractedSetup -Root $directory -Directory $extracted
        $report.installerExitCode = Invoke-DirectXOwnedProcess -Path (Join-Path $extracted 'DXSETUP.exe') -Arguments @('/silent') -WorkingDirectory $extracted
        # DirectSetup's legacy restart result and Windows installer restart
        # codes are all conservatively blocked; only zero permits a game test.
        $report.restartRequired = $report.installerExitCode -in @(1, 3010, 1641)
        if ($report.installerExitCode -ne 0 -and !$report.restartRequired) { throw "DirectX setup failed with exit code $($report.installerExitCode)." }
        $report.after = Get-DirectXRuntime
        if ($report.restartRequired) { $report.result='restart-required'; throw 'DirectX setup requested a restart; the game test cannot continue.' }
        if (!$report.after.ready) { throw 'The required x86 DirectX components were not detected after setup.' }
        $report.result = 'ready'
        Write-Host 'Verified Terraria legacy DirectX x86 support is ready.'
    } catch { $report.error=[string]$_; throw }
    finally {
        foreach ($handle in $locks) { $handle.Dispose() }
        if ($directory) {
            try {
                Assert-DirectXOwnedPath -Root $directory -Path $directory
                Remove-Item -LiteralPath $directory -Recurse -Force
            } catch { $report.result='failed'; $report.cleanupCategory='owned-directory-cleanup'; throw }
            finally { $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $OutputPath -Encoding utf8 }
        } else { $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $OutputPath -Encoding utf8 }
    }
}

if ($MyInvocation.InvocationName -ne '.') { Prepare-DirectXCiPrerequisite -OutputPath $OutputPath }
