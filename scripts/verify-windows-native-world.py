#!/usr/bin/env python3
"""Opt-in native Terraria first-world diagnostic for disposable Windows CI."""
import argparse
import configparser
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import zipfile

REPO = Path(__file__).resolve().parents[1]
SERVER_ID = "native-world-probe"
MESSAGES = frozenset(("Preparing world settings", "Creating your world. Larger worlds can take several minutes.",
                      "Saving your first world", "Verifying saved world", "World saved and server started."))
PHASES = frozenset(("reading-world-options", "loading-server-tools", "locating-server-tools",
                    "preparing-world-settings", "starting-game-server", "waiting-for-world", "saving-world", "unknown"))
CATEGORIES = frozenset(("invalid-json", "missing-python-module", "python-import", "file-access", "missing-file",
                        "timeout", "invalid-world-state", "os-error", "unexpected-error"))
STOP_EVENTS = frozenset(("core-stop-entered", "core-stop-returned", "core-stop-error",
                         "exit-input-entered", "exit-input-returned", "exit-input-error"))


def safe_helper_output(stdout, stderr):
    failures = []
    for line in stderr.splitlines():
        match = re.fullmatch(r"World setup did not finish \[([a-z-]+); ([a-z-]+)\]\. Check the server logs and its current world before retrying\.", line)
        if match and match[1] in PHASES and match[2] in CATEGORIES:
            failures.append({"phase": match[1], "category": match[2]})
    return {"messages": [line for line in stdout.splitlines() if line in MESSAGES], "failures": failures}


def safe_stop_output(output, events):
    selected = []
    for line in events.splitlines()[:32]:
        try:
            event = json.loads(line).get("event")
        except (ValueError, AttributeError):
            continue
        if isinstance(event, str) and event in STOP_EVENTS:
            selected.append(event)
    return {"coreStopEntered": bool(re.search(r"(?m)^Will try and stop server for [1-5] minutes\r?$", output)),
            "retryObserved": bool(re.search(r"(?m)^Server isn't stopping after [1-5] minutes\r?$", output)),
            "forceFallbackObserved": "Killing Server" in output.splitlines(), "events": selected}


def exit_payload(mode):
    if mode not in ("lf", "crlf"):
        raise ValueError("Choose one fixed exit newline")
    return "exit\n" if mode == "lf" else "exit\r\n"


def safe_exit_output(raw):
    text = raw[:65536].decode("utf-8", errors="replace").lower()
    return {"savingWorld": "saving world" in text, "worldSaved": "world saved" in text,
            "invalidCommand": "invalid command" in text or "unknown command" in text,
            "shutdown": "server shutting down" in text or "server stopped" in text}


def isolated_environment(profile, runtime, config, user_config, parent):
    environment = {key: value for key, value in parent.items() if key not in ("PYTHONHOME", "PYTHONPATH")}
    environment.update(PATH="", ALPHAGSM_ROOT=str(runtime), ALPHAGSM_CONFIG_LOCATION=str(config),
                       ALPHAGSM_USERCONFIG_LOCATION=str(user_config), LOCALAPPDATA=str(profile / "local-data"),
                       APPDATA=str(profile / "app-data"), XDG_CONFIG_HOME=str(profile / "config"),
                       XDG_DATA_HOME=str(profile / "app-data"), XDG_CACHE_HOME=str(profile / "cache"),
                       PYTHONDONTWRITEBYTECODE="1", PYTHONNOUSERSITE="1", PYTHONUNBUFFERED="1")
    return environment


def read_json(path, limit=1048576):
    with path.open("rb") as stream:
        raw = stream.read(limit + 1)
    if len(raw) > limit:
        raise ValueError("Diagnostic input exceeds its bound")
    return json.loads(raw)


def validate_definition(profile, definition, port):
    values = read_json(definition)
    game = (profile / "game-data/servers" / SERVER_ID).resolve()
    if (values.get("module") != "terraria.vanilla" or str(values.get("version")) != "1462"
            or values.get("port") != port or Path(values.get("dir", "")).resolve() != game):
        raise ValueError("The installed definition does not match the owned diagnostic")
    executable = (game / values.get("exe_name", "")).resolve()
    if not executable.is_relative_to(game) or not executable.is_file():
        raise ValueError("The installed executable escaped the owned diagnostic")
    if values.get("world") != SERVER_ID + ".wld":
        raise ValueError("The installed world does not match the owned diagnostic")


def finish_owned_runtime(helper, control):
    if helper is not None and helper.poll() is None:
        helper.terminate()
        try:
            helper.wait(timeout=10)
        except subprocess.TimeoutExpired:
            helper.kill()
            helper.wait(timeout=10)
    if control("stop").get("running") is not False:
        raise ValueError("The owned runtime shutdown was not verified")
    return True


def observe_world(helper, snapshot, *, clock=time.monotonic, sleep=time.sleep):
    started = clock()
    reports = []
    while True:
        elapsed = clock() - started
        if len(reports) < 2 and elapsed >= (30, 90)[len(reports)]:
            report = snapshot((30, 90)[len(reports)])
            reports.append(report)
            if helper.poll() is not None and report["runtime"].get("running") is False:
                return reports
        # This fixture observes first-world I/O, then explicitly cleans up. It
        # does not wait for the product helper's separate 300-second deadline.
        if len(reports) == 2:
            return reports
        sleep(1)


def observe_graceful_stop(process, snapshot, *, clock=time.monotonic, sleep=time.sleep):
    started = clock()
    reports = []
    for seconds in (5, 15, 30):
        while clock() - started < seconds:
            sleep(min(1, seconds - (clock() - started)))
        report = snapshot(seconds)
        reports.append(report)
        if process.poll() is not None:
            break
    return reports


def require_disposable_runner():
    if (sys.platform != "win32" or os.environ.get("GITHUB_ACTIONS") != "true"
            or os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted"
            or os.environ.get("ALPHAGSM_REAL_WORLD_TEST") != "1"):
        raise ValueError("This opt-in fixture requires a disposable Windows runner")


def guard_profile(profile, runtime, config, user_config):
    if (profile.is_symlink() or profile.resolve().parent != Path(tempfile.gettempdir()).resolve()
            or not profile.name.startswith("alphagsm-native-world-")):
        raise ValueError("Only owned native-world diagnostic profiles are supported")
    marker = read_json(profile / ".native-world-diagnostic.json", 4096)
    if marker != {"schemaVersion": 1, "purpose": "alphagsm-native-world", "serverId": SERVER_ID}:
        raise ValueError("The owned diagnostic marker is invalid")
    for location in (runtime, config, user_config):
        if not location.resolve().is_relative_to(profile.resolve()):
            raise ValueError("A diagnostic path escaped the owned profile")
    settings = configparser.ConfigParser(interpolation=None)
    settings.read([config, user_config], encoding="utf-8")
    expected = (("core", "alphagsm_path", profile / "game-data"),
                ("core", "userconf", profile / "user"), ("server", "datapath", profile / "game-data/conf"),
                ("downloader", "target_path", profile / "game-data/downloads"),
                ("downloader", "db_path", profile / "game-data/downloads.txt"),
                ("screen", "screenlog_path", profile / "game-data/logs"))
    if any(Path(settings.get(section, key)).resolve() != path.resolve() for section, key, path in expected):
        raise ValueError("The diagnostic configuration escaped its owned storage")
    if settings.get("runtime", "backend") != "process" or settings.get("process", "backend") != "subprocess":
        raise ValueError("The diagnostic must use the native subprocess runtime")


def runtime_control(arguments):
    mode, profile, runtime, config, user_config, port = arguments
    profile, runtime, config, user_config = map(Path, (profile, runtime, config, user_config))
    guard_profile(profile, runtime, config, user_config)
    if mode not in ("status", "stop", "observe", "trace-stop", "input-lf", "input-crlf", "input-state") or not Path(sys.executable).resolve().is_relative_to(runtime.resolve() / "python"):
        raise ValueError("Use the owned runtime's private interpreter")
    validate_definition(profile, profile / "game-data/conf" / (SERVER_ID + ".json"), int(port))
    os.environ.update(ALPHAGSM_ROOT=str(runtime), ALPHAGSM_CONFIG_LOCATION=str(config), ALPHAGSM_USERCONFIG_LOCATION=str(user_config))
    sys.path.insert(0, str(runtime / "src"))
    if mode == "trace-stop":
        return trace_core_stop(profile, runtime)
    if mode.startswith("input-"):
        return exit_input_control(mode, profile)
    if mode == "observe":
        # Never construct Server while the concurrent CLI may hold its state.
        from types import SimpleNamespace
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            from server.runtime import ProcessRuntime
            running = bool(ProcessRuntime().is_running(SimpleNamespace(name=SERVER_ID)))
        print(json.dumps({"result": "passed", "running": running}))
        return 0
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        from server.server import DATAPATH, Server
        from server.runtime import get_runtime
        from core import program
        if Path(DATAPATH).resolve() != (profile / "game-data/conf").resolve():
            raise ValueError("The native runtime selected another definition directory")
        program.PATH = str(runtime / "bin/alphagsm.exe")
        server = Server(SERVER_ID)
        backend = get_runtime(server)
        if backend.runtime_name != "process":
            raise ValueError("The native runtime selected another backend")
        if mode == "stop" and backend.is_running(server):
            # This is the explicit core force-stop/JobObject route. A timed-out
            # graceful Terraria stop is not evidence of a force-stop failure.
            backend.kill(server)
            deadline = time.monotonic() + 30
            while backend.is_running(server) and time.monotonic() < deadline:
                time.sleep(0.25)
        running = bool(backend.is_running(server))
    print(json.dumps({"result": "passed", "running": running}))
    return 0


def exit_input_control(mode, profile):
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        from server.runtime import ProcessRuntime
        from screen import screen
        backend = ProcessRuntime()
        server = SimpleNamespace(name=SERVER_ID)
        log = Path(screen.logpath(SERVER_ID)).resolve()
        if not log.is_relative_to(profile.resolve()):
            raise ValueError("The game log escaped the diagnostic profile")
        baseline = profile / "exit-input-baseline.json"
        if mode in ("input-lf", "input-crlf"):
            selected = mode.removeprefix("input-")
            # Capture the byte boundary before this one input. No leading-blank
            # Stop command has run in this fresh profile.
            with baseline.open("x", encoding="utf-8") as destination:
                json.dump({"mode": selected, "logOffset": log.stat().st_size}, destination)
            backend.send_input(server, exit_payload(selected))
            report = {"result": "passed", "mode": selected, "inputAccepted": True}
        else:
            values = read_json(baseline, 1024)
            offset = values.get("logOffset")
            if values.get("mode") not in ("lf", "crlf") or type(offset) is not int or not 0 <= offset <= 16777216:
                raise ValueError("Invalid post-input observation boundary")
            with log.open("rb") as source:
                source.seek(offset)
                raw = source.read(65536)
            report = {"result": "passed", "running": bool(backend.is_running(server)),
                      "postInputBytes": max(0, log.stat().st_size - offset), "markers": safe_exit_output(raw)}
    print(json.dumps(report))
    return 0


def trace_core_stop(profile, runtime):
    """Forward the real core entrypoint unchanged, recording fixed hook phases."""
    import core
    from server import runtime as runtime_module
    from server.server import Server
    events = profile / "stop-events.jsonl"
    def mark(event):
        if event not in STOP_EVENTS:
            raise ValueError("Unexpected stop event")
        with events.open("a", encoding="utf-8") as destination:
            destination.write(json.dumps({"event": event}) + "\n")
    original_stop = Server.stop
    original_send = runtime_module.send_to_server
    def stop(server, *args, **kwargs):
        if server.name != SERVER_ID:
            raise ValueError("Unexpected stop target")
        mark("core-stop-entered")
        try:
            result = original_stop(server, *args, **kwargs)
        except BaseException:
            mark("core-stop-error")
            raise
        mark("core-stop-returned")
        return result
    def send(server, text):
        if server.name != SERVER_ID or text != "\nexit\n":
            raise ValueError("Unexpected stop input")
        mark("exit-input-entered")
        try:
            result = original_send(server, text)
        except BaseException:
            mark("exit-input-error")
            raise
        mark("exit-input-returned")
        return result
    Server.stop = stop
    runtime_module.send_to_server = send
    return core.main(str(runtime / "bin/alphagsm.exe"), [SERVER_ID, "stop"])


def configure_console_input_encoding(profile, runtime, selected):
    if selected not in ("utf8", "utf16le") or not runtime.resolve().is_relative_to(profile.resolve()):
        raise ValueError("Choose a fixed encoding inside the owned extracted runtime")
    path = runtime / "src/screen/supervisor.py"
    if not path.resolve().is_relative_to(runtime.resolve()) or path.is_symlink():
        raise ValueError("The console writer escaped the extracted runtime")
    with path.open("rb") as source:
        original = source.read(1048577)
    before = b'self.pending.put_nowait(text.encode("utf-8"))'
    after = b'self.pending.put_nowait(text.encode("utf-16-le"))'
    declared = b'self.pending.put_nowait(text.encode(self.input_encoding))'
    production_routing = original.count(declared) == 1 and original.count(before) == 0
    if len(original) > 1048576 or not (original.count(before) == 1 or production_routing):
        raise ValueError("The diagnostic writer did not match the pinned implementation")
    if selected == "utf16le" and production_routing:
        raise ValueError("A diagnostic override cannot replace production encoding routing")
    patched = original.replace(before, after) if selected == "utf16le" else original
    if selected == "utf16le":
        # Evidence-only override in this newly extracted disposable copy. The
        # downloaded archive, source checkout and production patch set stay exact.
        path.write_bytes(patched)
    return {"encoding": "runtime-declared" if production_routing else "utf-16-le" if selected == "utf16le" else "utf-8",
            "diagnosticOverride": selected == "utf16le", "scope": "owned-extracted-runtime-only",
            "beforeSha256": hashlib.sha256(original).hexdigest(), "afterSha256": hashlib.sha256(patched).hexdigest()}


def extract_verified_pack(folder, profile):
    manifest = read_json(folder / "manifest.json")
    if manifest.get("schemaVersion") != 1 or len(manifest.get("packs", [])) != 1:
        raise ValueError("Expected one pinned runtime pack")
    pack = manifest["packs"][0]
    filename = pack["archive"]
    if (pack["target"] != "windows-x86_64" or not re.fullmatch(r"[a-f0-9]{64}", pack["sha256"])
            or Path(filename).name != filename or "\\" in filename or ":" in filename):
        raise ValueError("Expected the adjacent pinned Windows x64 archive")
    archive = folder / filename
    with archive.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    if archive.stat().st_size != pack["archiveBytes"] or digest != pack["sha256"]:
        raise ValueError("The runtime archive failed integrity verification")
    runtime = profile / "local-data/AlphaGSMDesktop/AlphaGSM/runtimes" / (digest + "-" + str(time.time_ns()))
    runtime.mkdir(parents=True)
    with zipfile.ZipFile(archive) as contents:
        for member in contents.infolist():
            relative = Path(member.filename)
            if (relative.is_absolute() or ".." in relative.parts or ":" in member.filename or "\\" in member.filename
                    or stat.S_ISLNK(member.external_attr >> 16)):
                raise ValueError("Unsafe diagnostic archive entry")
        contents.extractall(runtime)
    if not (runtime / "python/python.exe").is_file() or not (runtime / "bin/alphagsm.exe").is_file():
        raise ValueError("The runtime entry points are missing")
    return runtime, pack


def quiet_cli(command, profile, environment, timeout):
    with tempfile.TemporaryFile(dir=profile) as output:
        process = subprocess.run(command, cwd=profile, env=environment, stdin=subprocess.DEVNULL,
                                 stdout=output, stderr=output, timeout=timeout,
                                 creationflags=subprocess.CREATE_NO_WINDOW)
        report = {"exitCode": process.returncode, "outputBytes": output.tell()}
    return report


def private_json(python, arguments, profile, environment):
    process = subprocess.run([str(python), "-I", "-B", *map(str, arguments)], cwd=profile, env=environment,
                             stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                             timeout=45, creationflags=subprocess.CREATE_NO_WINDOW)
    if process.returncode != 0 or len(process.stdout) > 65536:
        raise ValueError("The fixed native diagnostic probe failed")
    return json.loads(process.stdout)


def helper_output(profile):
    def read(name):
        with (profile / name).open("rb") as stream:
            return stream.read(65536).decode("utf-8", errors="replace")
    return safe_helper_output(read("helper.stdout"), read("helper.stderr"))


def terminate_owned_stop_cli(process):
    if process is None or process.poll() is not None:
        return False
    # The bundled Rust launcher waits for a private Python child. Terminating
    # only its parent would leave that child holding metadata locks. The game
    # belongs to the separate first-world helper, never to this Stop CLI tree.
    taskkill = Path(os.environ["SystemRoot"]) / "System32/taskkill.exe"
    result = subprocess.run([str(taskkill), "/PID", str(process.pid), "/T", "/F"],
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                            timeout=10, creationflags=subprocess.CREATE_NO_WINDOW)
    if result.returncode != 0:
        raise ValueError("The owned Stop CLI tree cleanup was not verified")
    process.wait(timeout=10)
    return True


def diagnose_graceful_stop(cli, python, profile, runtime, config, user_config, port, environment, control):
    phases = []
    for mode in ("bundled-cli", "traced-core-entrypoint"):
        output_path = profile / (mode + "-stop.log")
        arguments = ([str(cli), SERVER_ID, "stop"] if mode == "bundled-cli" else
                     [str(python), "-I", "-B", str(Path(__file__).resolve()), "--control", "trace-stop",
                      *map(str, (profile, runtime, config, user_config, port))])
        process = None
        phase = {"entrypoint": mode, "observations": []}
        phases.append(phase)
        with output_path.open("wb") as output:
            try:
                process = subprocess.Popen(arguments, cwd=profile, env=environment, stdin=subprocess.DEVNULL,
                                           stdout=output, stderr=output, creationflags=subprocess.CREATE_NO_WINDOW)
                started = time.monotonic()
                def snapshot(seconds):
                    state = private_json(python, [REPO / "tests/desktop/windows-world-state-probe.py", profile, runtime,
                                                  config, user_config, SERVER_ID], profile, environment)
                    state.pop("startupText", None)
                    state.pop("startupBytesCaptured", None)
                    with output_path.open("rb") as source:
                        raw = source.read(65536)
                    event_path = profile / "stop-events.jsonl"
                    events = event_path.read_text(encoding="utf-8")[:65536] if event_path.exists() else ""
                    return {"seconds": seconds, "elapsedSeconds": round(time.monotonic() - started, 2),
                            "cliRunning": process.poll() is None, "cliExitCode": process.poll(),
                            "running": control("observe")["running"], "outputBytes": output_path.stat().st_size,
                            "stop": safe_stop_output(raw.decode("utf-8", errors="replace"), events), "state": state}
                observations = observe_graceful_stop(process, snapshot)
                phase.update(observations=observations, exitCodeBeforeCleanup=process.poll(),
                             gracefulVerified=process.poll() == 0 and observations[-1]["running"] is False,
                             stopCliTerminatedAfterObservation=process.poll() is None)
            finally:
                # End only this diagnostic CLI after observing it. The core's
                # five-minute product deadline remains unchanged; the game is
                # still verified/force-cleaned by finish_owned_runtime below.
                phase["stopCliTreeTerminated"] = terminate_owned_stop_cli(process)
        if phase["gracefulVerified"] or observations[-1]["running"] is False:
            break
    return {"gracefulVerified": phases[0]["gracefulVerified"], "phases": phases}


def diagnose_exit_input(mode, python, profile, runtime, config, user_config, port, environment):
    exit_payload(mode)  # Reject any freeform command before touching the game.
    prefix = [Path(__file__).resolve(), "--control"]
    context = [profile, runtime, config, user_config, port]
    accepted = private_json(python, [*prefix, "input-" + mode, *context], profile, environment)
    if accepted != {"result": "passed", "mode": mode, "inputAccepted": True}:
        raise ValueError("The fixed game input was not accepted")
    running = [True]
    started = time.monotonic()
    def snapshot(seconds):
        input_state = private_json(python, [*prefix, "input-state", *context], profile, environment)
        if input_state.get("result") != "passed" or type(input_state.get("running")) is not bool:
            raise ValueError("Unexpected input observation result")
        state = private_json(python, [REPO / "tests/desktop/windows-world-state-probe.py", profile, runtime,
                                     config, user_config, SERVER_ID], profile, environment)
        state.pop("startupText", None)
        state.pop("startupBytesCaptured", None)
        running[0] = input_state["running"]
        return {"seconds": seconds, "elapsedSeconds": round(time.monotonic() - started, 2),
                "input": input_state, "state": state}
    observations = observe_graceful_stop(SimpleNamespace(poll=lambda: None if running[0] else 0), snapshot)
    final = observations[-1]
    stopped = (final["input"]["running"] is False and final["state"].get("endpointPresent") is False
               and final["state"].get("processes", {}).get("game", {}).get("present") is False)
    return {"mode": mode, "inputAccepted": True, "freshBeforeLeadingBlankStop": True,
            "gracefulVerified": stopped, "observations": observations}


def run_diagnostic(folder, graceful_stop=False, exit_input=None, console_input_encoding="utf8"):
    report = {"result": "FAIL", "phase": "verify-runtime-pack", "shutdownVerified": False, "snapshots": []}
    profile = Path(tempfile.mkdtemp(prefix="alphagsm-native-world-"))
    helper = None
    candidate_pass = False
    try:
        (profile / ".native-world-diagnostic.json").write_text(json.dumps(
            {"schemaVersion": 1, "purpose": "alphagsm-native-world", "serverId": SERVER_ID}))
        runtime, pack = extract_verified_pack(folder, profile)
        report.update(target=pack["target"], runtimeSha256=pack["sha256"], desktopPatches=pack.get("desktopPatches", []))
        config, user_config = profile / "system.conf", profile / "user.conf"
        data = profile / "game-data"
        (data / "conf").mkdir(parents=True)
        config.write_text(f"[core]\nalphagsm_path={data}\nuserconf={profile / 'user'}\n[server]\ndatapath={data / 'conf'}\n"
                          f"[downloader]\ntarget_path={data / 'downloads'}\ndb_path={data / 'downloads.txt'}\n"
                          f"[screen]\nscreenlog_path={data / 'logs'}\n[runtime]\nbackend=process\n[process]\nbackend=subprocess\n")
        user_config.write_text("# Empty owned diagnostic configuration\n")
        environment = isolated_environment(profile, runtime, config, user_config, os.environ)
        guard_profile(profile, runtime, config, user_config)
        report["consoleInput"] = configure_console_input_encoding(profile, runtime, console_input_encoding)
        python, cli = runtime / "python/python.exe", runtime / "bin/alphagsm.exe"
        with socket.socket() as reservation:
            reservation.bind(("127.0.0.1", 0))
            port = reservation.getsockname()[1]
        report["phase"] = "register-server"
        report["registration"] = quiet_cli([str(cli), SERVER_ID, "create", "terraria.vanilla"], profile, environment, 60)
        if report["registration"]["exitCode"] != 0:
            raise ValueError("The fixed registration operation failed")
        report["phase"] = "download-server"
        report["installation"] = quiet_cli([str(cli), SERVER_ID, "setup", str(port), str(data / "servers" / SERVER_ID),
                                           "--version", "1462", "--noask"], profile, environment, 300)
        if report["installation"]["exitCode"] != 0:
            raise ValueError("The fixed installation operation failed")
        validate_definition(profile, data / "conf" / (SERVER_ID + ".json"), port)
        def control(mode):
            value = private_json(python, [Path(__file__), "--control", mode, profile, runtime, config, user_config, port], profile, environment)
            if set(value) != {"result", "running"} or value["result"] != "passed" or type(value["running"]) is not bool:
                raise ValueError("Unexpected native control report")
            return value
        report["phase"] = "create-world"
        with (profile / "operation-lock-fixture").open("w+b") as lease, (profile / "helper.stdout").open("wb") as stdout, (profile / "helper.stderr").open("wb") as stderr:
            try:
                helper = subprocess.Popen([str(python), "-I", "-B", str(REPO / "src-tauri/scripts/first_start_helper.py"),
                                           "run", str(runtime), str(config), str(user_config), SERVER_ID,
                                           json.dumps({"worldName": "Native diagnostic world", "worldSize": 1})],
                                          cwd=profile, env=environment, stdin=lease, stdout=stdout, stderr=stderr,
                                          creationflags=subprocess.CREATE_NO_WINDOW)
                world_started = time.monotonic()
                def snapshot(seconds):
                    state = private_json(python, [REPO / "tests/desktop/windows-world-state-probe.py", profile, runtime,
                                                  config, user_config, SERVER_ID], profile, environment)
                    value = {"seconds": seconds, "elapsedSeconds": round(time.monotonic() - world_started, 2),
                             "helperRunning": helper.poll() is None, "runtime": control("status"),
                             "helper": helper_output(profile), "state": state}
                    # Preserve completed observations if a later probe times out.
                    report["snapshots"].append(value)
                    return value
                observe_world(helper, snapshot)
                report["helperRunningAtObservation"] = helper.poll() is None
                report["helper"] = {"exitCode": helper.poll(), **helper_output(profile)}
                world = data / "servers" / SERVER_ID / "Worlds" / (SERVER_ID + ".wld")
                candidate_pass = (helper.returncode == 0 and world.is_file() and world.stat().st_size > 0
                                  and "World saved and server started." in report["helper"]["messages"]
                                  and control("status")["running"])
                if candidate_pass and graceful_stop:
                    report["phase"] = "graceful-stop"
                    report["stopCliCleanupVerified"] = False
                    report["gracefulStop"] = diagnose_graceful_stop(cli, python, profile, runtime, config, user_config,
                                                                   port, environment, control)
                    report["stopCliCleanupVerified"] = True
                    candidate_pass = report["gracefulStop"]["gracefulVerified"]
                elif candidate_pass and exit_input is not None:
                    report["phase"] = "exit-input"
                    report["exitInput"] = diagnose_exit_input(exit_input, python, profile, runtime, config, user_config,
                                                               port, environment)
                    candidate_pass = report["exitInput"]["gracefulVerified"]
            finally:
                try:
                    if report.get("stopCliCleanupVerified", True):
                        report["shutdownVerified"] = finish_owned_runtime(helper, control)
                finally:
                    report["helper"] = {"exitCode": helper.poll() if helper else None, **helper_output(profile)}
        report["result"] = "PASS" if candidate_pass else "FAIL"
        report["phase"] = ("complete" if candidate_pass else "graceful-stop" if "gracefulStop" in report
                           else "exit-input" if "exitInput" in report else "create-world")
    except Exception as error:
        report["category"] = "timeout" if isinstance(error, subprocess.TimeoutExpired | TimeoutError) else "file-access" if isinstance(error, OSError) else "invalid-diagnostic-state"
    finally:
        # CLI setup never starts a game. Once the helper is spawned, only the
        # explicit core kill + false status above permits deleting its profile.
        if helper is None:
            report["shutdownVerified"] = True
        if report["shutdownVerified"]:
            try:
                shutil.rmtree(profile)
                report["profileRemoved"] = True
            except OSError:
                report.update(result="FAIL", profileRemoved=False, cleanupCategory="file-access")
        else:
            report.update(result="FAIL", profileRemoved=False)
    return report


def main():
    try:
        require_disposable_runner()
        if sys.argv[1:2] == ["--control"]:
            return runtime_control(sys.argv[2:])
        parser = argparse.ArgumentParser(description=__doc__)
        parser.add_argument("--runtime-pack-dir", required=True, type=Path)
        parser.add_argument("--output", required=True, type=Path)
        comparison = parser.add_mutually_exclusive_group()
        comparison.add_argument("--graceful-stop", action="store_true", help="Observe the real Stop CLI at 5/15/30 seconds before explicit verified cleanup")
        comparison.add_argument("--exit-input", choices=("lf", "crlf"), help="Compare one exact exit newline in a fresh profile before any core Stop command")
        parser.add_argument("--console-input-encoding", choices=("utf8", "utf16le"), default="utf8",
                            help="Evidence-only writer-encoding comparison in the owned extracted runtime, before any game input")
        args = parser.parse_args()
        report = run_diagnostic(args.runtime_pack_dir.resolve(), graceful_stop=args.graceful_stop, exit_input=args.exit_input,
                                console_input_encoding=args.console_input_encoding)
        args.output.write_text(json.dumps(report, indent=2) + "\n")
        print(json.dumps(report))
        return 0 if report["result"] == "PASS" else 1
    except Exception:
        print(json.dumps({"result": "FAIL", "category": "invalid-diagnostic-state"}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
