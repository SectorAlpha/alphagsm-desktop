#!/usr/bin/env python3
"""Separate per-format native signing lanes, including a bounded NSIS hook rendezvous."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('desktop_release_native', ROOT / 'scripts/desktop-release-assets.py')
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


def run(command, *, timeout=600, **kwargs):
    try:
        environment = kwargs.pop('env', os.environ)
        kwargs['env'] = {key: value for key, value in environment.items()
                         if not key.startswith(('SIGNPATH_', 'TAURI_SIGNING_'))}
        return subprocess.run([str(arg) for arg in command], check=True, capture_output=True,
                              text=True, timeout=timeout, **kwargs)
    except (subprocess.SubprocessError, OSError) as error:
        # Fixture diagnostics contain no production credentials. Production errors
        # remain fixed public text; no provider environment/output is persisted.
        if (os.environ.get('ALPHAGSM_TEST_CERT_THUMBPRINT') and not os.environ.get('SIGNPATH_API_TOKEN')
                and not os.environ.get('TAURI_SIGNING_PRIVATE_KEY')):
            print(str(getattr(error, 'stderr', ''))[-8000:], file=sys.stderr)
        raise RuntimeError('Native signing lifecycle command failed; inspect public stage/role evidence') from None


def digest(path):
    return release.digest(Path(path))


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix('.pending')
    temporary.write_text(json.dumps(value, indent=2), encoding='utf-8')
    temporary.replace(path)


def load(state):
    return json.loads((state / 'state.json').read_text())


def cli(*arguments):
    return [ROOT / 'node_modules/.bin/tauri.cmd', *arguments]


def verify(path, state, role):
    policy = release.policy_for(state['target'])
    if state['testCertificate']:
        if (os.environ.get('GITHUB_ACTIONS') != 'true' or os.environ.get('RUNNER_ENVIRONMENT') != 'github-hosted'
                or os.environ.get('SIGNPATH_API_TOKEN') or not os.environ.get('ALPHAGSM_TEST_CERT_THUMBPRINT')):
            raise ValueError('Test certificate verification is restricted to isolated credential-free hosted CI')
        # A test certificate is deliberately never accepted as production trust.
        command = ["pwsh", "-NoProfile", "-Command",
                   "$s=Get-AuthenticodeSignature -LiteralPath $env:ALPHAGSM_TEST_ARTIFACT; "
                   "if($s.Status -ne 'Valid' -or $s.SignerCertificate.Thumbprint -ne $env:ALPHAGSM_TEST_CERT_THUMBPRINT){throw 'Test fixture signature failed'}"]
        run(command, env={**os.environ, 'ALPHAGSM_TEST_ARTIFACT': str(Path(path).resolve())})
    else:
        if not policy.publisher:
            raise release.SigningUnavailable("Approved publisher identity is required")
        run(['pwsh', '-NoProfile', '-NonInteractive', '-File', ROOT / 'scripts/verify-windows-release.ps1',
             '-ArtifactPath', path, '-ExpectedPublisher', policy.publisher, '-ExpectedVersion', state['version'],
             '-Target', state['target'], '-Role', role], timeout=180)


def test_sign(path):
    if (os.environ.get('GITHUB_ACTIONS') != 'true' or os.environ.get('RUNNER_ENVIRONMENT') != 'github-hosted'
            or os.environ.get('SIGNPATH_API_TOKEN') or not os.environ.get('ALPHAGSM_TEST_CERT_THUMBPRINT')):
        raise ValueError('Ephemeral test signing cannot run in a production provider context')
    run(['pwsh', '-NoProfile', '-Command',
         "$cert=Get-Item ('Cert:\\CurrentUser\\My\\'+$env:ALPHAGSM_TEST_CERT_THUMBPRINT); "
         "$result=Set-AuthenticodeSignature -LiteralPath $env:ALPHAGSM_TEST_ARTIFACT -Certificate $cert -HashAlgorithm SHA256; "
         "if($result.Status -ne 'Valid'){throw 'Ephemeral test signing failed'}"],
        env={**os.environ, 'ALPHAGSM_TEST_ARTIFACT': str(Path(path).resolve())})


def prepare(state_dir, target, fmt, *, test_certificate=False):
    if os.name != 'nt' or target not in ('windows-x86_64', 'windows-aarch64') or fmt not in ('msi', 'nsis'):
        raise ValueError('A native Windows format lane is required')
    settings = json.loads((ROOT / 'src-tauri/tauri.conf.json').read_text())
    version = settings['version']
    if not test_certificate:
        release.require_native_signing(release.policy_for(target))
        if release.policy_for(target).mode != 'signpath-required':
            raise release.SigningUnavailable('Source policy has not activated approved provider signing')
    owned = json.loads((ROOT / 'release/windows-owned-binaries.json').read_text())
    if owned['application'] != 'alphagsm-desktop.exe' or owned['helpers']:
        raise ValueError('Owned-helper additions require reviewed exact provider configurations before signing')
    app = ROOT / 'src-tauri/target/release/alphagsm-desktop.exe'
    artifact = ROOT / 'src-tauri/target/release/bundle' / next(relative for kind, relative, _ in release.packages(target, version) if kind == fmt)
    state = {'target': target, 'format': fmt, 'version': version, 'appPath': str(app),
             'artifactPath': str(artifact), 'testCertificate': test_certificate,
             'ownedHelpers': [], 'upstreamPlugins': owned['upstreamWixPlugins' if fmt == 'msi' else 'upstreamNsisPlugins']}
    state['unsignedSourceSha256'] = digest(app)
    save(state_dir / 'state.json', state)
    shutil.copyfile(app, state_dir / 'unsigned-source.exe')
    (state_dir / 'application').mkdir(parents=True)
    # The supported signCommand hook runs after per-format patching. Tauri
    # restores its input EXE when bundling returns, so capture at that hook,
    # without signing anything in this disposable preliminary bundle.
    config = {'bundle': {'createUpdaterArtifacts': False, 'windows': {'signCommand': {
        'cmd': sys.executable, 'args': [str(Path(__file__).resolve()), 'capture-stamped', '--state', str(state_dir.resolve()), '%1']}}}}
    run(cli('bundle', '--bundles', fmt, '--config', json.dumps(config)), timeout=900)
    candidate = state_dir / 'application/alphagsm-desktop.exe'
    if not artifact.is_file() or not candidate.is_file():
        raise ValueError('Preliminary bundle did not capture its exact stamped application')
    observed = json.loads(run([candidate, '--release-format-receipt'], timeout=30).stdout)
    expected_target = target + ('-msi' if fmt == 'msi' else '')
    if observed != {'bundleType': fmt, 'updaterTarget': expected_target}:
        raise ValueError('Preliminary capture did not retain the requested format: ' + json.dumps(observed))
    state['preliminaryObservation'] = observed
    save(state_dir / 'state.json', state)
    print('Captured unsigned per-format app before Tauri restoration: ' + json.dumps(observed))
    artifact.unlink()


def accept_application(state_dir, signed_dir):
    state = load(state_dir)
    candidate = signed_dir / 'alphagsm-desktop.exe'
    if {p.name for p in signed_dir.iterdir()} != {'alphagsm-desktop.exe'}:
        raise ValueError('Provider returned an unexpected application inventory')
    verify(candidate, state, 'application')
    shutil.copyfile(candidate, state['appPath'])
    state['applicationSha256'] = digest(candidate)
    save(state_dir / 'state.json', state)


def hook(state_dir, path):
    state = load(state_dir)
    path = path.resolve(strict=True)
    if path == Path(state['appPath']).resolve():
        if digest(path) != state['applicationSha256']:
            raise ValueError('Bundler changed the already accepted signed application')
        return
    if path == Path(state['artifactPath']).resolve():
        # Final outer installer signing is an explicit later origin-verified action.
        return
    # Tauri copies these vendor tools into exact per-format build paths. An
    # application DLL cannot become a vendor exclusion by borrowing a basename.
    arch = {'windows-x86_64': 'x64', 'windows-aarch64': 'arm64'}[state['target']]
    build = ROOT / 'src-tauri/target/release'
    if state['format'] == 'msi':
        upstream_path = build / 'wix' / arch / 'wix' / path.name
    else:
        upstream_path = build / 'nsis' / arch / 'Plugins/x86-unicode'
        if path.name == 'nsis_tauri_utils.dll':
            upstream_path /= 'additional'
        upstream_path /= path.name
    if (path.suffix.lower() == '.dll' and path.name in state['upstreamPlugins']
            and path == upstream_path.resolve()):
        save(state_dir / ('upstream-' + path.name + '.json'), {'name': path.name, 'sha256': digest(path), 'signedByDesktop': False})
        return
    if state['format'] != 'nsis' or (state_dir / 'uninstaller-accepted.json').exists():
        raise ValueError('Unknown project binary requested native signing')
    roots = [Path(value).resolve() for key in ('RUNNER_TEMP', 'TEMP', 'TMP') if (value := os.environ.get(key))]
    roots.extend((ROOT / 'src-tauri/target/release' / relative).resolve() for relative in ('nsis', 'bundle/nsis'))
    if not any(path.is_relative_to(root) for root in roots):
        raise ValueError('Generated uninstaller must belong to this runner/build temporary surface')
    metadata = json.loads(run(['pwsh', '-NoProfile', '-Command',
                              "$v=[Diagnostics.FileVersionInfo]::GetVersionInfo($env:ALPHAGSM_HOOK_FILE); "
                              "@{product=$v.ProductName;version=$v.ProductVersion}|ConvertTo-Json -Compress"],
                             env={**os.environ, 'ALPHAGSM_HOOK_FILE': str(path)}).stdout)
    if metadata != {'product': 'alphagsm-desktop', 'version': state['version']}:
        raise ValueError('Generated uninstaller ownership/version could not be established')
    if state['testCertificate']:
        test_sign(path)
    else:
        request = state_dir / 'uninstaller-request/uninstaller.exe'
        request.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, request)
        save(state_dir / 'uninstaller-request.json', {'role': 'uninstaller', 'sha256': digest(path)})
        response = state_dir / 'uninstaller-response/uninstaller.exe'
        deadline = time.monotonic() + 600
        while not (state_dir / 'uninstaller-response-ready.json').is_file():
            if time.monotonic() >= deadline:
                raise release.SigningUnavailable('Generated uninstaller signing timed out')
            time.sleep(0.25)
        verify(response, state, 'uninstaller')
        shutil.copyfile(response, path)
    save(state_dir / 'uninstaller-accepted.json', {'role': 'uninstaller', 'sha256': digest(path)})


def bundle_worker(state_dir):
    state = load(state_dir)
    config = {'bundle': {'createUpdaterArtifacts': False, 'windows': {'signCommand': {
        'cmd': sys.executable, 'args': [str(Path(__file__).resolve()), 'hook', '--state', str(state_dir.resolve()), '%1']}}}}
    try:
        run(cli('bundle', '--bundles', state['format'], '--no-binary-patching', '--config', json.dumps(config)), timeout=900, env={key: value for key, value in os.environ.items() if not key.startswith('SIGNPATH_')})
        if digest(state['appPath']) != state['applicationSha256']:
            raise ValueError('Rebundling changed accepted application bytes')
        if state['format'] == 'nsis' and not (state_dir / 'uninstaller-accepted.json').is_file():
            raise ValueError('NSIS did not execute the generated uninstaller signing hook')
        save(state_dir / 'bundle-result.json', {'passed': True})
    except Exception:
        save(state_dir / 'bundle-result.json', {'passed': False})
        raise


def wait(state_dir, request=False):
    deadline = time.monotonic() + (180 if request else 900)
    expected = state_dir / ('uninstaller-request.json' if request else 'bundle-result.json')
    while not expected.exists():
        if (state_dir / 'bundle-result.json').exists() or time.monotonic() >= deadline:
            raise RuntimeError('Native format bundle failed or timed out before signing handoff')
        time.sleep(0.5)
    if not request and json.loads(expected.read_text()).get('passed') is not True:
        raise RuntimeError('Native format bundle failed')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation', choices=('prepare', 'capture-stamped', 'accept-application', 'hook', 'bundle-worker', 'start-bundle', 'wait-request', 'wait-bundle', 'accept-installer', 'release-uninstaller', 'test-sign', 'restore-source', 'stop'))
    parser.add_argument('--state', type=Path, required=True)
    parser.add_argument('--target')
    parser.add_argument('--format')
    parser.add_argument('--signed', type=Path)
    parser.add_argument('--test-certificate', action='store_true')
    parser.add_argument('artifact', nargs='?', type=Path)
    args = parser.parse_args()
    state_dir = args.state.resolve()
    if args.operation == 'prepare': prepare(state_dir, args.target, args.format, test_certificate=args.test_certificate)
    elif args.operation == 'capture-stamped':
        state = load(state_dir)
        if args.artifact.resolve() == Path(state['appPath']).resolve():
            shutil.copyfile(args.artifact, state_dir / 'application/alphagsm-desktop.exe')
    elif args.operation == 'accept-application': accept_application(state_dir, args.signed)
    elif args.operation == 'hook': hook(state_dir, args.artifact)
    elif args.operation == 'restore-source':
        state = load(state_dir)
        backup = state_dir / 'unsigned-source.exe'
        if digest(backup) != state['unsignedSourceSha256']:
            raise ValueError('Unsigned source backup changed during native signing')
        shutil.copyfile(backup, state['appPath'])
    elif args.operation == 'test-sign': test_sign(args.artifact)
    elif args.operation == 'bundle-worker': bundle_worker(state_dir)
    elif args.operation == 'start-bundle':
        log = (state_dir / 'bundle.log').open('wb')
        worker = subprocess.Popen([sys.executable, __file__, 'bundle-worker', '--state', str(state_dir)], stdout=log, stderr=log)
        save(state_dir / 'worker.json', {'pid': worker.pid})
    elif args.operation.startswith('wait-'): wait(state_dir, request=args.operation == 'wait-request')
    elif args.operation == 'release-uninstaller':
        state = load(state_dir)
        response_dir = state_dir / 'uninstaller-response'
        if {p.name for p in response_dir.iterdir()} != {'uninstaller.exe'}:
            raise ValueError('Unexpected provider uninstaller inventory')
        verify(response_dir / 'uninstaller.exe', state, 'uninstaller')
        save(state_dir / 'uninstaller-response-ready.json', {'verified': True})
    elif args.operation == 'accept-installer':
        state = load(state_dir)
        name = Path(state['artifactPath']).name
        if {p.name for p in args.signed.iterdir()} != {name}:
            raise ValueError('Provider returned an unexpected installer inventory')
        verify(args.signed / name, state, 'installer')
        shutil.copyfile(args.signed / name, state['artifactPath'])
        save(state_dir / 'native-signing.json', {'target': state['target'], 'format': state['format'],
             'applicationSha256': state['applicationSha256'], 'installerSha256': digest(state['artifactPath']),
             'ownedHelpers': state['ownedHelpers'], 'status': 'test-certificate' if state['testCertificate'] else 'authenticode',
             'provider': None if state['testCertificate'] else 'signpath'})
    elif args.operation == 'stop' and (state_dir / 'worker.json').exists() and not (state_dir / 'bundle-result.json').exists():
        subprocess.run(['taskkill', '/PID', str(json.loads((state_dir / 'worker.json').read_text())['pid']), '/T', '/F'], capture_output=True, timeout=30)

if __name__ == '__main__':
    main()
