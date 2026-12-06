"""Read-only native diagnostic for the exact production Authenticode seam.

Downloads one checksum-pinned Microsoft package to an owned temporary folder.
It never launches the package or installs anything. Output contains fixed
metadata categories only, never certificate subjects, paths or exception text.
"""
import argparse
from contextlib import contextmanager, nullcontext
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import urllib.request


URL = "https://download.microsoft.com/download/1/6/5/165255E7-1014-4D0A-B094-B6A430A6BFFC/vcredist_x86.exe"
SIZE = 8993744
SHA256 = "99dce3c841cc6028560830f7866c9ce2928c98cf3256892ef8e6cf755147b0d8"
METADATA_SCRIPT = r"""
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new()
$record=[ordered]@{status='exception'; signerPresent=$false; cnMicrosoft=$false; organizationMicrosoft=$false; exceptionCategory=$null; exceptionType=$null; hresult=$null}
try {
    $signature=Get-AuthenticodeSignature -LiteralPath $env:ALPHAGSM_WINDOWS_SUPPORT_INSTALLER
    $record.status=[string]$signature.Status
    $record.signerPresent=$null -ne $signature.SignerCertificate
    if ($record.signerPresent) {
        $record.cnMicrosoft=$signature.SignerCertificate.Subject -match '(^|,\s*)CN=Microsoft Corporation(,|$)'
        $record.organizationMicrosoft=$signature.SignerCertificate.Subject -match '(^|,\s*)O=Microsoft Corporation(,|$)'
    }
} catch {
    $record.exceptionCategory=[string]$_.CategoryInfo.Category
    $record.exceptionType=$_.Exception.GetBaseException().GetType().Name
    $record.hresult=$_.Exception.GetBaseException().HResult
}
[Console]::Write(($record | ConvertTo-Json -Compress))
"""


def embedded_signature_script(source):
    match = re.search(r'const SIGNATURE_SCRIPT: &str = ("(?:[^"\\]|\\.)*");', source.read_text())
    if match is None:
        raise ValueError("missing-production-signature-script")
    return json.loads(match.group(1))


def safe_metadata(output):
    try:
        value = json.loads(output[:8192])
        if not isinstance(value, dict):
            value = {}
    except (ValueError, TypeError):
        value = {}
    allowed = {
        "status": {"Valid", "UnknownError", "NotSigned", "HashMismatch", "NotTrusted", "NotSupportedFileFormat", "Incompatible", "exception"},
        "exceptionCategory": {"NotSpecified", "ObjectNotFound", "InvalidArgument", "PermissionDenied", "SecurityError", "ResourceUnavailable", "OpenError", "ReadError", "InvalidOperation", "OperationStopped", "NotImplemented"},
        "exceptionType": {"ParameterBindingException", "CommandNotFoundException", "RuntimeException", "IOException", "UnauthorizedAccessException", "Win32Exception", "NotSupportedException", "FileNotFoundException", "SecurityException", "CryptographicException"},
    }
    result = {key: value.get(key) if value.get(key) in choices else (None if value.get(key) is None else "other") for key, choices in allowed.items()}
    for key in ("signerPresent", "cnMicrosoft", "organizationMicrosoft"):
        result[key] = value.get(key) if type(value.get(key)) is bool else False
    code = value.get("hresult")
    result["hresult"] = code if type(code) is int and -(2**31) <= code < 2**32 else None
    return result


@contextmanager
def rust_read_lock(path):
    """Match std::fs::OpenOptions::read(true).share_mode(FILE_SHARE_READ)."""
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    create = kernel.CreateFileW
    create.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    create.restype = wintypes.HANDLE
    close = kernel.CloseHandle
    close.argtypes = [wintypes.HANDLE]
    close.restype = wintypes.BOOL
    handle = create(str(path), 0x80000000, 1, None, 3, 0x80, None)
    if handle == ctypes.c_void_p(-1).value:
        raise OSError("read-lock-unavailable")
    try:
        yield
    finally:
        close(handle)


def execute(shell, script, installer, metadata=False, clean_module_path=False, trusted_module_path=None):
    started = time.monotonic()
    environment = {**os.environ, "ALPHAGSM_WINDOWS_SUPPORT_INSTALLER": str(installer)}
    if clean_module_path or trusted_module_path is not None:
        environment = {key: value for key, value in environment.items() if key.casefold() != "psmodulepath"}
    if trusted_module_path is not None:
        environment["PSModulePath"] = str(trusted_module_path)
    try:
        result = subprocess.run(
            [str(shell), "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
            env=environment,
            stdin=subprocess.DEVNULL, capture_output=True, timeout=45,
            creationflags=0x08000000,
        )
        record = {"exitCode": result.returncode, "stdoutBytes": len(result.stdout), "stderrBytes": len(result.stderr), "timedOut": False}
        if metadata:
            record["metadata"] = safe_metadata(result.stdout.decode("utf-8-sig", errors="replace"))
    except subprocess.TimeoutExpired:
        record = {"exitCode": None, "timedOut": True}
    record["elapsedSeconds"] = round(time.monotonic() - started, 3)
    return record


def collect():
    if os.name != "nt" or os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
        raise RuntimeError("github-hosted-windows-only")
    source = Path(__file__).resolve().parents[2] / "src-tauri/src/alphagsm/windows_terraria.rs"
    actual_script = embedded_signature_script(source)
    windows = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    if not windows.is_file():
        raise RuntimeError("windows-powershell-unavailable")
    shells = [
        ("windows-powershell", windows, False, None),
        ("windows-powershell-clean-module-path", windows, True, None),
        ("windows-powershell-windows-module-path", windows, False, windows.parent / "Modules"),
    ]
    modern = shutil.which("pwsh")
    if modern:
        shells.append(("powershell-core", Path(modern), False, None))
    records = []
    with tempfile.TemporaryDirectory(prefix="alphagsm signature probe ") as temporary:
        installer = Path(temporary) / "microsoft-support.exe"
        with urllib.request.urlopen(URL, timeout=45) as response, installer.open("xb") as destination:
            if not response.url.startswith("https://"):
                raise RuntimeError("insecure-download-redirect")
            payload = response.read(SIZE + 1)
            if len(payload) != SIZE or hashlib.sha256(payload).hexdigest() != SHA256:
                raise RuntimeError("package-integrity-failed")
            destination.write(payload)
        for label, shell, clean_module_path, trusted_module_path in shells:
            for mode in ("unlocked-before", "read-locked", "unlocked-after"):
                with rust_read_lock(installer) if mode == "read-locked" else nullcontext():
                    records.append({
                        "shell": label, "mode": mode,
                        "actualProductionScript": execute(shell, actual_script, installer, clean_module_path=clean_module_path, trusted_module_path=trusted_module_path),
                        "safeMetadataProbe": execute(shell, METADATA_SCRIPT, installer, metadata=True, clean_module_path=clean_module_path, trusted_module_path=trusted_module_path),
                    })
    return {"schemaVersion": 1, "package": "vc2010-sp1-x86", "packageIntegrityVerified": True, "ownedTemporaryDirectoryRemoved": True, "observations": records}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("windows-signature-probe.json"))
    args = parser.parse_args()
    try:
        report = collect()
        code = 0
    except Exception as error:
        report = {"schemaVersion": 1, "result": "diagnostic-unavailable", "errorType": type(error).__name__ if type(error) in (RuntimeError, ValueError, OSError, TimeoutError) else "other"}
        code = 1
    args.output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report))
    return code


if __name__ == "__main__":
    raise SystemExit(main())
