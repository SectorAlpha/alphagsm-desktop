$ErrorActionPreference = 'Stop'
function Read-XnaAssemblyName([string]$Path) {
    # Metadata only: never load/jit an x86 assembly into this app's process.
    [System.Reflection.AssemblyName]::GetAssemblyName($Path)
}
function Read-XnaFileVersion([string]$Path) {
    $info=[System.Diagnostics.FileVersionInfo]::GetVersionInfo($Path)
    [version]::new($info.FileMajorPart,$info.FileMinorPart,$info.FileBuildPart,$info.FilePrivatePart)
}
function Test-XnaX86Image([string]$Path) {
    $stream=[System.IO.File]::OpenRead($Path)
    try {
        $reader=[System.IO.BinaryReader]::new($stream)
        $header=$reader.ReadBytes(64)
        if ($header.Length -ne 64 -or $header[0] -ne 77 -or $header[1] -ne 90) { return $false }
        $offset=[BitConverter]::ToUInt32($header,60)
        if ($offset -gt 1048576) { return $false }
        $stream.Position=$offset
        return $reader.ReadUInt32() -eq 17744 -and $reader.ReadUInt16() -eq 332
    } finally { $stream.Dispose() }
}
function Get-XnaSupportState([string]$GacRoot,[string]$NativeFile) {
    $required=@('Microsoft.Xna.Framework','Microsoft.Xna.Framework.Game','Microsoft.Xna.Framework.Graphics','Microsoft.Xna.Framework.Xact')
    $minimum=[version]'4.0.30901.0'
    foreach ($name in $required) {
        $file=Join-Path (Join-Path (Join-Path $GacRoot $name) 'v4.0_4.0.0.0__842cf8be1de50553') ($name+'.dll')
        if (!(Test-Path -LiteralPath $file -PathType Leaf)) { return 'missing' }
        try {
            $identity=Read-XnaAssemblyName $file
            $token=[BitConverter]::ToString($identity.GetPublicKeyToken()).Replace('-','').ToLowerInvariant()
            $version=Read-XnaFileVersion $file
            if ($identity.Name -ne $name -or $identity.Version -ne [version]'4.0.0.0' -or $token -ne '842cf8be1de50553' -or !(Test-XnaX86Image $file) -or $version.Major -ne 4 -or $version.Minor -ne 0 -or $version -lt $minimum) { return 'unverified' }
        } catch { return 'unverified' }
    }
    if (!(Test-Path -LiteralPath $NativeFile -PathType Leaf)) { return 'missing' }
    try {
        $version=Read-XnaFileVersion $NativeFile
        if (!(Test-XnaX86Image $NativeFile) -or $version.Major -ne 4 -or $version.Minor -ne 0 -or $version -lt $minimum) { return 'unverified' }
    } catch { return 'unverified' }
    return 'ready'
}
try {
    [Console]::OutputEncoding=[Text.UTF8Encoding]::new()
    $gac=Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::Windows)) 'Microsoft.NET/assembly/GAC_32'
    $native=Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::CommonProgramFilesX86)) 'Microsoft Shared/XNA/Framework/v4.0/XnaNative.dll'
    [Console]::Write((Get-XnaSupportState $gac $native))
} catch { [Console]::Write('unverified') }
