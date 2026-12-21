#!/usr/bin/env python3
"""Install a release distributable on a disposable native runner and observe its GUI."""
import argparse
from contextlib import contextmanager
import ctypes
import hashlib
import json
import os
from pathlib import Path
import platform
import plistlib
import shutil
import subprocess
import tempfile
import time
from uuid import UUID

HERE = Path(__file__).resolve().parent
BUNDLES = HERE.parent / "src-tauri/target/release/bundle"
PATTERNS = {"nsis": "*-setup.exe", "msi": "*.msi", "dmg": "*.dmg"}


def find_artifact(root, kind):
    files = sorted(path for path in (root / kind).glob(PATTERNS[kind]) if path.is_file())
    if len(files) != 1:
        raise ValueError(f"Expected exactly one {kind} artifact, found {files}")
    return files[0]


def check_target(target, kind, system, machine):
    os_name = {"Windows": "windows", "Darwin": "macos"}.get(system)
    arch = {"amd64": "x86_64", "x86_64": "x86_64", "arm64": "aarch64",
            "aarch64": "aarch64"}.get(machine.lower())
    if target != f"{os_name}-{arch}" or (kind == "dmg") != (system == "Darwin"):
        raise ValueError(f"{target}/{kind} requires its native runner, got {system} {machine}")


def check_pe(binary, target):
    with binary.open("rb") as stream:
        if stream.read(2) != b"MZ":
            raise ValueError("Installed binary has no DOS header")
        stream.seek(60)
        offset = int.from_bytes(stream.read(4), "little")
        stream.seek(offset)
        if stream.read(4) != b"PE\0\0":
            raise ValueError("Installed binary has no PE header")
        machine = int.from_bytes(stream.read(2), "little")
    expected = {"windows-x86_64": 0x8664, "windows-aarch64": 0xaa64}[target]
    if machine != expected:
        raise ValueError(f"Installed PE machine {machine:#x}, expected {expected:#x}")


def run(arguments, timeout=120, **kwargs):
    return subprocess.run(arguments, check=True, timeout=timeout, **kwargs)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def msi_component_path(codes):
    # Bind the actual Win32 signature. COM's indexed ComponentPath property
    # can reject PowerShell-wrapped GUID strings with DISP_E_TYPEMISMATCH.
    get_path = ctypes.WinDLL("msi").MsiGetComponentPathW
    get_path.argtypes = [ctypes.c_wchar_p, ctypes.c_wchar_p, ctypes.POINTER(ctypes.c_wchar),
                         ctypes.POINTER(ctypes.c_uint32)]
    get_path.restype = ctypes.c_int
    product = "{" + str(UUID(codes["product"])).upper() + "}"
    component = "{" + str(UUID(codes["component"])).upper() + "}"
    path = ctypes.create_unicode_buffer(32768)
    size = ctypes.c_uint32(len(path))
    state = get_path(product, component, path, ctypes.byref(size))
    if state != 3:  # INSTALLSTATE_LOCAL
        raise ValueError(f"MSI component {component} for product {product} returned install state {state}")
    binary = Path(path.value)
    if not binary.is_absolute() or binary.name.lower() != "alphagsm-desktop.exe" or not binary.is_file():
        raise ValueError(f"Windows Installer returned an invalid executable for {product}: {binary}")
    return binary


@contextmanager
def install_windows(artifact, kind, root):
    destination = root / "installed"
    if kind == "msi":
        msi = Path(os.environ["SystemRoot"]) / "System32/msiexec.exe"
        run([msi, "/i", artifact, "/qn", "/norestart", f"INSTALLDIR={destination}"], timeout=300)
        uninstall = [msi, "/x", artifact, "/qn", "/norestart"]
    else:
        # NSIS requires the destination as the last argument, without quotes.
        run(subprocess.list2cmdline([str(artifact), "/S"]) + f" /D={destination}", timeout=300)
        uninstall = subprocess.list2cmdline([str(destination / "uninstall.exe"), "/S"]) + f" _?={destination}"
    try:
        if kind == "msi":
            powershell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
            location = run([powershell, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                            "-File", HERE / "locate-installed-msi.ps1", "-Artifact", artifact],
                           stdout=subprocess.PIPE, encoding="utf-8")
            yield msi_component_path(json.loads(location.stdout))
        else:
            yield destination / "alphagsm-desktop.exe"
    finally:
        run(uninstall, timeout=300)


@contextmanager
def install_macos(artifact, root):
    mount = root / "volume"
    mount.mkdir()
    # Reserve only our app name. Refuse to replace anything at that path.
    destination = Path("/Applications/alphagsm-desktop.app")
    destination.mkdir()
    try:
        run(["hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", mount, artifact])
        try:
            run(["ditto", mount / destination.name, destination], timeout=300)
        finally:
            run(["hdiutil", "detach", mount])
        with (destination / "Contents/Info.plist").open("rb") as stream:
            info = plistlib.load(stream)
        if info["CFBundleIdentifier"] != "net.sector-alpha.alphagsm.desktop":
            raise ValueError("Installed app has the wrong bundle identifier")
        name = info["CFBundleExecutable"]
        if not name or Path(name).name != name:
            raise ValueError("Invalid executable name in the installed bundle")
        yield destination / "Contents/MacOS" / name
    finally:
        shutil.rmtree(destination)


def check_observation(observed, pid, binary, kind):
    window_key = "windowId" if kind == "dmg" else "windowHandle"
    if observed.get("pid") != pid or not observed.get(window_key):
        raise ValueError("Window receipt did not identify the launched process and its window")
    if observed.get("heading") != "Server Library" or not binary.samefile(observed["executable"]):
        raise ValueError("Window receipt did not verify the installed binary and rendered library")


def launch(binary, kind, target, root):
    home = root / "profile"
    home.mkdir()
    env = {**os.environ, "HOME": str(home), "ALPHAGSM_CONFIG_LOCATION": str(home / "alpha.conf"),
           "ALPHAGSM_USERCONFIG_LOCATION": str(home / "user.conf")}
    if kind == "dmg":
        arch = "arm64" if target == "macos-aarch64" else "x86_64"
        run(["lipo", binary, "-verify_arch", arch])
        observer = root / "observe-window"
        run(["xcrun", "swiftc", HERE / "observe-installed-macos.swift", "-o", observer], timeout=180)
        env["CFFIXED_USER_HOME"] = str(home)
    else:
        check_pe(binary, target)
        env.update(USERPROFILE=str(home), APPDATA=str(home / "roaming"), LOCALAPPDATA=str(home / "local"),
                   TAURI_WEBVIEW_AUTOMATION="true", WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=0",
                   WEBVIEW2_USER_DATA_FOLDER=str(home / "webview"))
        for name in ("APPDATA", "LOCALAPPDATA", "WEBVIEW2_USER_DATA_FOLDER"):
            Path(env[name]).mkdir()
    with subprocess.Popen([binary], cwd=home, env=env) as app:
        try:
            if kind == "dmg":
                result = run([observer, str(app.pid), binary, root / "window.png"],
                             capture_output=True, text=True, timeout=95)
            else:
                result = run(["node", HERE / "observe-installed-windows.mjs", str(app.pid), binary,
                              home / "webview"], capture_output=True, text=True, timeout=100)
            observed = json.loads(result.stdout)
            if app.poll() is not None:
                raise RuntimeError(f"Installed app exited during observation ({app.returncode})")
            check_observation(observed, app.pid, binary, kind)
            return observed
        except subprocess.CalledProcessError as exc:
            raise RuntimeError(f"Installed window observer failed: {exc.stderr}") from exc
        finally:
            if app.poll() is None:
                if kind == "dmg":
                    app.terminate()
                else:
                    taskkill = Path(os.environ["SystemRoot"]) / "System32/taskkill.exe"
                    subprocess.run([taskkill, "/pid", str(app.pid), "/t", "/f"], timeout=20)
                try:
                    app.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    app.kill()
                    app.wait(timeout=10)


def cleanup_temporary(temporary):
    # ARM Windows can briefly hold the NSIS uninstaller image after exit.
    for attempt in range(31):
        try:
            temporary.cleanup()
            return
        except PermissionError as exc:
            if getattr(exc, "winerror", None) not in (5, 32, 33) or attempt == 30:
                raise
            time.sleep(0.5)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True, choices=("macos-aarch64", "macos-x86_64", "windows-x86_64", "windows-aarch64"))
    parser.add_argument("--format", required=True, choices=PATTERNS)
    parser.add_argument("--artifact", type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    receipt = {"target": args.target, "format": args.format, "passed": False}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    try:
        check_target(args.target, args.format, platform.system(), platform.machine())
        if os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
            raise ValueError("This installation check requires a disposable GitHub-hosted runner")
        artifact = (args.artifact or find_artifact(BUNDLES, args.format)).resolve(strict=True)
        if not artifact.match(PATTERNS[args.format]):
            raise ValueError(f"Unexpected {args.format} file: {artifact.name}")
        receipt.update(artifact=artifact.name, sha256=digest(artifact))
        temporary = tempfile.TemporaryDirectory(prefix="alphagsm-release-", dir=os.environ["RUNNER_TEMP"])
        try:
            root = Path(temporary.name)
            installation = (install_macos(artifact, root) if args.format == "dmg"
                            else install_windows(artifact, args.format, root))
            with installation as binary:
                receipt.update(installedBinary=str(binary), installedSha256=digest(binary))
                receipt["window"] = launch(binary, args.format, args.target, root)
        finally:
            cleanup_temporary(temporary)
        receipt["passed"] = True
    except Exception as exc:
        receipt["error"] = str(exc)
        raise
    finally:
        args.output.write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
