#!/usr/bin/env python3

from __future__ import annotations

import contextlib
import io
import json
import os
import sys
from typing import Any


def _bootstrap_alphagsm() -> None:
    alphagsm_root = os.environ.get("ALPHAGSM_ROOT")
    if not alphagsm_root:
        raise RuntimeError("ALPHAGSM_ROOT environment variable is required")
    sys.path.insert(0, os.path.join(alphagsm_root, "src"))


def _serialize_argspec(arg_spec: Any, *, required: bool) -> dict[str, Any]:
    return {
        "name": str(getattr(arg_spec, "name", "ARG")),
        "description": str(getattr(arg_spec, "description", "")),
        "required": required,
    }


def read_module_commands(server_id: str) -> int:
    from server.server import Server

    server = Server(server_id)
    commands = []
    default_commands = set(getattr(server, "default_commands", ()))
    for command_name in server.module.commands:
      if command_name in default_commands:
        continue
      command_args = server.get_command_args(command_name)
      commands.append(
          {
              "name": command_name,
              "description": server.get_command_description(command_name) or "",
              "requiredArguments": [
                  _serialize_argspec(arg_spec, required=True)
                  for arg_spec in getattr(command_args, "requiredarguments", ())
              ],
              "optionalArguments": [
                  _serialize_argspec(arg_spec, required=False)
                  for arg_spec in getattr(command_args, "optionalarguments", ())
              ],
          }
      )

    payload = {
        "serverId": server.name,
        "moduleId": str(server.data.get("module", "")),
        "commands": commands,
    }
    sys.stdout.write(json.dumps(payload))
    return 0


def run_module_command(server_id: str, command_name: str, args: list[str]) -> int:
    from server.server import Server

    server = Server(server_id)
    default_commands = set(getattr(server, "default_commands", ()))
    if command_name not in server.module.commands or command_name in default_commands:
        raise RuntimeError(f"Unsupported module command: {command_name}")

    stdout_buffer = io.StringIO()
    stderr_buffer = io.StringIO()
    success = True
    exit_code = 0

    with contextlib.redirect_stdout(stdout_buffer), contextlib.redirect_stderr(stderr_buffer):
        try:
            server.run_command(command_name, *args)
        except Exception as error:  # pylint: disable=broad-except
            success = False
            exit_code = 1
            print(str(error), file=sys.stderr)

    payload = {
        "serverId": server.name,
        "command": command_name,
        "args": list(args),
        "success": success,
        "exitCode": exit_code,
        "stdout": stdout_buffer.getvalue(),
        "stderr": stderr_buffer.getvalue(),
    }
    sys.stdout.write(json.dumps(payload))
    return 0


def main(argv: list[str]) -> int:
    _bootstrap_alphagsm()

    if len(argv) < 3:
        raise RuntimeError(
            "Usage: server_module_commands_helper.py <read|run> <server-id> [command] [args-json]"
        )

    command = argv[1]
    server_id = argv[2]
    if command == "read":
        return read_module_commands(server_id)
    if command == "run":
        if len(argv) < 5:
            raise RuntimeError("run requires <command> and <args-json>")
        args = json.loads(argv[4])
        if not isinstance(args, list):
            raise RuntimeError("args-json must decode to a JSON array")
        return run_module_command(server_id, argv[3], [str(value) for value in args])

    raise RuntimeError(f"Unsupported helper command: {command}")


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv))
    except Exception as error:  # pylint: disable=broad-except
        sys.stderr.write(str(error))
        raise SystemExit(1)