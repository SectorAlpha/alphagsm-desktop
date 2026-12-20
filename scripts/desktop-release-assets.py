"""Collect only installers that passed their native launch checks."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess

TARGETS = {
    "windows-x86_64": ("Windows", "x64"),
    "windows-aarch64": ("Windows", "ARM64"),
    "macos-x86_64": ("macOS", "Intel"),
    "macos-aarch64": ("macOS", "Apple-Silicon"),
    "linux-x86_64": ("Linux", "x64"),
    "linux-aarch64": ("Linux", "ARM64"),
}
CHECKSUMS = "SHA256SUMS.txt"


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


def stage(target, version, bundle, receipts, output):
    """Bind each public filename to the exact bytes launched on its native runner."""
    files = []
    hashes = {}
    for fmt, relative, name in packages(target, version):
        asset = bundle / relative
        sha = digest(asset)
        report = json.loads((receipts / f"{fmt}.json").read_text(encoding="utf-8-sig"))
        if (report.get("passed") is not True or report.get("target") != target
                or report.get("format") != fmt or report.get("sha256") != sha):
            raise ValueError(f"Installer does not match successful launch evidence: {relative}")
        files.append((asset, name))
        hashes[name] = sha
    output.mkdir(parents=True)
    for source, name in files:
        shutil.copyfile(source, output / name)
    write_checksums(output, hashes)


def assemble(version, inputs, output):
    """Recheck all six independently downloaded CI artifacts before publication."""
    verified = {}
    for target in TARGETS:
        folder = inputs / f"desktop-installers-{target}"
        if not folder.is_dir():
            raise ValueError(f"Missing required build: {folder.name}")
        expected = {name for _, _, name in packages(target, version)}
        if {file.name for file in folder.iterdir()} != expected | {CHECKSUMS}:
            raise ValueError(f"Unexpected or missing files in {folder.name}")
        hashes = {name: digest(folder / name) for name in expected}
        actual = (folder / CHECKSUMS).read_text(encoding="utf-8").splitlines()
        if sorted(actual) != sorted(f"{sha}  {name}" for name, sha in hashes.items()):
            raise ValueError(f"Installer checksum mismatch in {folder.name}")
        verified.update({name: (folder / name, sha) for name, sha in hashes.items()})
    output.mkdir(parents=True)
    for name, (path, _) in verified.items():
        shutil.copyfile(path, output / name)
    write_checksums(output, {name: sha for name, (_, sha) in verified.items()})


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
                 "", f"[Installer SHA-256 checksums]({base}/{CHECKSUMS})", ""])
    return "\n".join(rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("version")
    commands.add_parser("verify-release-tag")
    collect = commands.add_parser("stage")
    collect.add_argument("target", choices=TARGETS)
    collect.add_argument("--bundle", type=Path, default=Path("src-tauri/target/release/bundle"))
    collect.add_argument("--receipts", type=Path, default=Path("installed-launch"))
    collect.add_argument("--output", type=Path, default=Path("release-installers"))
    verify = commands.add_parser("assemble")
    verify.add_argument("--inputs", type=Path, default=Path("native-downloads"))
    verify.add_argument("--output", type=Path, default=Path("verified-release/assets"))
    args = parser.parse_args()
    config = Path("src-tauri/tauri.conf.json")
    version = json.loads(config.read_text(encoding="utf-8"))["version"]
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?", version):
        raise ValueError(f"Invalid desktop installer version in {config}")
    if args.command == "version":
        tag = runtime_tag(version, os.environ["GITHUB_REF"], os.getenv("REQUESTED_VERSION", ""),
                          os.getenv("PUBLISH_DRAFT") == "true", os.environ["GITHUB_SHA"])
        with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as handle:
            handle.write(f"tag={tag}\n")
    elif args.command == "verify-release-tag":
        remote = f'{os.environ["GITHUB_SERVER_URL"]}/{os.environ["GITHUB_REPOSITORY"]}.git'
        verify_release_tag(remote, os.environ["TAG"], os.environ["GITHUB_SHA"])
    elif args.command == "stage":
        stage(args.target, version, args.bundle, args.receipts, args.output)
    else:
        assemble(version, args.inputs, args.output)
        (args.output.parent / "release-notes.md").write_text(
            release_notes(version, os.environ["GITHUB_REPOSITORY"]), encoding="utf-8")
        print(f"Verified 12 native installers for alphagsm-desktop {version} across six targets.")


if __name__ == "__main__":
    main()
