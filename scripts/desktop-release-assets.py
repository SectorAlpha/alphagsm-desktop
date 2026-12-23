"""Collect only installers that passed their native launch checks."""

import argparse
import base64
import binascii
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tempfile
import tomllib
from typing import NamedTuple

TARGETS = {
    "windows-x86_64": ("Windows", "x64"),
    "windows-aarch64": ("Windows", "ARM64"),
    "macos-x86_64": ("macOS", "Intel"),
    "macos-aarch64": ("macOS", "Apple-Silicon"),
    "linux-x86_64": ("Linux", "x64"),
    "linux-aarch64": ("Linux", "ARM64"),
}
CHECKSUMS = "SHA256SUMS.txt"
UPDATER_PROVENANCE = "updater-provenance.json"


class SigningUnavailable(ValueError):
    """Required native signing authority is unavailable; never fall back."""


class ReleasePolicy(NamedTuple):
    mode: str
    publisher: str | None = None


def policy_for(target, *, release=True):
    if target not in TARGETS:
        raise ValueError("Unsupported native signing target")
    root = Path(__file__).resolve().parents[1]
    document = json.loads((root / "release/native-signing-policy.json").read_text())
    system = target.split("-")[0]
    record = document.get(system, {})
    allowed = {"windows": ("unsigned-bootstrap", "signpath-required"),
               "macos": ("unsigned-disclosed",), "linux": ("not-applicable",)}
    if document.get("schemaVersion") != 1 or record.get("mode") not in allowed[system]:
        raise ValueError("Unsupported reviewed native signing policy")
    if system == "windows" and not release:
        return ReleasePolicy("unsigned-bootstrap")
    return ReleasePolicy(record["mode"], record.get("publisher"))


def require_native_signing(policy):
    if policy.mode not in ("signpath-required", "unsigned-bootstrap", "unsigned-disclosed", "not-applicable"):
        raise ValueError("Unsupported native signing mode")
    if policy.mode != "signpath-required":
        return
    if (not policy.publisher or any(c in policy.publisher for c in "\r\n\x00")
            or any(not os.environ.get(name, "").strip() for name in
                   ("SIGNPATH_API_TOKEN", "SIGNPATH_ORGANIZATION_ID", "SIGNPATH_PROJECT_SLUG",
                    "SIGNPATH_SIGNING_POLICY_SLUG", "SIGNPATH_APPLICATION_CONFIGURATION",
                    "SIGNPATH_UNINSTALLER_CONFIGURATION", "SIGNPATH_NSIS_CONFIGURATION", "SIGNPATH_MSI_CONFIGURATION"))):
        raise SigningUnavailable("Required native signing provider configuration or approved publisher is unavailable")


def updater_target(target):
    return target.replace("macos-", "darwin-")


def updater_package(target, version):
    """Tauri 2 reuses NSIS/AppImage; macOS updates use the application archive."""
    if target.startswith("macos-"):
        system, cpu = TARGETS[target]
        return ("app", "macos/alphagsm-desktop.app.tar.gz",
                f"alphagsm-desktop-{version}-{system}-{cpu}.app.tar.gz")
    wanted = "nsis" if target.startswith("windows-") else "appimage"
    return next(package for package in packages(target, version) if package[0] == wanted)


def updater_packages(target, version):
    yield updater_package(target, version)
    if target.startswith("windows-"):
        yield next(package for package in packages(target, version) if package[0] == "msi")


def manifest_target(target, fmt):
    return updater_target(target) + ("-msi" if fmt == "msi" else "")


def decode_envelope(encoded, kind):
    try:
        return base64.b64decode(encoded, validate=True).decode("utf-8").splitlines()
    except (ValueError, UnicodeError, binascii.Error) as error:
        raise ValueError(f"Malformed updater {kind}") from error


def signature_text(encoded):
    lines = decode_envelope(encoded, "signature")
    try:
        if (len(lines) != 4 or not lines[0].startswith("untrusted comment: ")
                or not lines[2].startswith("trusted comment: ")):
            raise ValueError()
        signature = base64.b64decode(lines[1], validate=True)
        comment_signature = base64.b64decode(lines[3], validate=True)
        if len(signature) != 74 or signature[:2] not in (b"Ed", b"ED") or len(comment_signature) != 64:
            raise ValueError()
    except (ValueError, binascii.Error) as error:
        raise ValueError("Malformed updater signature") from error
    return "\n".join(lines) + "\n"


def public_key_text(encoded):
    lines = decode_envelope(encoded, "public key")
    try:
        if len(lines) != 2 or not lines[0].startswith("untrusted comment: "):
            raise ValueError()
        key = base64.b64decode(lines[1], validate=True)
        if len(key) != 42 or key[:2] != b"Ed":
            raise ValueError()
    except (ValueError, binascii.Error) as error:
        raise ValueError("Malformed updater public key") from error
    return lines[1]


def verify_signature(asset, encoded, public_key, *, version=None):
    """Delegate cryptographic verification to the maintained minisign implementation."""
    key = public_key_text(public_key)
    signature = signature_text(encoded)
    with tempfile.TemporaryDirectory(prefix="alphagsm-signature-") as directory:
        path = Path(directory) / "artifact.minisig"
        path.write_text(signature, encoding="utf-8")
        try:
            subprocess.run(["minisign", "-Vm", str(asset), "-P", key, "-x", str(path)],
                           check=True, capture_output=True, text=True, timeout=300,
                           env={key: value for key, value in os.environ.items()
                                if not key.startswith(("TAURI_SIGNING_", "SIGNPATH_"))})
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError) as error:
            raise ValueError(f"Updater signature verification failed for {asset.name}") from error
    if version is not None:
        fields = signature.splitlines()[2].removeprefix("trusted comment: ").split("\t")
        versions = [field.removeprefix("version:") for field in fields if field.startswith("version:")]
        if versions != [version]:
            raise ValueError("Updater signature version does not match the release")


def release_base_url(version, repository):
    # The fixed latest endpoint is stable-only. Never attach a prerelease to that feed.
    if not re.fullmatch(r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)", version):
        raise ValueError("Updater publication requires a stable installer version")
    if not re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9_.-]*/[A-Za-z0-9_-][A-Za-z0-9_.-]*", repository):
        raise ValueError("Invalid GitHub release repository")
    return f"https://github.com/{repository}/releases/download/v{version}"


def signed_release(event, ref, publish_draft, default_branch):
    if event == "push" and ref.startswith("refs/tags/"):
        return True
    if event == "workflow_dispatch" and publish_draft:
        if ref.startswith("refs/tags/") or ref == f"refs/heads/{default_branch}":
            return True
        raise ValueError("Signed publication must run from the default branch or a tag")
    return False


def require_signing_key(public_key, version):
    if not os.getenv("TAURI_SIGNING_PRIVATE_KEY", "").strip():
        raise ValueError("Signed release requires the TAURI_SIGNING_PRIVATE_KEY GitHub secret")
    public_key_text(public_key)
    release_base_url(version, "SectorAlpha/alphagsm-desktop")


def verify_signing_key(public_key, version):
    """Sign harmless fixed bytes; the embedded key must authenticate the result."""
    require_signing_key(public_key, version)
    with tempfile.TemporaryDirectory(prefix="alphagsm-key-challenge-") as directory:
        challenge = Path(directory) / "updater-key-challenge.txt"
        challenge.write_bytes(b"AlphaGSM Desktop protected updater signing key challenge v1\n")
        cli = Path("node_modules/.bin/tauri" + (".cmd" if os.name == "nt" else ""))
        try:
            subprocess.run([str(cli.absolute()), "signer", "sign", "--app-version", version, str(challenge)],
                           check=True, capture_output=True, text=True, timeout=90)
            signature = Path(str(challenge) + ".sig").read_text(encoding="utf-8").strip()
            verify_signature(challenge, signature, public_key, version=version)
        except (subprocess.SubprocessError, OSError, ValueError):
            raise ValueError("Protected updater signing key challenge failed") from None
    print("Updater key challenge verified; embedded public-key SHA-256: " + hashlib.sha256(public_key.encode()).hexdigest())


def validate_release_versions(root, version):
    versions = {
        "package.json": json.loads((root / "package.json").read_text(encoding="utf-8")).get("version"),
        "src-tauri/tauri.conf.json": json.loads(
            (root / "src-tauri/tauri.conf.json").read_text(encoding="utf-8")).get("version"),
        "src-tauri/Cargo.toml": tomllib.loads(
            (root / "src-tauri/Cargo.toml").read_text(encoding="utf-8")).get("package", {}).get("version"),
    }
    if any(value != version for value in versions.values()):
        details = ", ".join(f"{path}={value}" for path, value in versions.items())
        raise ValueError(f"Desktop release version mismatch (expected {version}): {details}")


def packages(target, version):
    """Yield format, Tauri bundle path and public download filename."""
    system, cpu = TARGETS[target]
    public = f"alphagsm-desktop-{version}-{system}-{cpu}"
    arch = target.split("-")[1]
    machine = "x64" if arch == "x86_64" else "arm64"
    if system == "Windows":
        yield "nsis", f"nsis/alphagsm-desktop_{version}_{machine}-setup.exe", public + "-Setup.exe"
        yield "msi", f"msi/alphagsm-desktop_{version}_{machine}_en-US.msi", public + ".msi"
    elif system == "macOS":
        dmg_arch = "x64" if arch == "x86_64" else "aarch64"
        yield "dmg", f"dmg/alphagsm-desktop_{version}_{dmg_arch}.dmg", public + ".dmg"
    else:
        deb_arch = "amd64" if arch == "x86_64" else "arm64"
        image_arch = "amd64" if arch == "x86_64" else "aarch64"
        yield "deb", f"deb/alphagsm-desktop_{version}_{deb_arch}.deb", public + ".deb"
        yield "rpm", f"rpm/alphagsm-desktop-{version}-1.{arch}.rpm", public + ".rpm"
        yield "appimage", f"appimage/alphagsm-desktop_{version}_{image_arch}.AppImage", public + ".AppImage"


def runtime_tag(version, ref, requested, draft, sha):
    tag = ref.removeprefix("refs/tags/") if ref.startswith("refs/tags/") else requested
    if not tag:
        tag = version if draft else f"validation-{sha[:12]}"
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._+-]*", tag):
        raise ValueError("Invalid runtime version label")
    tag = tag if tag.startswith("v") else "v" + tag
    if (draft or ref.startswith("refs/tags/")) and tag != f"v{version}":
        raise ValueError(f"Release {tag} must match the installer version v{version} in tauri.conf.json")
    return tag


def verify_release_tag(remote, tag, sha):
    """GitHub ignores --target when a tag already exists. Verify its peeled commit."""
    ref = f"refs/tags/{tag}"
    result = subprocess.run(["git", "ls-remote", remote, ref, ref + "^{}"], check=True,
                            capture_output=True, text=True, timeout=60)
    refs = {name: obj for obj, name in (line.split() for line in result.stdout.splitlines())}
    commit = refs.get(ref + "^{}", refs.get(ref))
    if commit is not None and commit != sha:
        raise ValueError(f"Release tag {tag} points to a different commit than the tested installers")


def digest(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_size == 0:
        raise ValueError(f"Missing or invalid installer: {path}")
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def write_checksums(directory, hashes):
    text = "".join(f"{hashes[name]}  {name}\n" for name in sorted(hashes))
    (directory / CHECKSUMS).write_bytes(text.encode("utf-8"))


def stage(target, version, bundle, receipts, output, *, signed=False):
    """Bind each public filename to the exact bytes launched on its native runner."""
    files = []
    hashes = {}
    reports = {}
    for fmt, relative, name in packages(target, version):
        asset = bundle / relative
        sha = digest(asset)
        report = json.loads((receipts / f"{fmt}.json").read_text(encoding="utf-8-sig"))
        if (report.get("passed") is not True or report.get("target") != target
                or report.get("format") != fmt or report.get("sha256") != sha):
            raise ValueError(f"Installer does not match successful launch evidence: {relative}")
        files.append((asset, name))
        hashes[name] = sha
        reports[fmt] = report
    native_evidence = {}
    if policy_for(target, release=signed).mode == "signpath-required":
        import importlib
        native = importlib.import_module("windows-native-signing")
        for fmt, relative, name in packages(target, version):
            state_dir = Path("native-signing") / fmt
            receipt = json.loads((state_dir / "native-signing.json").read_text())
            installed = json.loads((state_dir / "installed-lifecycle.json").read_text())
            if (receipt.get("status") != "authenticode" or receipt.get("provider") != "signpath"
                    or receipt.get("target") != target or receipt.get("format") != fmt
                    or receipt.get("installerSha256") != hashes[name]
                    or receipt.get("applicationSha256") != reports[fmt].get("installedSha256")
                    or installed.get("passed") is not True or installed.get("uninstallPassed") is not True
                    or installed.get("applicationSha256") != receipt.get("applicationSha256")
                    or installed.get("bundleType") != fmt or installed.get("updaterTarget") != manifest_target(target, fmt)):
                raise SigningUnavailable("Required native installed acceptance is missing or mismatched")
            native.verify(bundle / relative, native.load(state_dir), "installer")
            native_evidence[fmt] = {"installerSha256": receipt["installerSha256"],
                                    "applicationSha256": receipt["applicationSha256"],
                                    "bundleType": fmt, "updaterTarget": installed["updaterTarget"], "uninstallPassed": True}
    provenance = None
    if signed:
        proofs = []
        for fmt, relative, name in updater_packages(target, version):
            asset = bundle / relative
            sha = digest(asset)
            signature = Path(str(asset) + ".sig")
            try:
                signature_sha = digest(signature)
            except ValueError as error:
                raise ValueError(f"Missing or invalid updater signature: {signature.name}") from error
            signature_text(signature.read_text(encoding="utf-8").strip())
            launch_format = "dmg" if fmt == "app" else fmt
            report = reports[launch_format]
            launch = {key: report[key] for key in ("format", "sha256", "passed")}
            if fmt == "app":
                # The updater archive must ship the executable actually installed and launched from DMG.
                binary_path = "alphagsm-desktop.app/Contents/MacOS/alphagsm-desktop"
                try:
                    with tarfile.open(asset, "r:gz") as archive:
                        members = [m for m in archive.getmembers() if m.name.removeprefix("./") == binary_path]
                        if len(members) != 1 or not members[0].isfile():
                            raise ValueError("Missing or duplicate launched executable in updater archive")
                        with archive.extractfile(members[0]) as handle:
                            binary_sha = hashlib.file_digest(handle, "sha256").hexdigest()
                    if binary_sha != report.get("installedSha256"):
                        raise ValueError("Updater archive does not match the launched executable")
                except (tarfile.TarError, KeyError) as error:
                    raise ValueError("Invalid updater archive for launched executable") from error
                launch["installedSha256"] = binary_sha
                files.append((asset, name))
                hashes[name] = sha
            files.append((signature, name + ".sig"))
            hashes[name + ".sig"] = signature_sha
            proofs.append({"file": name, "sha256": sha,
                           "signatureSha256": signature_sha, "launch": launch})
        provenance = {"target": target, "version": version, "artifacts": proofs, "nativeEvidence": native_evidence}
    output.mkdir(parents=True)
    for source, name in files:
        shutil.copyfile(source, output / name)
    write_checksums(output, hashes)
    if provenance is not None:
        (output / UPDATER_PROVENANCE).write_text(json.dumps(provenance, indent=2) + "\n", encoding="utf-8")


def assemble(version, inputs, output, *, public_key=None, repository=None):
    """Recheck all six independently downloaded CI artifacts before publication."""
    verified = {}
    platforms = {}
    signed = public_key is not None
    if signed:
        base = release_base_url(version, repository or "")
        public_key_text(public_key)
    for target in TARGETS:
        folder = inputs / f"desktop-installers-{target}"
        if not folder.is_dir():
            raise ValueError(f"Missing required build: {folder.name}")
        expected = {name for _, _, name in packages(target, version)}
        metadata = {CHECKSUMS}
        if signed:
            for _, _, update_name in updater_packages(target, version):
                expected.update((update_name, update_name + ".sig"))
            metadata.add(UPDATER_PROVENANCE)
        if {file.name for file in folder.iterdir()} != expected | metadata:
            raise ValueError(f"Unexpected or missing files in {folder.name}")
        hashes = {name: digest(folder / name) for name in expected}
        actual = (folder / CHECKSUMS).read_text(encoding="utf-8").splitlines()
        if sorted(actual) != sorted(f"{sha}  {name}" for name, sha in hashes.items()):
            raise ValueError(f"Installer checksum mismatch in {folder.name}")
        if signed:
            provenance = json.loads((folder / UPDATER_PROVENANCE).read_text(encoding="utf-8"))
            updates = list(updater_packages(target, version))
            proofs = provenance.get("artifacts", [])
            if (provenance.get("target") != target or provenance.get("version") != version
                    or len(proofs) != len(updates)):
                raise ValueError(f"Updater provenance mismatch in {folder.name}")
            if policy_for(target, release=signed).mode == "signpath-required":
                native = provenance.get("nativeEvidence", {})
                if set(native) != {"msi", "nsis"}:
                    raise SigningUnavailable("Required native signing evidence is absent")
                for fmt, _, name in packages(target, version):
                    item = native[fmt]
                    if (item.get("installerSha256") != hashes[name] or item.get("bundleType") != fmt
                            or item.get("updaterTarget") != manifest_target(target, fmt)
                            or item.get("uninstallPassed") is not True
                            or not re.fullmatch("[0-9a-f]{64}", item.get("applicationSha256", ""))):
                        raise SigningUnavailable("Required native signing evidence is inconsistent")
            for (update_format, _, update_name), proof in zip(updates, proofs):
                launch_format = "dmg" if update_format == "app" else update_format
                launch_name = next(name for fmt, _, name in packages(target, version) if fmt == launch_format)
                launch = proof.get("launch", {})
                if (proof.get("file") != update_name or proof.get("sha256") != hashes[update_name]
                        or proof.get("signatureSha256") != hashes[update_name + ".sig"]
                        or launch.get("passed") is not True or launch.get("format") != launch_format
                        or launch.get("sha256") != hashes[launch_name]
                        or (update_format == "app" and not re.fullmatch(r"[0-9a-f]{64}", launch.get("installedSha256", "")))):
                    raise ValueError(f"Updater provenance mismatch in {folder.name}")
                signature = (folder / (update_name + ".sig")).read_text(encoding="utf-8").strip()
                verify_signature(folder / update_name, signature, public_key, version=version)
                platforms[manifest_target(target, update_format)] = {"signature": signature, "url": f"{base}/{update_name}"}
        verified.update({name: (folder / name, sha) for name, sha in hashes.items()})
    output.mkdir(parents=True)
    for name, (path, _) in verified.items():
        shutil.copyfile(path, output / name)
    final_hashes = {name: sha for name, (_, sha) in verified.items()}
    if signed:
        manifest = output / "latest.json"
        manifest.write_text(json.dumps({"version": version, "notes": release_notes(version, repository),
                                        "platforms": platforms}, indent=2) + "\n", encoding="utf-8")
        final_hashes[manifest.name] = digest(manifest)
    write_checksums(output, final_hashes)


PUBLIC_MANIFEST = "release-manifest.json"
PUBLIC_PROOF = "release-manifest.sigstore.json"


def native_signing_status():
    return {target: {"status": "authenticode" if policy_for(target).mode == "signpath-required" else policy_for(target).mode,
                     "provider": "signpath" if policy_for(target).mode == "signpath-required" else None} for target in TARGETS}


def public_names(version, signed):
    names = {name for target in TARGETS for _, _, name in packages(target, version)} | {CHECKSUMS}
    if signed:
        names.add("latest.json")
        for target in TARGETS:
            for _, _, name in updater_packages(target, version):
                names.update((name, name + ".sig"))
    return names


def write_public_inventory(directory, version, revision):
    if not re.fullmatch("[0-9a-f]{40}", revision or ""):
        raise ValueError("Public inventory requires the reviewed source revision")
    expected = public_names(version, (directory / "latest.json").exists())
    if {path.name for path in directory.iterdir()} != expected:
        raise ValueError("Unexpected or missing final download inventory")
    files = [{"name": name, "size": (directory / name).stat().st_size,
              "sha256": digest(directory / name)} for name in sorted(expected)]
    record = {"schemaVersion": 1, "version": version, "revision": revision,
              "targets": sorted(TARGETS), "files": files, "nativeSigning": native_signing_status()}
    (directory / PUBLIC_MANIFEST).write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")


def verify_public_subject(path, bundle, *, revision, source_ref, version):
    from core_provenance import verify_subject
    verify_subject(path, bundle, revision=revision, source_ref=source_ref, version=version,
                   repository="SectorAlpha/alphagsm-desktop",
                   workflow="SectorAlpha/alphagsm-desktop/.github/workflows/desktop-release.yml",
                   default_branch="main")


def verify_public_downloads(directory, version, revision, source_ref, *, public_key=None):
    manifest, proof = directory / PUBLIC_MANIFEST, directory / PUBLIC_PROOF
    verify_public_subject(manifest, proof, revision=revision, source_ref=source_ref, version=version)
    record = json.loads(manifest.read_text(encoding="utf-8"))
    signed = (directory / "latest.json").is_file()
    expected = public_names(version, signed)
    if (record.get("schemaVersion") != 1 or record.get("version") != version
            or record.get("revision") != revision or record.get("targets") != sorted(TARGETS)
            or record.get("nativeSigning") != native_signing_status()
            or not isinstance(record.get("files"), list) or len(record["files"]) != len(expected)
            or {path.name for path in directory.iterdir()} != expected | {PUBLIC_MANIFEST, PUBLIC_PROOF}):
        raise ValueError("Downloaded release inventory identity or coverage mismatch")
    seen = set()
    for entry in record["files"]:
        name = entry.get("name") if isinstance(entry, dict) else None
        if (name not in expected or name in seen or entry.get("sha256") != digest(directory / name)
                or entry.get("size") != (directory / name).stat().st_size):
            raise ValueError("Downloaded release inventory digest or size mismatch")
        seen.add(name)
        verify_public_subject(directory / name, proof, revision=revision, source_ref=source_ref, version=version)
    if public_key is not None:
        if not signed:
            raise ValueError("Downloaded release inventory requires signed updater packages")
        feed = json.loads((directory / "latest.json").read_text(encoding="utf-8"))
        if feed.get("version") != version:
            raise ValueError("Downloaded updater version mismatch")
        for target in TARGETS:
            for fmt, _, name in updater_packages(target, version):
                signature = (directory / (name + ".sig")).read_text(encoding="utf-8").strip()
                entry = feed.get("platforms", {}).get(manifest_target(target, fmt), {})
                if entry != {"signature": signature, "url": release_base_url(version, "SectorAlpha/alphagsm-desktop") + "/" + name}:
                    raise ValueError("Downloaded updater manifest identity mismatch")
                verify_signature(directory / name, signature, public_key, version=version)


def release_notes(version, repository):
    base = f"https://github.com/{repository}/releases/download/v{version}"
    rows = ["## Download alphagsm-desktop", "",
            "Choose the installer for your computer. The app includes its AlphaGSM runtime.", "",
            "| Computer | Download |", "| --- | --- |"]
    titles = {"nsis": "Setup EXE", "msi": "MSI", "dmg": "DMG", "deb": "DEB", "rpm": "RPM",
              "appimage": "AppImage"}
    for target, (system, cpu) in TARGETS.items():
        links = [f"[{titles[fmt]}]({base}/{name})" for fmt, _, name in packages(target, version)]
        rows.append(f"| {system} ({cpu.replace('-', ' ')}) | {' · '.join(links)} |")
    rows.extend(["", "On Windows, open the Setup EXE. On macOS, open the DMG and drag alphagsm-desktop into Applications.",
                 "On Linux, open the DEB or RPM with your software installer. To run an AppImage, allow it to run as a program in its file properties.",
                 "", "macOS: Not signed with Apple Developer ID or notarized. Release provenance and update signatures are verified.",
                 ("Windows: Native publisher signatures verified through SignPath." if policy_for("windows-x86_64").mode == "signpath-required" else
                  "Windows: Unsigned bootstrap; free native publisher signing approval is pending."),
                 "", f"[Release provenance inventory]({base}/{PUBLIC_MANIFEST}) · [Sigstore proof]({base}/{PUBLIC_PROOF})",
                 "", f"[Installer SHA-256 checksums]({base}/{CHECKSUMS})", ""])
    return "\n".join(rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("version")
    commands.add_parser("signing-mode")
    commands.add_parser("require-signing-key")
    commands.add_parser("verify-signing-key")
    commands.add_parser("verify-release-tag")
    native = commands.add_parser("native-policy")
    native.add_argument("--require-provider", action="store_true")
    public = commands.add_parser("verify-public-downloads")
    public.add_argument("--directory", type=Path, required=True)
    public.add_argument("--source-ref", required=True)
    collect = commands.add_parser("stage")
    collect.add_argument("target", choices=TARGETS)
    collect.add_argument("--bundle", type=Path, default=Path("src-tauri/target/release/bundle"))
    collect.add_argument("--receipts", type=Path, default=Path("installed-launch"))
    collect.add_argument("--output", type=Path, default=Path("release-installers"))
    collect.add_argument("--signed", action="store_true", default=os.getenv("SIGNED_UPDATERS") == "true")
    verify = commands.add_parser("assemble")
    verify.add_argument("--inputs", type=Path, default=Path("native-downloads"))
    verify.add_argument("--output", type=Path, default=Path("verified-release/assets"))
    verify.add_argument("--signed", action="store_true", default=os.getenv("SIGNED_UPDATERS") == "true")
    args = parser.parse_args()
    config = Path("src-tauri/tauri.conf.json")
    settings = json.loads(config.read_text(encoding="utf-8"))
    version = settings["version"]
    validate_release_versions(Path("."), version)
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?", version):
        raise ValueError(f"Invalid desktop installer version in {config}")
    if args.command == "native-policy":
        policy = policy_for("windows-x86_64", release=os.environ.get("SIGNED_UPDATERS") == "true")
        if args.require_provider:
            if policy.mode != "signpath-required":
                raise SigningUnavailable("Reviewed source has not activated required native signing")
            require_native_signing(policy)
        if os.environ.get("GITHUB_OUTPUT"):
            with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as handle:
                handle.write("mode=" + policy.mode + "\n")
        print(policy.mode)
    elif args.command == "signing-mode":
        signed = signed_release(os.environ["GITHUB_EVENT_NAME"], os.environ["GITHUB_REF"],
                                os.getenv("PUBLISH_DRAFT") == "true", os.environ["DEFAULT_BRANCH"])
        with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as handle:
            handle.write(f"signed={'true' if signed else 'false'}\n")
    elif args.command == "require-signing-key":
        require_signing_key(settings.get("plugins", {}).get("updater", {}).get("pubkey", ""), version)
    elif args.command == "verify-signing-key":
        verify_signing_key(settings.get("plugins", {}).get("updater", {}).get("pubkey", ""), version)
    elif args.command == "version":
        tag = runtime_tag(version, os.environ["GITHUB_REF"], os.getenv("REQUESTED_VERSION", ""),
                          os.getenv("PUBLISH_DRAFT") == "true", os.environ["GITHUB_SHA"])
        with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as handle:
            handle.write(f"tag={tag}\n")
    elif args.command == "verify-release-tag":
        remote = f'{os.environ["GITHUB_SERVER_URL"]}/{os.environ["GITHUB_REPOSITORY"]}.git'
        verify_release_tag(remote, os.environ["TAG"], os.environ["GITHUB_SHA"])
    elif args.command == "verify-public-downloads":
        verify_public_downloads(args.directory, version, os.environ["GITHUB_SHA"], args.source_ref,
                                public_key=settings["plugins"]["updater"]["pubkey"])
    elif args.command == "stage":
        stage(args.target, version, args.bundle, args.receipts, args.output, signed=args.signed)
    else:
        key = settings.get("plugins", {}).get("updater", {}).get("pubkey", "") if args.signed else None
        assemble(version, args.inputs, args.output, public_key=key, repository=os.environ["GITHUB_REPOSITORY"])
        if args.signed:
            write_public_inventory(args.output, version, os.environ["GITHUB_SHA"])
        (args.output.parent / "release-notes.md").write_text(
            release_notes(version, os.environ["GITHUB_REPOSITORY"]), encoding="utf-8")
        print(f"Verified 12 native installers for alphagsm-desktop {version} across six targets."
              + (" Eight updater payload signatures verified; latest.json is ready for the release draft." if args.signed else ""))


if __name__ == "__main__":
    main()
