"""Native installed acceptance for a single stamped/signed MSI or NSIS lane."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import importlib
native = importlib.import_module('windows-native-signing')
spec = importlib.util.spec_from_file_location('native_installer', ROOT / 'scripts/check-installed-desktop.py')
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--state', type=Path, required=True)
parser.add_argument('--skip-window', action='store_true', help='Only for isolated signing-hook fixtures')
args = parser.parse_args()
state = native.load(args.state)
# Installed code and OS installer processes never inherit signing authority.
for name in list(os.environ):
    if name.startswith(('SIGNPATH_', 'TAURI_SIGNING_')):
        os.environ.pop(name, None)
if args.skip_window and not state['testCertificate']:
    raise ValueError('Production native acceptance cannot skip the installed GUI')
if os.environ.get('GITHUB_ACTIONS') != 'true' or os.environ.get('RUNNER_ENVIRONMENT') != 'github-hosted':
    raise ValueError('Disposable GitHub-hosted native runner required')
artifact = Path(state['artifactPath'])
receipt = json.loads((args.state / 'native-signing.json').read_text())
if native.digest(artifact) != receipt['installerSha256']:
    raise ValueError('Installer changed after final signing')
report = {'target': state['target'], 'format': state['format'], 'status': receipt['status'], 'passed': False}
temporary = tempfile.TemporaryDirectory(prefix='alphagsm-signed-installed-', dir=os.environ['RUNNER_TEMP'])
try:
    root = Path(temporary.name)
    with installer.install_windows(artifact, state['format'], root) as binary:
        if native.digest(binary) != state['applicationSha256']:
            raise ValueError('Installed application differs from accepted stamped/signed bytes')
        native.verify(binary, state, 'application')
        if state['testCertificate']:
            production = subprocess.run(['pwsh', '-NoProfile', '-NonInteractive', '-File',
                str(ROOT / 'scripts/verify-windows-release.ps1'), '-ArtifactPath', str(binary),
                '-ExpectedPublisher', 'CN=AlphaGSM CI TEST CERTIFICATE - NOT A RELEASE PUBLISHER',
                '-ExpectedVersion', state['version'], '-Role', 'application', '-Target', state['target']],
                capture_output=True, timeout=180)
            if production.returncode == 0:
                raise ValueError('A fixture certificate was accepted by production trust policy')
            diagnostic = production.stderr.decode('utf-8', errors='replace')
            if not any(message in diagnostic for message in
                       ('Native release trust verification failed', 'Trusted timestamped native signing is required')):
                raise ValueError('Production verifier did not reach the expected native certificate rejection gate')
            report['productionRejectedTestCertificate'] = True
        observation = json.loads(native.run([binary, '--release-format-receipt'], timeout=30).stdout)
        target = state['target'] + ('-msi' if state['format'] == 'msi' else '')
        if observation != {'bundleType': state['format'], 'updaterTarget': target}:
            native.save(args.state / 'installed-lifecycle.json', {**report, 'observation': observation})
            raise ValueError('Installed package lost its format-specific updater identity: ' + json.dumps(observation))
        owned = {'alphagsm-desktop.exe'}
        if state['format'] == 'nsis':
            uninstaller = binary.parent / 'uninstall.exe'
            native.verify(uninstaller, state, 'uninstaller')
            expected = json.loads((args.state / 'uninstaller-accepted.json').read_text())['sha256']
            if native.digest(uninstaller) != expected:
                raise ValueError('Installed uninstaller differs from accepted signed hook output')
            owned.add('uninstall.exe')
        installed = {str(path.relative_to(binary.parent)).replace('\\', '/') for path in binary.parent.rglob('*.exe')}
        if installed != owned | set(state['ownedHelpers']):
            raise ValueError('Unclassified installed executable; update owned/upstream inventory explicitly')
        report.update(observation, applicationSha256=native.digest(binary), ownedExecutables=sorted(installed))
        if not args.skip_window:
            report['window'] = installer.launch(binary, state['format'], state['target'], root)
    report['uninstallPassed'] = True
finally:
    # Reuse the normal installed-app harness's bounded retries for a transient
    # Windows uninstaller image lock; persistent/unrelated cleanup errors fail.
    installer.cleanup_temporary(temporary)
report['passed'] = True
native.save(args.state / 'installed-lifecycle.json', report)
print('Installed format, exact signed app/uninstaller bytes, updater routing and uninstall verified; status=' + receipt['status'])
