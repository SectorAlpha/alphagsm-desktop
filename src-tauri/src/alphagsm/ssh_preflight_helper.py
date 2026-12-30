"""Fixed, application-owned SSH connection check (Python 3, delivered on stdin).

Usage: python3 - <remote binary> <remote data path>. It only reads, and prints
one framed line of facts. Keep the syntax old: an outdated Python has to be able
to report its own version.
"""
import json
import os
import platform
import re
import shutil
import signal
import subprocess
import sys
import tempfile

FRAME = "ALPHAGSM-PREFLIGHT:"


def run(argv, seconds):
    """Return (exit status or None, output). Never waits on a child's own children."""
    with tempfile.TemporaryFile() as output:
        try:
            child = subprocess.Popen(
                argv, stdin=subprocess.DEVNULL, stdout=output,
                stderr=subprocess.STDOUT, start_new_session=True,
            )
        except OSError:
            return None, ""
        try:
            status = child.wait(timeout=seconds)
        except subprocess.TimeoutExpired:
            status = None
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except OSError:
                pass
            child.wait()
        output.seek(0)
        return status, output.read(65536).decode("utf-8", "replace")


def alphagsm(binary):
    found = shutil.which(binary)
    facts = {"path": None, "version": None, "tooOld": False}
    if found is None:
        return facts
    facts["path"] = os.path.abspath(found)
    status, output = run([facts["path"], "--version"], 8)
    match = re.search(r"^AlphaGSM (\S+)\s*$", output, re.MULTILINE)
    if status == 0 and match:
        facts["version"] = match.group(1)
    # AlphaGSM before 1.0 reads --version as a server name and prints its help.
    facts["tooOld"] = "You must specify at least a command to run" in output
    return facts


def data_path(configured):
    path = os.path.abspath(configured)
    directory = os.path.isdir(path)
    return {
        "path": path,
        "exists": os.path.exists(path),
        "directory": directory,
        "writable": directory and os.access(path, os.R_OK | os.W_OK | os.X_OK),
    }


def main():
    # Ends this check on the machine even if the connection to it is gone.
    signal.alarm(20)
    binary, configured = sys.argv[1:3]
    facts = {
        "python": platform.python_version(),
        "alphagsm": alphagsm(binary),
        # The exact options the status checks use.
        "timeout": run(["timeout", "--signal=TERM", "--kill-after=0.5s", "2s", "true"], 3)[0] == 0,
        "dataPath": data_path(configured),
    }
    # The leading newline separates the frame from any banner without one.
    sys.stdout.write("\n" + FRAME + json.dumps(facts) + "\n")


if __name__ == "__main__":
    main()
