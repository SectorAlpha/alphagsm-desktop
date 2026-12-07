param([Parameter(Mandatory)][string]$Artifact)

# WiX may resolve INSTALLDIR from a previous installation. Ask Windows
# Installer for this exact package's registered executable component.
$ErrorActionPreference = 'Stop'
$installer = New-Object -ComObject WindowsInstaller.Installer
$database = $installer.OpenDatabase($Artifact, 0)

function Get-Scalar([string]$Query) {
    $view = $database.OpenView($Query)
    try {
        $view.Execute()
        $record = $view.Fetch()
        if (!$record) { throw "The expected row is missing from the MSI: $Query" }
        return $record.StringData(1)
    } finally {
        $view.Close()
    }
}

$product = Get-Scalar 'SELECT `Value` FROM `Property` WHERE `Property` = ''ProductCode'''
$component = Get-Scalar 'SELECT `ComponentId` FROM `Component` WHERE `Component` = ''Path'' AND `KeyPath` = ''Path'''
$binary = $installer.GetType().InvokeMember('ComponentPath', 'GetProperty', $null, $installer, @($product, $component))
if (![IO.Path]::IsPathRooted($binary) -or [IO.Path]::GetFileName($binary) -ine 'alphagsm-desktop.exe' -or
    !(Test-Path -LiteralPath $binary -PathType Leaf)) {
    throw "Windows Installer has no installed executable for product $product and component $component"
}
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Write-Output $binary
