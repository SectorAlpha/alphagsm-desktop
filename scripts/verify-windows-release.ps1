param(
  [Parameter(Mandatory=$true)][string]$ArtifactPath,
  [Parameter(Mandatory=$true)][string]$ExpectedPublisher,
  [Parameter(Mandatory=$true)][string]$ExpectedVersion,
  [Parameter(Mandatory=$true)][ValidateSet('application','helper','installer','uninstaller')][string]$Role,
  [Parameter(Mandatory=$true)][ValidateSet('windows-x86_64','windows-aarch64')][string]$Target
)
$ErrorActionPreference = 'Stop'
$artifact = Get-Item -LiteralPath $ArtifactPath
if ($artifact.PSIsContainer -or ($artifact.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'A regular native artifact is required' }
$architectures = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { @('arm64','x64','x86') } else { @('x64','x86') }
$tool = $null
foreach ($architecture in $architectures) {
  $tools = @(Get-ChildItem -Path "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\$architecture\signtool.exe" -ErrorAction SilentlyContinue | Sort-Object FullName)
  if ($tools.Count -gt 0) { $tool = $tools[-1].FullName; break }
}
if (-not $tool) { throw 'Windows SDK SignTool is required' }
& $tool verify /pa /all /tw /v $artifact.FullName *> $null
if ($LASTEXITCODE -ne 0) { throw 'Native release trust verification failed' }
$signature = Get-AuthenticodeSignature -LiteralPath $artifact.FullName
if ($signature.Status -ne 'Valid' -or -not $signature.TimeStamperCertificate) { throw 'Trusted timestamped native signing is required' }
if ($signature.SignerCertificate.Subject -cne $ExpectedPublisher) { throw 'Native publisher differs from the reviewed policy' }
if ($artifact.Extension -eq '.msi') {
  $installer = New-Object -ComObject WindowsInstaller.Installer
  $database = $installer.OpenDatabase($artifact.FullName, 0)
  foreach ($pair in @(@('ProductName','alphagsm-desktop'), @('ProductVersion',$ExpectedVersion))) {
    $view = $database.OpenView("SELECT ``Value`` FROM ``Property`` WHERE ``Property``='$($pair[0])'")
    $view.Execute(); $row = $view.Fetch()
    if (-not $row -or $row.StringData(1) -cne $pair[1]) { throw 'MSI product metadata differs from the accepted release' }
    $view.Close()
  }
  $template = $database.SummaryInformation(0).Property(7)
  $architecture = if ($Target -eq 'windows-aarch64') { 'Arm64' } else { 'x64' }
  if ($template.Split(';')[0] -ine $architecture) { throw 'MSI architecture differs from the accepted release' }
} else {
  $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($artifact.FullName)
  if ($info.ProductName -cne 'alphagsm-desktop' -or $info.ProductVersion -cne $ExpectedVersion) { throw 'Native product metadata differs from the accepted release' }
  $stream = [IO.File]::OpenRead($artifact.FullName)
  try {
    $reader = [IO.BinaryReader]::new($stream)
    if ($reader.ReadUInt16() -ne 0x5a4d) { throw 'Expected a PE executable' }
    $stream.Position = 60; $offset = $reader.ReadUInt32(); $stream.Position = $offset
    if ($reader.ReadUInt32() -ne 0x4550) { throw 'Expected a PE header' }
    $machine = $reader.ReadUInt16()
    # NSIS installer/uninstaller code is x86, including when its payload is ARM64.
    $expected = if ($Role -in @('installer','uninstaller')) { 0x14c } elseif ($Target -eq 'windows-aarch64') { 0xaa64 } else { 0x8664 }
    if ($machine -ne $expected) { throw 'Native executable architecture differs from its role' }
  } finally { $stream.Dispose() }
}
