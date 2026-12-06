"""Inspect only the selected owned runtime's paths and Source query endpoint."""
import contextlib
import errno
import io
import json
import os
import sys

def console_server(server_id):
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        from server.server import Server
        from utils.valve_server import source_console_status
        status = source_console_status(Server(server_id), timeout=5)
    if not isinstance(status, dict) or not all(isinstance(status.get(key), str) for key in ("name", "map")):
        raise ValueError("The live Source console did not return server identity and map")
    return {key: status[key] for key in ("name", "map", "players", "bots", "max_players") if key in status}


def network_unavailable(error, query_error):
    seen = set()
    while isinstance(error, query_error):
        if id(error) in seen:
            return False
        seen.add(id(error))
        if error.__cause__ is None:
            return str(error) == "Query total deadline exceeded"
        error = error.__cause__
    return isinstance(error, (TimeoutError, ConnectionError)) or (
        isinstance(error, OSError) and error.errno in {
            errno.ENETUNREACH, errno.EHOSTUNREACH, errno.ENETDOWN,
            errno.ECONNREFUSED, errno.ECONNRESET, errno.ETIMEDOUT,
        }
    )


def query_server(server_id):
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        from server.server import Server
        from utils.valve_server import source_query_address
        from utils.query import QueryError, a2s_info, parse_a2s_info
        host, port, protocol = source_query_address(Server(server_id))
        if protocol != "a2s":
            raise ValueError("The selected runtime does not declare a Source query endpoint")
        try:
            reply = a2s_info(host, int(port), timeout=2)
        except (QueryError, OSError) as error:
            if not network_unavailable(error, QueryError):
                raise
            info = None
        else:
            info = parse_a2s_info(reply)
            if not isinstance(info, dict):
                raise ValueError("The responding query endpoint returned malformed server information")
    return {"endpoint": {"host": host, "port": int(port), "protocol": protocol}, "info": info}


def inspect_paths():
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        from utils.settings import settings
        from utils.steamcmd import STEAMCMD_DIR, STEAMCMD_SCRIPTS
        from downloader.downloader import DB_PATH, TARGET_PATH
        from screen import _read_settings
        values = {
            "data": settings.user.getsection("core").get("alphagsm_path"),
            "conf": settings.user.getsection("server").get("datapath"),
            "logs": _read_settings()[1],
            "steamcmd": STEAMCMD_DIR,
            "steamcmdScripts": STEAMCMD_SCRIPTS,
            "downloads": TARGET_PATH,
            "downloadDatabase": DB_PATH,
        }
        runtime_backend = settings.user.getsection("runtime").get("backend")
        process_backend = _read_settings()[4]
    return {"paths": {key: os.path.expanduser(str(value)) for key, value in values.items()},
            "runtimeBackend": runtime_backend, "processBackend": process_backend}


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit(2)
    sys.path.insert(0, os.path.join(sys.argv[2], "src"))
    try:
        result = query_server(sys.argv[3]) if sys.argv[1] == "query" else console_server(sys.argv[3]) if sys.argv[1] == "console" else inspect_paths() if sys.argv[1] == "paths" else None
        if result is None:
            sys.exit(2)
        print(json.dumps(result))
    except Exception:
        # Runtime import errors can contain configuration values or secrets.
        sys.exit(1)
