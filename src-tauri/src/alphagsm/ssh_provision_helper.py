"""Fixed, application-owned SSH catalog/create/setup entry point (Python 3).

Arguments are positional data. No request can supply code, flags, or a shell command.
The persistent advisory lock coordinates this app's provisioning requests; external
AlphaGSM CLI writers do not currently honor it and must not race a create.
"""

import contextlib
import importlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import shutil
import shlex
import subprocess
import sys

# Catalog/config discovery must not mutate the source installation before the
# data-path guard. The CLI may write its normal caches after that guard succeeds.
sys.dont_write_bytecode = True


RESERVED = frozenset(
    "all help create up down shell logs compose ps self-update version setup start "
    "stop restart kill activate deactivate status send message connect dump set "
    "backup restore wipe query info doctor list update".split()
)


class ProvisionError(Exception):
    """A safe diagnostic that never includes configuration contents."""


def validate_id(value, label):
    if (
        not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", value)
        or value.isdigit()
        or value.lower() in RESERVED
    ):
        raise ProvisionError(
            label + " must start with a letter or digit, contain only letters, "
            "digits, dots, underscores or hyphens, and must not be numeric "
            "or a reserved CLI word."
        )


def source_root(binary):
    resolved = shutil.which(binary)
    if resolved is None:
        raise ProvisionError(
            "Configured AlphaGSM executable could not be resolved on the remote node."
        )
    executable = Path(resolved).resolve(strict=True)
    # Follow the configured executable's symlink; never substitute another checkout.
    root = executable.parent
    src = root / "src"
    required = [
        src / "server/module_catalog.py",
        src / "server/module_aliases.json",
        src / "utils/settings/_settings.py",
    ]
    if not all(path.is_file() for path in required) or not (src / "gamemodules").is_dir():
        raise ProvisionError(
            "Remote provisioning requires a source-backed AlphaGSM installation "
            "with readable catalog and settings files. Source-less frozen installs "
            "are not supported for provisioning; existing server management remains available."
        )
    return root, src


def use_cli_python(binary):
    """Run the fixed guard under the saved source CLI's Python environment."""
    if globals().get("_ALPHAGSM_CLI_PYTHON_READY", False):
        return
    executable = shutil.which(binary)
    try:
        with open(executable, "rb") as source:
            line = source.readline(4097).decode("utf-8").strip()
        if not line.startswith("#!") or len(line) > 4096:
            raise ValueError("unsupported shebang")
        words = shlex.split(line[2:].strip())
        interpreter, *flags = words
        if Path(interpreter).name == "env":
            if flags[:1] == ["-S"]:
                flags = flags[1:]
            command, *flags = flags
            if "/" in command or not re.fullmatch(r"python(?:3(?:\.\d+)?)?", command):
                raise ValueError("unsupported Python selector")
            interpreter = shutil.which(command)
        if not interpreter or not Path(interpreter).is_absolute() or not re.fullmatch(r"python(?:3(?:\.\d+)?)?", Path(interpreter).name):
            raise ValueError("unsupported Python interpreter")
        if any(flag not in ("-I", "-B", "-u", "-E", "-s", "-S") for flag in flags):
            raise ValueError("unsupported Python flag")
        # Keep the lexical .venv/bin/python spelling: resolving this symlink to
        # /usr/bin/python would discard the environment's dependency search path.
        interpreter = os.path.abspath(interpreter)
        required_flags = {"-I": sys.flags.isolated, "-E": sys.flags.ignore_environment,
                          "-s": sys.flags.no_user_site, "-S": sys.flags.no_site}
        if interpreter == os.path.abspath(sys.executable) and all(required_flags.get(flag, True) for flag in flags):
            return
        invocation = getattr(sys, "orig_argv", ())
        if "-c" in invocation:
            code = invocation[invocation.index("-c") + 1]
        else:
            code = Path(sys.argv[0]).read_text(encoding="utf-8")
        # env may select a pyenv shim which launches a differently named Python.
        # Mark only this fixed program's reexec to prevent cycling through that
        # shim while still preserving the interpreter's chosen environment.
        code = "_ALPHAGSM_CLI_PYTHON_READY = True\n" + code
        # Keep the CLI's user-site visibility. Isolation belongs to its own
        # shebang flags; forcing -I would hide dependencies available to the CLI.
        arguments = [interpreter, "-B", "-u", *flags, "-c", code, *sys.argv[1:]]
        os.execv(interpreter, arguments)
    except Exception:
        raise ProvisionError("The saved AlphaGSM CLI needs an available Python interpreter for guarded installation.") from None


def catalog_entries(root, src):
    try:
        # Import this standalone file without importing server.__init__ or games.
        spec = importlib.util.spec_from_file_location(
            "_alphagsm_desktop_catalog", src / "server/module_catalog.py"
        )
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module
        spec.loader.exec_module(module)
        catalog = module.ModuleCatalog.from_paths(
            gamemodule_dir=src / "gamemodules",
            alias_path=src / "server/module_aliases.json",
        )
        disabled = {}
        disabled_file = root / "disabled_servers.conf"
        if disabled_file.exists():
            for raw in disabled_file.read_text(encoding="utf-8").splitlines():
                line = raw.strip()
                if line and not line.startswith("#"):
                    name, separator, reason = line.partition("\t")
                    disabled[name.strip()] = reason.strip() if separator else "No reason given"
        entries = []
        for name in catalog.canonical_modules:
            validate_id(name, "Module id")
            display = " / ".join(
                " ".join(
                    word.capitalize()
                    for word in re.split(r"[_-]", segment.removesuffix("server"))
                    if word
                )
                for segment in name.split(".")
            )
            entries.append({
                "id": name,
                "displayName": display,
                "namespace": name.split(".", 1)[0] if "." in name else None,
                "aliases": sorted(
                    alias for alias, canonical in catalog.aliases.items()
                    if canonical == name
                ),
                "supported": name not in disabled,
                "disabledReason": disabled.get(name),
            })
        return entries
    except ProvisionError:
        raise
    except Exception:
        raise ProvisionError(
            "Remote AlphaGSM module catalog could not be verified."
        ) from None


def verified_data_path(src, configured_path):
    # Use the same stdlib-only settings loader and DATAPATH formula as server.py.
    # Its parser prints malformed config details, so suppress output and fail closed.
    captured = io.StringIO()
    try:
        with contextlib.redirect_stdout(captured), contextlib.redirect_stderr(captured):
            sys.path.insert(0, str(src))
            settings_module = importlib.import_module("utils.settings")
            implementation = importlib.import_module("utils.settings._settings")
            expected = (src / "utils/settings/_settings.py").resolve()
            if Path(implementation.__file__).resolve() != expected:
                raise ValueError("different settings source")
            settings = settings_module.settings
            user = settings.user
            effective = os.path.expanduser(
                user.getsection("server").get(
                    "datapath",
                    os.path.join(
                        user.getsection("core").get("alphagsm_path", "~/.alphagsm"),
                        "conf",
                    ),
                )
            )
            effective = Path(effective).resolve()
        if captured.getvalue():
            raise ValueError("unverified configuration")
    except Exception:
        raise ProvisionError(
            "Remote AlphaGSM configuration could not be verified. "
            "Check the system and user config files on the node."
        ) from None
    if effective != Path(os.path.expanduser(configured_path)).resolve():
        raise ProvisionError(
            "The saved node data path does not match AlphaGSM's effective data path. "
            "Update the SSH node profile before provisioning."
        )
    return effective


@contextlib.contextmanager
def server_lock(data_path, server_id):
    import fcntl

    data_path.mkdir(parents=True, exist_ok=True)
    locks = data_path / ".alphagsm-desktop-locks"
    locks.mkdir(mode=0o700, exist_ok=True)
    # Keep lock files after use: removing them can let waiters lock different inodes.
    descriptor = os.open(
        locks / (server_id + ".lock"),
        os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW,
        0o600,
    )
    try:
        fcntl.flock(descriptor, fcntl.LOCK_EX)
        yield
    finally:
        os.close(descriptor)


def run_cli(args):
    result = subprocess.run(args, stdin=subprocess.DEVNULL, check=False)
    return result.returncode if result.returncode >= 0 else 128 - result.returncode


def run(mode, binary, configured_path, server_id, module_id, run_setup, install_directory=""):
    if mode not in ("catalog", "create", "setup", "installation-folder") or run_setup not in ("true", "false"):
        raise ProvisionError("Unsupported provisioning request.")
    if mode == "installation-folder":
        print(json.dumps({"folder": str(Path.home() / "AlphaGSM" / "servers")}))
        return 0
    if mode != "catalog":
        validate_id(server_id, "Server id")
        if server_id.lower().endswith(".secrets"):
            raise ProvisionError(
                "Server id must not end with '.secrets'; "
                "that suffix is reserved for server secret stores."
            )
    if mode == "create":
        validate_id(module_id, "Module id")
    root, src = source_root(binary)
    if mode == "catalog":
        print(json.dumps(catalog_entries(root, src)))
        return 0
    if install_directory:
        use_cli_python(binary)
    if mode == "create" and not any(
        entry["id"] == module_id and entry["supported"]
        for entry in catalog_entries(root, src)
    ):
        raise ProvisionError("Choose a supported canonical module from this node's catalog.")
    data_path = verified_data_path(src, configured_path)
    if mode == "create" and install_directory:
        install_directory = preflight_install_directory(src, install_directory, new=True)
    with server_lock(data_path, server_id):
        definition = data_path / (server_id + ".json")
        if mode == "create":
            # lexists includes dangling symlinks and orphan secret stores.
            secrets = data_path / (server_id + ".secrets.json")
            if os.path.lexists(definition) or os.path.lexists(secrets):
                raise ProvisionError(
                    "A server definition or secret store already exists for this id. "
                    "Use setup for an existing server."
                )
            args = [binary, server_id, "create", module_id]
            if run_setup == "true" and not install_directory:
                args += ["setup", "--noask"]
        else:
            if not definition.is_file():
                raise ProvisionError(
                    "Setup requires an existing server definition; create the server first."
                )
            args = [binary, server_id, "setup", "--noask"]
        print("Preparing remote server " + server_id + " (" + mode + ").", flush=True)
        if mode == "create":
            code = run_cli(args)
            if code or not install_directory:
                return code
        if install_directory:
            persist_install_directory(src, server_id, install_directory)
        if mode == "setup" or run_setup == "true":
            if install_directory:
                return run_guarded_setup(root, src, binary, server_id, install_directory, ["--noask"])
            return run_cli([binary, server_id, "setup", "--noask"])
        return 0


def main():
    try:
        if len(sys.argv) not in (7, 8):
            raise ProvisionError("Unsupported provisioning request.")
        return run(*sys.argv[1:])
    except (ProvisionError, InstallationFolderError) as error:
        print(str(error), file=sys.stderr, flush=True)
        return 1
    except Exception:
        print(
            "Remote provisioning failed. Check Python 3, the AlphaGSM installation "
            "and file permissions on the node.",
            file=sys.stderr,
            flush=True,
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
