"""Measure the fixed native PowerShell boot query on disposable CI runners."""
import json
import os
from pathlib import Path
import platform
import subprocess
import time


def main():
    if (os.name != "nt" or os.environ.get("GITHUB_ACTIONS") != "true"
            or os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted"):
        raise SystemExit("This diagnostic requires a disposable Windows runner")
    executable = Path(os.environ["SystemRoot"], "System32/WindowsPowerShell/v1.0/powershell.exe")
    script = ("$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new(); "
              "[Console]::Write([string](Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().Ticks)")
    observations = []
    identities = []
    for attempt in range(3):
        started = time.monotonic()
        try:
            result = subprocess.run([str(executable), "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
                                    stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                    timeout=30, creationflags=subprocess.CREATE_NO_WINDOW)
            value = result.stdout.decode("utf-8-sig", errors="replace").strip()
            valid = result.returncode == 0 and value.isascii() and value.isdigit() and 0 < len(value) <= 32
            identities.append(value if valid else None)
            observation = {"attempt": attempt + 1, "elapsedSeconds": round(time.monotonic() - started, 3),
                           "exitCode": result.returncode, "validIdentity": valid,
                           "stderrBytes": len(result.stderr)}
        except subprocess.TimeoutExpired:
            identities.append(None)
            observation = {"attempt": attempt + 1, "elapsedSeconds": round(time.monotonic() - started, 3),
                           "timedOut": True, "validIdentity": False}
        observations.append(observation)
    report = {"platform": platform.machine(), "observations": observations,
              "stableIdentity": all(identities) and len(set(identities)) == 1}
    Path("windows-boot-query.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report))
    return 0 if report["stableIdentity"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
