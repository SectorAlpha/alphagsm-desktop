#!/usr/bin/env python3
"""Read-only diagnostics for an owned disposable Windows Terraria profile.

Only fixed marker names, format metadata, counts and booleans leave this probe.
No arbitrary log lines, definition values, process arguments or tokens are emitted.
"""
import configparser
import contextlib
import ctypes
import hashlib
import importlib
import io
import json
import os
from pathlib import Path
import re
import socket
import sys
import tempfile
from types import SimpleNamespace

LIMIT = 65536
PROMPTS = ("Enter a world name", "Choose a world", "Choose your language", "Please choose a language",
           "World size", "World difficulty", "World seed", "Server port", "Server password",
           "Max players", "Automatically forward port", "Press any key")
GENERATION = ("Generating world", "Creating world", "Creating a new world", "Generating terrain", "Saving world")


def summarize_log(raw, port):
    utf8 = raw.decode("utf-8", errors="replace")
    encoding = "utf-8"
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        encoding = "utf-16"
    elif len(raw) > 4 and raw[1:256:2].count(0) > len(raw[1:256:2]) // 3:
        encoding = "utf-16-le"
    elif len(raw) > 4 and raw[:256:2].count(0) > len(raw[:256:2]) // 3:
        encoding = "utf-16-be"
    text = raw.decode(encoding, errors="replace")
    listening = re.compile(r"\s*Listening on port " + str(port) + r"\s*")
    started = re.compile(r"\s*:?\s*Server started\s*")
    counts = {"listening": 0, "started": 0, "prompt": 0, "world-generation": 0}
    markers = []
    for line in text.splitlines()[-200:]:
        marker = None
        match = re.search(r"Listening on port\s*(\d+)", line)
        if match:
            marker = {"kind": "listening", "selectedPort": int(match.group(1)) == port,
                      "exactReadinessMatch": listening.fullmatch(line) is not None,
                      "prefixCharacters": match.start(), "suffixCharacters": len(line) - match.end()}
        elif "Server started" in line:
            marker = {"kind": "started", "exactReadinessMatch": started.fullmatch(line) is not None,
                      "prefixCharacters": line.index("Server started"),
                      "suffixCharacters": len(line) - line.index("Server started") - len("Server started")}
        else:
            for kind, phrases in (("prompt", PROMPTS), ("world-generation", GENERATION)):
                phrase = next((phrase for phrase in phrases if phrase.lower() in line.lower()), None)
                if phrase:
                    marker = {"kind": kind, "marker": phrase}
                    break
        if marker:
            marker["controlCharacters"] = sum(ord(char) < 32 for char in line)
            counts[marker["kind"]] += 1
            markers.append(marker)
    return {"tailBytes": len(raw), "encoding": encoding, "nulBytes": raw.count(0),
            "newlines": raw.count(b"\n"), "carriageReturns": raw.count(b"\r"), "escapeBytes": raw.count(b"\x1b"),
            "markerCounts": counts, "markers": markers[-40:],
            "utf8Readiness": {"listening": any(listening.fullmatch(line) for line in utf8.splitlines()[-200:]),
                              "started": any(started.fullmatch(line) for line in utf8.splitlines()[-200:])}}


def contained(profile, value):
    path = Path(value)
    if not path.is_absolute():
        path = profile / path
    path = path.resolve()
    if not path.is_relative_to(profile.resolve()):
        raise ValueError("Diagnostic path is outside the owned profile")
    return path


def read_json(path, limit=1048576):
    with path.open("rb") as stream:
        raw = stream.read(limit + 1)
    if len(raw) > limit:
        raise ValueError("Diagnostic input exceeds its bound")
    return json.loads(raw)


def native_process_state(pid, executable=None):
    """Read-only Windows process query; never request termination rights."""
    api = ctypes.WinDLL("kernel32", use_last_error=True)
    api.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
    api.OpenProcess.restype = ctypes.c_void_p
    api.GetExitCodeProcess.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32)]
    api.GetExitCodeProcess.restype = ctypes.c_int
    api.QueryFullProcessImageNameW.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_wchar_p, ctypes.POINTER(ctypes.c_uint32)]
    api.QueryFullProcessImageNameW.restype = ctypes.c_int
    api.CloseHandle.argtypes = [ctypes.c_void_p]
    api.CloseHandle.restype = ctypes.c_int
    handle = api.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not handle:
        code = ctypes.get_last_error()
        return {"present": False if code == 87 else None, "category": "process-access", "winerror": code}
    try:
        exit_code = ctypes.c_uint32()
        if not api.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
            return {"present": None, "category": "process-access", "winerror": ctypes.get_last_error()}
        report = {"present": exit_code.value == 259, "exitCode": exit_code.value}
        buffer = ctypes.create_unicode_buffer(32768)
        count = ctypes.c_uint32(len(buffer))
        if api.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(count)):
            report["imageQueried"] = True
            if executable is not None:
                report["ownedExecutable"] = os.path.normcase(str(Path(buffer.value).resolve())) == os.path.normcase(str(executable.resolve()))
        else:
            report.update(imageQueried=False, category="process-image-access", winerror=ctypes.get_last_error())
        return report
    finally:
        api.CloseHandle(handle)


def inspect_native_processes(endpoint, executable, port):
    report = {"observer": "windows-query-limited-information"}
    for role, key in (("game", "pid"), ("supervisor", "supervisor_pid")):
        pid = endpoint.get(key)
        report[role] = native_process_state(pid, executable if role == "game" else None) if type(pid) is int and pid > 0 else {"present": False}
    # This is reachability, separately labelled from executable/PID ownership.
    if report["game"].get("present") and report["game"].get("ownedExecutable"):
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                report["loopbackPortReachable"] = True
        except OSError:
            report["loopbackPortReachable"] = False
    return report


def inspect_processes(endpoint, executable, port):
    try:
        import psutil
    except ImportError:
        if sys.platform == "win32":
            return inspect_native_processes(endpoint, executable, port)
        return {"result": "unavailable", "category": "missing-python-module"}
    result = {}
    for role, key in (("game", "pid"), ("supervisor", "supervisor_pid")):
        pid = endpoint.get(key)
        if type(pid) is not int or pid < 1:
            result[role] = {"present": False}
            continue
        try:
            process = psutil.Process(pid)
            state = {"present": process.is_running(), "status": process.status() if process.status() in ("running", "sleeping", "stopped", "zombie", "dead") else "other"}
            if role == "game":
                state["ownedExecutable"] = os.path.normcase(str(Path(process.exe()).resolve())) == os.path.normcase(str(executable))
                if state["ownedExecutable"]:
                    try:
                        state["selectedPortListening"] = any(connection.status == "LISTEN" and connection.laddr.port == port for connection in process.net_connections(kind="tcp"))
                    except (psutil.Error, OSError):
                        state["selectedPortListening"] = None
            result[role] = state
        except psutil.NoSuchProcess:
            result[role] = {"present": False}
        except (psutil.Error, OSError):
            result[role] = {"present": None, "category": "process-access"}
    return result


def native_capture_allowed(profile, server_id):
    if (server_id != "native-world-probe" or not profile.name.startswith("alphagsm-native-world-")
            or profile.resolve().parent != Path(tempfile.gettempdir()).resolve()):
        return False
    try:
        return read_json(profile / ".native-world-diagnostic.json", 4096) == {
            "schemaVersion": 1, "purpose": "alphagsm-native-world", "serverId": "native-world-probe"}
    except (OSError, ValueError):
        return False


def redact_startup(raw, profile, secrets, environment):
    text = raw[:4096].decode("utf-8", errors="replace")
    values = [value for value in secrets if isinstance(value, str) and value]
    values.extend(value for key, value in environment.items() if len(value) >= 3 and re.search(r"TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|(?:^|_)KEY(?:$|_)", key, re.I))
    for value in sorted(set(values), key=len, reverse=True):
        text = text.replace(value, "<redacted>")
    for value in (str(profile), str(profile.resolve()), profile.as_posix()):
        text = re.sub(re.escape(value), "<owned-profile>", text, flags=re.I)
    text = re.sub(r"(?i)(?:\\\\\?\\)?[a-z]:[\\/][^\r\n]*", "<path>", text)
    text = re.sub(r"[A-Za-z0-9_+/=-]{24,}", "<token>", text)
    return text


def summarize_request(request, game, executable, world, port, size):
    command = request.get("command", [])
    if not isinstance(command, list) or not all(isinstance(value, str) for value in command):
        return {"validArguments": False}
    def matches(flag, expected):
        return command.count(flag) == 1 and command.index(flag) + 1 < len(command) and command[command.index(flag) + 1] == str(expected)
    def matches_path(flag, expected):
        if command.count(flag) != 1 or command.index(flag) + 1 >= len(command):
            return False
        actual = Path(command[command.index(flag) + 1])
        return actual.is_absolute() and actual.resolve() == expected.resolve()
    candidate = Path(command[0]) if command else Path("")
    if not candidate.is_absolute():
        candidate = game / candidate
    return {"validArguments": bool(command), "cwdMatches": Path(request.get("cwd", "")).resolve() == game.resolve(),
            "executableMatches": candidate.resolve() == executable.resolve(), "autocreateMatches": matches("-autocreate", size),
            "worldMatches": matches_path("-world", world), "worldpathMatches": matches_path("-worldpath", world.parent),
            "portMatches": matches("-port", port), "automaticPortForwardingDisabled": "-noupnp" in command,
            "passwordArgumentPresent": "-password" in command}


def read_runtime_log(server_id, port):
    try:
        # Read the same adapter used by the production readiness loop. Do not
        # construct Server: its datastore initialization can recover/write state.
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            runtime = importlib.import_module("server.runtime")
            contents = runtime.ProcessRuntime().read_logs(SimpleNamespace(name=server_id), lines=200)
        if not isinstance(contents, str):
            return {"result": "failed", "returnType": "non-text", "category": "invalid-log-type"}
        raw = contents.encode("utf-8", errors="replace")[-LIMIT:]
        return {"result": "read", "returnType": "text", "returnedCharacters": len(contents), **summarize_log(raw, port)}
    except Exception as error:
        category = ("missing-python-module" if isinstance(error, ImportError)
                    else "missing-file" if isinstance(error, FileNotFoundError)
                    else "file-access" if isinstance(error, OSError)
                    else "runtime-read-error")
        report = {"result": "failed", "category": category}
        for key in ("errno", "winerror"):
            if type(getattr(error, key, None)) is int:
                report[key] = getattr(error, key)
        return report


def snapshot(profile, system_config, user_config, server_id, process_inspector=inspect_processes, runtime_reader=read_runtime_log):
    settings = configparser.ConfigParser(interpolation=None)
    settings.read(contained(profile, system_config), encoding="utf-8-sig")
    session_tag = settings.get("screen", "sessiontag", fallback="AlphaGSM#")
    settings.read(contained(profile, user_config), encoding="utf-8-sig")
    data = contained(profile, settings.get("core", "alphagsm_path"))
    definitions = contained(profile, settings.get("server", "datapath", fallback=str(data / "conf")))
    definition = read_json(contained(profile, definitions / (server_id + ".json")))
    game = contained(profile, definition["dir"])
    world_name = definition["world"]
    if not isinstance(world_name, str) or any(char in world_name for char in ("/", "\\", ":")) or not world_name.lower().endswith(".wld"):
        raise ValueError("World filename is not a single world file")
    world = contained(profile, game / "Worlds" / world_name)
    executable = contained(profile, game / definition["exe_name"])
    port = int(definition["port"])
    if not 1 <= port <= 65535:
        raise ValueError("Invalid selected port")
    logs = contained(profile, settings.get("screen", "screenlog_path", fallback=str(data / "logs")))
    log = contained(profile, logs / (session_tag + server_id + ".log"))
    report = {"result": "captured", "world": {"exists": world.is_file(), "bytes": world.stat().st_size if world.is_file() else 0}}
    raw, total = b"", 0
    if log.is_file():
        with log.open("rb") as stream:
            stream.seek(0, 2)
            total = stream.tell()
            stream.seek(max(0, total - LIMIT))
            raw = stream.read(LIMIT)
    report["log"] = {"exists": log.is_file(), "bytes": total, **summarize_log(raw, port)}
    report["runtimeLog"] = runtime_reader(server_id, port)
    identity = hashlib.sha256((session_tag + server_id).encode()).hexdigest()
    endpoint_path = contained(profile, logs / (".session-" + identity) / "endpoint.json")
    endpoint = read_json(endpoint_path, 8192) if endpoint_path.is_file() else {}
    report["endpointPresent"] = endpoint_path.is_file()
    report["processes"] = process_inspector(endpoint, executable, port)
    request_path = contained(profile, endpoint_path.with_name("request.json"))
    if request_path.is_file():
        report["request"] = summarize_request(read_json(request_path, LIMIT), game, executable, world, port, definition.get("worldsize"))
    if native_capture_allowed(profile, server_id) and log.is_file():
        # Explicitly authorised for this marked, blank-password disposable
        # diagnostic only. GUI/user-server snapshots never expose startup text.
        secret_values = [str(value) for key, value in definition.items() if value and re.search(r"password|secret|token|credential|key", key, re.I)]
        secret_path = contained(profile, definitions / (server_id + ".secrets.json"))
        if secret_path.is_file():
            def strings(value):
                if isinstance(value, dict):
                    return [item for nested in value.values() for item in strings(nested)]
                if isinstance(value, list):
                    return [item for nested in value for item in strings(nested)]
                return [str(value)] if value is not None and value != "" else []
            secret_values.extend(strings(read_json(secret_path)))
        with log.open("rb") as stream:
            startup = stream.read(4096)
        report["startupText"] = redact_startup(startup, profile, secret_values, os.environ)
        report["startupBytesCaptured"] = len(startup)
    return report


def main(arguments=None):
    arguments = sys.argv[1:] if arguments is None else arguments
    try:
        if (sys.platform != "win32" or os.environ.get("GITHUB_ACTIONS") != "true"
                or os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted" or len(arguments) != 5):
            raise ValueError("Disposable Windows CI only")
        profile, root, config, user_config, server_id = arguments
        profile = Path(profile).resolve()
        if (profile.parent != Path(tempfile.gettempdir()).resolve()
                or not profile.name.startswith(("alphagsm-real-game-gui-", "alphagsm-native-world-"))
                or server_id not in ("lan-adventure", "native-world-probe")):
            raise ValueError("Only owned game acceptance profiles are supported")
        root = contained(profile, root)
        if not Path(sys.executable).resolve().is_relative_to(root / "python"):
            raise ValueError("Use this profile's private interpreter")
        os.environ["ALPHAGSM_ROOT"] = str(root)
        os.environ["ALPHAGSM_CONFIG_LOCATION"] = str(contained(profile, config))
        os.environ["ALPHAGSM_USERCONFIG_LOCATION"] = str(contained(profile, user_config))
        sys.path.insert(0, str(root / "src"))
        print(json.dumps(snapshot(profile, config, user_config, server_id)))
        return 0
    except Exception as error:
        report = {"result": "unavailable", "category": "file-access" if isinstance(error, OSError) else "invalid-diagnostic-state"}
        for key in ("errno", "winerror"):
            if type(getattr(error, key, None)) is int:
                report[key] = getattr(error, key)
        print(json.dumps(report))
        return 1


if __name__ == "__main__":
    sys.exit(main())
