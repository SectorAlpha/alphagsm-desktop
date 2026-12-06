$ErrorActionPreference = 'Stop'
function Invoke-MicrosoftSupportInstaller([scriptblock]$Launch) {
    try {
        $process = & $Launch
        if ($null -eq $process) { return 1 }
        $process.WaitForExit()
        return [int]$process.ExitCode
    } catch {
        # Direct .NET launch retains the numeric Win32 exception inside the
        # invocation chain. Start-Process discards it on ShellExecute failures.
        $failure = $_.Exception
        while ($null -ne $failure) {
            if ($failure -is [System.ComponentModel.Win32Exception] -and $failure.NativeErrorCode -eq 1223) { return 1223 }
            $failure = $failure.InnerException
        }
        return 1
    }
}
function New-MicrosoftSupportStartInfo([string]$Installer,[ValidateSet('exe','msi')][string]$Kind) {
    if ($Installer.Contains('"') -or $Installer -match '[\x00-\x1f]') { throw 'Invalid installer location' }
    $info = [System.Diagnostics.ProcessStartInfo]::new()
    if ($Kind -eq 'msi') {
        $windows=[Environment]::GetFolderPath([Environment+SpecialFolder]::Windows)
        $info.FileName=[System.IO.Path]::Combine($windows,'System32','msiexec.exe')
        # Normal interactive MSI UI. No quiet, passive or license-acceptance flags.
        $info.Arguments='/i "'+$Installer+'"'
    } else {
        $info.FileName=$Installer
    }
    $info.WorkingDirectory=[System.IO.Path]::GetDirectoryName($Installer)
    $info.UseShellExecute=$true
    $info.Verb='runas'
    return $info
}
$launch = {
    $info=New-MicrosoftSupportStartInfo $env:ALPHAGSM_WINDOWS_SUPPORT_INSTALLER $env:ALPHAGSM_WINDOWS_SUPPORT_KIND
    [System.Diagnostics.Process]::Start($info)
}
exit (Invoke-MicrosoftSupportInstaller $launch)
