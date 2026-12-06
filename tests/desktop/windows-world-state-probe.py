#!/usr/bin/env python3
"""Read-only diagnostics for an owned disposable Windows Terraria profile.

Only fixed marker names, format metadata, counts and booleans leave this probe.
No arbitrary log lines, definition values, process arguments or tokens are emitted.
"""
import configparser
import contextlib
import hashlib
import importlib
import io
import json
import os
from pathlib import Path
import re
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


def inspect_processes(endpoint, executable, port):
    try:
        import psutil
    except ImportError:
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
