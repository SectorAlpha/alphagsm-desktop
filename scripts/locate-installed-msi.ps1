param([Parameter(Mandatory)][string]$Artifact)

# Read the identifiers used by the native Windows Installer component lookup.
$ErrorActionPreference = 'Stop'
$installer = New-Object -ComObject WindowsInstaller.Installer
$database = $installer.OpenDatabase($Artifact, 0)

function Get-Scalar([string]$Query) {
    $view = $database.OpenView($Query)
    try {
        [void]$view.Execute()
        $record = $view.Fetch()
        if (!$record) { throw "The expected row is missing from the MSI: $Query" }
        return [string]$record.StringData(1)
    } finally {
        [void]$view.Close()
    }
}

$product = Get-Scalar 'SELECT `Value` FROM `Property` WHERE `Property` = ''ProductCode'''
$component = Get-Scalar 'SELECT `ComponentId` FROM `Component` WHERE `Component` = ''Path'' AND `KeyPath` = ''Path'''
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
@{ product = $product; component = $component } | ConvertTo-Json -Compress
