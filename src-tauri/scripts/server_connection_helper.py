#!/usr/bin/env python3
"""Emit only the selected runtime's observed process state, never server secrets."""
import contextlib
import io
import json
import os
import sys


def inspect(server_id):
    root = os.environ.get("ALPHAGSM_ROOT")
    if not root:
        raise RuntimeError("AlphaGSM runtime location is unavailable")
    sys.path.insert(0, os.path.join(root, "src"))
    # Runtime imports and module initialization may print diagnostics. Keep the
    # structured result free of arbitrary log lines and configuration values.
    with contextlib.redirect_stdout(io.StringIO()):
        from server.server import Server
        from server.runtime import get_runtime
        server = Server(server_id)
        runtime = get_runtime(server)
        running = runtime.is_running(server)
    if not isinstance(running, bool):
        raise RuntimeError("Runtime did not return a verified boolean state")
    return {"running": running, "runtime": getattr(runtime, "runtime_name", "unknown")}


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(2)
    try:
        sys.stdout.write(json.dumps(inspect(sys.argv[1])))
    except Exception:
        # Detailed module errors could contain credentials. The caller supplies
        # a safe repair message and can direct the operator to existing logs.
        sys.exit(1)
