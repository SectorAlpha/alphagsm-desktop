"""Read-only installation check using the pack's interpreter and game catalog."""
from pathlib import Path
import json
import sys

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / "src"))
# These imports cover both CLI helpers and every pinned runtime dependency.
import core  # noqa: E402,F401
import server  # noqa: E402,F401
import crontab  # noqa: E402,F401
import dns.resolver  # noqa: E402,F401
import html5lib  # noqa: E402,F401
from server.module_catalog import load_default_module_catalog  # noqa: E402

catalog = load_default_module_catalog()
print(json.dumps({"modules": list(catalog.canonical_modules)}))
