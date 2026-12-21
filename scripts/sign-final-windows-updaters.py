"""Sign final accepted native installer bytes with the unchanged updater key."""
import importlib.util
import json
from pathlib import Path
import platform
import subprocess

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('release', ROOT / 'scripts/desktop-release-assets.py')
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)
version = json.loads((ROOT / 'src-tauri/tauri.conf.json').read_text())['version']
for fmt in ('msi', 'nsis'):
    state = json.loads((ROOT / 'native-signing' / fmt / 'state.json').read_text())
    receipt = json.loads((ROOT / 'native-signing' / fmt / 'native-signing.json').read_text())
    path = Path(state['artifactPath'])
    if receipt['status'] != 'authenticode' or receipt['provider'] != 'signpath' or release.digest(path) != receipt['installerSha256']:
        raise release.SigningUnavailable('Only final production-native-signed installers can receive updater signatures')
    try:
        subprocess.run([str(ROOT / 'node_modules/.bin/tauri.cmd'), 'signer', 'sign', '--app-version', version, str(path)],
                       check=True, capture_output=True, timeout=120)
    except (subprocess.SubprocessError, OSError):
        raise release.SigningUnavailable('Final Windows updater signing failed') from None
