"""Fixed local create/setup flow for a chosen installation directory."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from installation_folder_guard import (
    InstallationFolderError, _source_modules, preflight_install_directory,
    persist_install_directory, run_guarded_setup,
)


def main(argv):
    if len(argv) != 7:
        raise InstallationFolderError("Unsupported installation folder request.")
    mode, binary, root, server_id, module_id, folder, raw_setup_args = argv
    if mode not in ("create", "setup") or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", server_id):
        raise InstallationFolderError("Choose a registered server or a valid new instance ID.")
    setup_args = json.loads(raw_setup_args)
    if setup_args is not None and (not isinstance(setup_args, list) or not all(isinstance(value, str) for value in setup_args)):
        raise InstallationFolderError("Unsupported server setup arguments.")
    root = Path(root).resolve()
    src = root / "src"
    folder = preflight_install_directory(src, folder, new=mode == "create")
    server_module, _, _, _ = _source_modules(src)
    if mode == "create":
        definition = Path(server_module.DATAPATH) / (server_id + ".json")
        secrets = Path(server_module.DATAPATH) / (server_id + ".secrets.json")
        if os.path.lexists(definition) or os.path.lexists(secrets):
            raise InstallationFolderError("This server is already registered. Open it to continue setup.")
        result = subprocess.run([binary, server_id, "create", module_id], stdin=sys.stdin, check=False)
        if result.returncode:
            return result.returncode if result.returncode > 0 else 128 - result.returncode
    persist_install_directory(src, server_id, folder)
    if setup_args is not None:
        return run_guarded_setup(root, src, binary, server_id, folder, setup_args)
    return 0

if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv[1:]))
    except InstallationFolderError as error:
        print(str(error), file=sys.stderr, flush=True)
        raise SystemExit(1)
    except Exception:
        print("The server installation folder could not be applied. Review the runtime and folder permissions.", file=sys.stderr, flush=True)
        raise SystemExit(1)
