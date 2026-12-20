#!/usr/bin/env python3

from __future__ import annotations

import json
import os
import sys
from typing import Any


def _bootstrap_alphagsm() -> None:
    alphagsm_root = os.environ.get("ALPHAGSM_ROOT")
    if not alphagsm_root:
        raise RuntimeError("ALPHAGSM_ROOT environment variable is required")
    sys.path.insert(0, os.path.join(alphagsm_root, "src"))


def _to_json_compatible(value: Any) -> Any:
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, dict):
        return {str(key): _to_json_compatible(inner) for key, inner in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [_to_json_compatible(inner) for inner in value]
    return str(value)


def _display_value(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, (dict, list, tuple, set)):
        return json.dumps(_to_json_compatible(value), separators=(",", ":"), sort_keys=True)
    return str(value)


def _build_payload(server):
    from server.settable_keys import get_effective_aliases

    schema = server.get_setting_schema()
    settings = []
    for _, spec in sorted(schema.items(), key=lambda item: str(item[1].canonical_key)):
        storage_key = spec.storage_key or spec.canonical_key
        current_value = server.data.get(storage_key)
        settings.append(
            {
                "canonicalKey": spec.canonical_key,
                "storageKey": storage_key,
                "description": spec.description,
                "valueType": spec.value_type,
                "applyTo": list(spec.apply_to),
                "aliases": list(get_effective_aliases(spec, schema)),
                "secret": bool(spec.secret),
                "examples": list(spec.examples),
                "hasValue": storage_key in server.data,
                "currentValue": _to_json_compatible(current_value),
                "displayValue": _display_value(current_value),
            }
        )

    return {
        "serverId": server.name,
        "moduleId": str(server.data.get("module", "")),
        "settings": settings,
    }


def read_settings(server_id: str) -> int:
    from server.server import Server

    payload = _build_payload(Server(server_id))
    sys.stdout.write(json.dumps(payload))
    return 0


def write_setting(server_id: str, key: str, value: str) -> int:
    from server.server import Server
    from server.settable_keys import resolve_requested_key

    server = Server(server_id)
    server.doset(key, value)
    resolved = resolve_requested_key(key, server.get_setting_schema())
    storage_key = resolved.storage_key
    current_value = server.data.get(storage_key)
    payload = {
        "serverId": server.name,
        "canonicalKey": resolved.canonical_key,
        "storageKey": storage_key,
        "success": True,
        "currentValue": _to_json_compatible(current_value),
        "displayValue": _display_value(current_value),
    }
    sys.stdout.write(json.dumps(payload))
    return 0


def main(argv: list[str]) -> int:
    _bootstrap_alphagsm()

    if len(argv) < 3:
        raise RuntimeError("Usage: server_settings_helper.py <read|write> <server-id> [key] [value]")

    command = argv[1]
    server_id = argv[2]
    if command == "read":
        return read_settings(server_id)
    if command == "write":
        if len(argv) < 5:
            raise RuntimeError("write requires <key> and <value>")
        return write_setting(server_id, argv[3], argv[4])

    raise RuntimeError(f"Unsupported helper command: {command}")


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv))
    except Exception as error:  # pylint: disable=broad-except
        sys.stderr.write(str(error))
        raise SystemExit(1)