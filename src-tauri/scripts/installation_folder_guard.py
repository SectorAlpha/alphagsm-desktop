"""Application-owned directory guard shared by local and SSH provisioning."""
from pathlib import Path
import contextlib
import importlib
import io
import os
import sys


class InstallationFolderError(RuntimeError):
    pass


def validate_install_directory(folder, new=False):
    if not isinstance(folder, str) or not folder.strip() or len(folder) > 4096 or any(ord(char) < 32 or ord(char) == 127 for char in folder):
        raise InstallationFolderError("Choose a single-line absolute installation folder.")
    path = Path(folder)
    if not path.is_absolute() or ".." in path.parts or path == Path(path.anchor):
        raise InstallationFolderError("Choose an absolute server folder below a filesystem root.")
    try:
        resolved = path.resolve()
        if resolved == Path(resolved.anchor):
            raise InstallationFolderError("Choose a server folder below a filesystem root.")
        if path.exists() and not path.is_dir():
            raise InstallationFolderError("The installation location must be a directory.")
        if new and path.exists() and any(path.iterdir()):
            raise InstallationFolderError("This installation folder already contains files. Choose an empty folder for a new server.")
        parent = path
        while not parent.exists():
            parent = parent.parent
        if not parent.is_dir() or not os.access(parent, os.W_OK | os.X_OK):
            raise InstallationFolderError("The installation folder's existing parent must be writable.")
        return str(resolved)
    except OSError:
        raise InstallationFolderError("The installation folder could not be inspected.") from None


def _source_modules(src):
    src = Path(src).resolve()
    captured = io.StringIO()
    try:
        sys.path.insert(0, str(src))
        with contextlib.redirect_stdout(captured), contextlib.redirect_stderr(captured):
            server_module = importlib.import_module("server.server")
            runtime = importlib.import_module("server.runtime")
            state_io = importlib.import_module("utils.state_io")
        if captured.getvalue():
            raise ValueError("unverified runtime settings")
        # Configuration is already loaded above. Import the command dispatcher
        # with the real streams: it binds sys.stdout/stderr at import time, and
        # those must continue carrying the tracked setup's logs and failures.
        core = importlib.import_module("core")
        for module, relative in [(server_module, "server/server.py"), (runtime, "server/runtime.py"), (state_io, "utils/state_io.py"), (core, "core/__init__.py")]:
            if Path(module.__file__).resolve() != src / relative:
                raise ValueError("different runtime source")
        return server_module, runtime, state_io, core
    except Exception as error:
        message = "A readable source-backed AlphaGSM runtime is required to honor the installation folder."
        missing = error.name if isinstance(error, ModuleNotFoundError) else None
        if missing and all(part.isidentifier() for part in missing.split(".")):
            message += " Python module not found: " + missing[:200] + "."
        raise InstallationFolderError(message) from None


def preflight_install_directory(src, folder, new=False):
    folder = validate_install_directory(folder, new=new)
    _, runtime, _, _ = _source_modules(src)
    try:
        runtime.validate_mount_path_identity([{"source": folder, "target": "/srv/server", "mode": "rw"}])
    except Exception:
        raise InstallationFolderError("This installation folder is not available to the selected runtime.") from None
    return folder


def persist_install_directory(src, server_id, folder, allow_existing=False):
    server_module, _, state_io, _ = _source_modules(src)
    definition = Path(server_module.DATAPATH) / (server_id + ".json")
    with state_io.state_lock(str(definition)):
        server = server_module.Server(server_id)
        current = server.data.get("dir")
        same = bool(current) and Path(current).resolve() == Path(folder).resolve()
        if current and not same:
            previous = Path(current)
            if previous.exists() and (not previous.is_dir() or any(previous.iterdir())):
                raise InstallationFolderError("This server already has installed files. Changing its installation folder would relocate the server.")
        folder = preflight_install_directory(src, folder, new=not same and not allow_existing)
        server.data["dir"] = folder
        server.data.save()


def run_guarded_setup(root, src, binary, server_id, folder, setup_args):
    del root  # Source identity is checked against src; dispatch uses the actual core CLI.
    folder = preflight_install_directory(src, folder)
    server_module, _, _, core = _source_modules(src)
    original_setup = server_module.Server.setup

    def setup_with_directory_guard(server, *args, **kwargs):
        original_configure = server.module.configure

        def configure_with_directory_guard(instance, *configure_args, **configure_kwargs):
            try:
                return original_configure(instance, *configure_args, **configure_kwargs)
            finally:
                effective = instance.data.get("dir")
                try:
                    same = bool(effective) and Path(effective).resolve() == Path(folder).resolve()
                except (OSError, RuntimeError, TypeError, ValueError):
                    same = False
                if not same:
                    # Configure hooks can save before returning or raising. Keep
                    # their other settings, but never leave a rejected folder.
                    instance.data["dir"] = folder
                    instance.data.save()
                    raise server_module.ServerError("The game changed the chosen installation folder. Setup stopped before installing files.")

        server.module.configure = configure_with_directory_guard
        try:
            return original_setup(server, *args, **kwargs)
        finally:
            server.module.configure = original_configure

    server_module.Server.setup = setup_with_directory_guard
    try:
        # Keep source CLI parsing, module arguments, EULA flags, port handling,
        # and canonical state locks; the guard stays in this same interpreter.
        return int(core.main(binary, [server_id, "setup", *setup_args]))
    finally:
        server_module.Server.setup = original_setup
