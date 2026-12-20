"""Launch a specific Linux release package and inspect its real X11 window."""
import argparse
import hashlib
import json
import os
import platform
import re
import shutil
import signal
import subprocess
import tempfile
import time
from pathlib import Path


def library_visible(text):
    words = " ".join(re.findall(r"[a-z]+", text.lower()))
    return "server library" in words and "desktop" in words.split() and "local active" in words


def fuse_unavailable(text):
    return any(marker in text.lower() for marker in (
        "cannot mount appimage", "error loading libfuse.so", "fuse: device not found",
        "fusermount: mount failed", "fusermount3: mount failed",
    ))


def expected_window_executable(fmt, package, executable, env):
    if fmt != "appimage":
        return executable == Path("/usr/bin/alphagsm-desktop").resolve()
    if not env.get("APPIMAGE") or not env.get("APPDIR"):
        return False
    return (Path(env["APPIMAGE"]).resolve() == package.resolve()
            and executable == (Path(env["APPDIR"]) / "usr/bin/alphagsm-desktop").resolve())


def capture_window(proc, args, scratch, screenshot):
    windows = subprocess.run(["xdotool", "search", "--onlyvisible", "--name", "^AlphaGSM Ops$"],
                             text=True, capture_output=True, timeout=5)
    for window in windows.stdout.split():
        pid_result = subprocess.run(["xdotool", "getwindowpid", window], capture_output=True,
                                    text=True, check=True, timeout=5)
        pid = int(pid_result.stdout)
        if os.getpgid(pid) != proc.pid:
            continue
        process = Path("/proc") / str(pid)
        executable = (process / "exe").resolve(strict=True)
        env = dict(os.fsdecode(v).split("=", 1) for v in (process / "environ").read_bytes().split(b"\0")
                   if b"=" in v)
        if not expected_window_executable(args.format, args.package, executable, env):
            raise RuntimeError("The visible window belongs to an unexpected desktop executable")
        with executable.open("rb") as binary:
            header = binary.read(20)
        machine = {"x86_64": 62, "aarch64": 183}[platform.machine()]
        if header[:6] != b"\x7fELF\x02\x01" or int.from_bytes(header[18:20], "little") != machine:
            raise RuntimeError("The GUI process is not the expected native 64-bit ELF binary")
        shot = scratch / "window.png"
        command = ["magick", "import"] if shutil.which("magick") else ["import"]
        subprocess.run([*command, "-window", window, str(shot)], check=True, timeout=10)
        ocr = subprocess.run(["tesseract", str(shot), "stdout", "-l", "eng", "--psm", "11"],
                             text=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                             check=True, timeout=15)
        (scratch / "window.txt").write_text(ocr.stdout, encoding="utf-8")
        if library_visible(ocr.stdout):
            shutil.copyfile(shot, screenshot)
            if args.format == "appimage":
                return subprocess.check_output(["findmnt", "-n", "-o", "FSTYPE", "-T", env["APPDIR"]],
                                               text=True, timeout=5).strip()
            return "native-install"
    return None


def launch(command, args, scratch, env, screenshot):
    with (scratch / "startup.log").open("w+") as log:
        proc = subprocess.Popen(command, env=env, cwd=scratch, stdout=log, stderr=log,
                                start_new_session=True)
        try:
            deadline = time.monotonic() + 90
            while proc.poll() is None and time.monotonic() < deadline:
                proof = capture_window(proc, args, scratch, screenshot)
                if proof:
                    return proof, ""
                time.sleep(1)
            shot = scratch / "window.png"
            if shot.exists():
                shutil.copyfile(shot, screenshot.with_suffix(".failed.png"))
            recognized = scratch / "window.txt"
            visible = recognized.read_text()[:500] if recognized.exists() else "No owned window found"
            log.seek(0)
            detail = log.read()[-3000:] + "\nWindow text: " + visible
            return None, f"Process exit {proc.poll()}. {detail}"
        finally:
            # Includes the AppImage launcher, its desktop child and WebKit helpers.
            try:
                os.killpg(proc.pid, signal.SIGTERM)
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
                proc.wait(timeout=5)
            except ProcessLookupError:
                pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("format", choices=("deb", "rpm", "appimage"))
    parser.add_argument("package", type=Path)
    parser.add_argument("target", choices=("linux-aarch64", "linux-x86_64"))
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if "linux-" + platform.machine() != args.target:
        parser.error("The package must run on its requested native CPU")
    args.package = args.package.resolve(strict=True)
    args.output.mkdir(exist_ok=True, parents=True)
    output = args.output / f"{args.format}.json"
    screenshot = args.output / f"{args.format}.png"
    if output.exists() or screenshot.exists():
        parser.error("Use a fresh evidence directory")
    with args.package.open("rb") as f:
        digest = hashlib.file_digest(f, "sha256").hexdigest()
    appimage = args.format == "appimage"
    exe = args.package if appimage else Path("/usr/bin/alphagsm-desktop")
    with tempfile.TemporaryDirectory(prefix="alphagsm-linux-launch-") as temp:
        scratch = Path(temp)
        env = os.environ.copy()
        for key in tuple(env):
            if key.startswith(("ALPHAGSM_", "APPIMAGE_", "XDG_")) or key in ("APPIMAGE", "APPDIR"):
                del env[key]
        env.update(HOME=str(scratch), XDG_RUNTIME_DIR=str(scratch), GDK_BACKEND="x11",
                   WEBKIT_DISABLE_DMABUF_RENDERER="1", LANG="C.UTF-8")
        proof, failure = launch([str(exe)], args, scratch, env, screenshot)
        mode = "direct"
        if appimage and not proof and fuse_unavailable(failure):
            mode = "extract-and-run"
            print("AppImage direct launch reported unavailable FUSE. Checking its extract-and-run entrypoint.", flush=True)
            proof, failure = launch([str(exe), "--appimage-extract-and-run"], args, scratch, env, screenshot)
        if not proof:
            raise RuntimeError(f"{args.format} did not render the desktop Library. {failure}")
        if appimage and mode == "direct" and not proof.startswith("fuse"):
            mode = "direct-runtime-extraction"
        report = dict(target=args.target, format=args.format, sha256=digest, passed=True,
                      installer=args.package.name, windowTitle="AlphaGSM Ops",
                      visibleText=["Server Library", "Desktop", "Local active"], launchMode=mode,
                      filesystem=proof, screenshot=screenshot.name)
        output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(report), flush=True)


if __name__ == "__main__":
    main()
