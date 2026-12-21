"""Read only game-module identifiers from ordinary server definition files."""
import json
from pathlib import Path
import re
import sys
import os
import stat
from itertools import islice

def inventory(directory):
    rows = []
    # Only ordinary, direct children are eligible. Secret stores and symlinks
    # never need to be opened to identify a game's module.
    with os.scandir(directory) as entries:
        names = sorted(islice((entry.name for entry in entries if entry.name.endswith(".json")), 1024))
    for name in names:
        server_id = name[:-5]
        if server_id.endswith(".secrets") or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", server_id):
            continue
        try:
            flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
            descriptor = os.open(Path(directory) / name, flags)
            with os.fdopen(descriptor, "rb") as source:
                metadata = os.fstat(source.fileno())
                if not stat.S_ISREG(metadata.st_mode) or metadata.st_size > 65536:
                    continue
                data = source.read(65537)
            if len(data) > 65536:
                continue
            module = json.loads(data).get("module")
            if isinstance(module, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", module):
                rows.append({"serverId": server_id, "moduleId": module})
        except (OSError, ValueError, AttributeError):
            continue
        if len(rows) == 512:
            break
    return rows

if __name__ == "__main__":
    print(json.dumps(inventory(sys.argv[1])))
