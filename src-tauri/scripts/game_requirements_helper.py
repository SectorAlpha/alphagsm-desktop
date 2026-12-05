#!/usr/bin/env python3
"""Read module declarations without creating an instance or running configure.

Only the fixed, nonsecret port/directory/version subset has a guided input today. A
CmdSpec is not an exhaustive prerequisite declaration, so absence of an input
must never become a claim that a game has no additional requirements.
"""
import contextlib
import importlib
import inspect as introspection
import io
import json
import os
import sys


def inspect(module_id):
    root = os.environ.get("ALPHAGSM_ROOT")
    if not root:
        raise ValueError("The AlphaGSM runtime location is unavailable")
    sys.path.insert(0, os.path.join(root, "src"))
    # Module import diagnostics can contain configuration values. Return only
    # known metadata; do not import Server or construct a persisted instance.
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        from server.module_catalog import load_default_module_catalog
        catalog = load_default_module_catalog()
        canonical = catalog.resolve(module_id)
        if canonical not in catalog.canonical_modules:
            raise ValueError("Choose a game from this computer's catalog")
        module = importlib.import_module("gamemodules." + canonical)
        spec = getattr(module, "command_args", {}).get("setup")
        configure = getattr(module, "configure", None)
        parameters = introspection.signature(configure).parameters if callable(configure) else {}
        fields = []
        unsupported = []
        manual = False
        if spec is None:
            manual = True
        else:
            arguments = list(spec.requiredarguments) + list(spec.optionalarguments)
            for position, argument in enumerate(arguments):
                key = argument.name.lower()
                required = position < len(spec.requiredarguments)
                if key == "port" and position == 0 and argument.conversion is int and "port" in parameters:
                    fields.append({"key": "port", "label": "Game port", "description": argument.description,
                                   "valueType": "integer", "required": required})
                elif key == "dir" and argument.conversion is str and "dir" in parameters and (
                    position == 0 or (position == 1 and any(field["key"] == "port" for field in fields))
                ):
                    fields.append({"key": "directory", "label": "Installation folder", "description": argument.description,
                                   "valueType": "string", "required": required})
                else:
                    unsupported.append(argument.name)
                    manual = manual or required
            for option in spec.options:
                if option.keyword == "version" and "version" in option.longforms and option.argument is not None and option.conversion is str and "version" in parameters:
                    fields.append({"key": "version", "label": "Game version", "description": option.description,
                                   "valueType": "string", "required": False})
                elif option.keyword != "eula":
                    unsupported.append(str(option.keyword))
        agreement = "minecraftEula" if canonical in ("minecraft.vanilla", "minecraft.paper") and spec and any(
            option.keyword == "eula" and "eula" in option.longforms and option.argument is None and option.value is True
            for option in spec.options
        ) else None
    return {"moduleId": canonical, "requirementsKnown": False, "fields": fields,
            "unsupportedInputs": unsupported, "requiresManualSetup": manual, "agreement": agreement,
            "directoryRequiresPort": any(field["key"] == "port" for field in fields)}


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(2)
    try:
        sys.stdout.write(json.dumps(inspect(sys.argv[1])))
    except Exception:
        # Module exceptions may contain secrets. Native callers provide a safe
        # generic repair message instead of returning arbitrary diagnostics.
        sys.exit(1)
