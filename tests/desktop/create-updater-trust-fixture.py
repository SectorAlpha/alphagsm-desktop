"""Create ephemeral native updater fixtures with the pinned maintained Tauri CLI."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', type=Path, required=True)
args = parser.parse_args()
cli = str(Path('node_modules/.bin/tauri' + ('.cmd' if os.name == 'nt' else '')).absolute())
env = {key: value for key, value in os.environ.items() if not key.startswith('TAURI_')}
with tempfile.TemporaryDirectory(prefix='alphagsm-updater-fixture-') as directory:
    key, payload = Path(directory, 'key'), Path(directory, 'payload.txt')
    payload.write_bytes(b'AlphaGSM ephemeral update fixture\n')
    subprocess.run([cli, 'signer', 'generate', '--ci', '-p', '', '-w', str(key)],
                   check=True, capture_output=True, env=env, timeout=60)
    subprocess.run([cli, 'signer', 'sign', '-f', str(key), '-p', '', '--app-version', '0.2.0', str(payload)],
                   check=True, capture_output=True, env=env, timeout=60)
    record = {'publicKey': Path(str(key) + '.pub').read_text().strip(),
              'signature': Path(str(payload) + '.sig').read_text().strip(),
              'payload': payload.read_text()}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(record), encoding='utf-8')
