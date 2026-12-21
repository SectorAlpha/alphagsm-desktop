"""Shared release-pin validation for native core distributions."""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import platform
import re
import shutil
import stat
import struct
import tempfile
import unicodedata
import urllib.request
import zipfile

REPOSITORY = "SectorAlpha/AlphaGSM"
ORIGIN = "https://github.com/" + REPOSITORY
TARGETS = {f"{system}-{arch}" for system in ("linux", "macos", "windows")
           for arch in ("x86_64", "aarch64")}
MAX_BYTES = 2 * 1024**3


def digest(path):
    checksum = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            checksum.update(block)
    return checksum.hexdigest()


def native_target():
    systems = {"Linux": "linux", "Darwin": "macos", "Windows": "windows"}
    arches = {"x86_64": "x86_64", "amd64": "x86_64", "arm64": "aarch64", "aarch64": "aarch64"}
    return systems[platform.system()] + "-" + arches[platform.machine().lower()]


def fetch_url(url, limit):
    if not url.startswith((ORIGIN + "/releases/", "https://api.github.com/repos/" + REPOSITORY + "/releases/")):
        raise ValueError("Release downloads must come from the upstream GitHub repository")
    headers = {"User-Agent": "AlphaGSM-Desktop-Release/1"}
    if url.startswith("https://api.github.com/"):
        token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
        if token:
            headers["Authorization"] = "Bearer " + token
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=120) as response:
        data = response.read(limit + 1)
    if len(data) > limit:
        raise ValueError("Release download exceeds its size limit")
    return data


def identity(version, revision):
    if not re.fullmatch(r"\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?", version or ""):
        raise ValueError("Expected the core release version, independent of the Desktop version")
    if not re.fullmatch("[0-9a-f]{40}", revision or ""):
        raise ValueError("Expected the full core source revision")


def release_version_key(version):
    identity(version, "0" * 40)
    base, separator, pre = version.partition("-")
    fields = tuple((0, int(item)) if item.isdigit() else (1, item) for item in pre.split(".")) if separator else ()
    return (*map(int, base.split(".")), 0 if separator else 1, fields)


def archive_name(version, target):
    if target not in TARGETS:
        raise ValueError("Unsupported core target")
    return f"alphagsm-{version}-{target}.zip"


def validate_release_manifest(document, version, revision):
    """Accept only the upstream complete six-target final-byte inventory."""
    expected = set()
    for target in TARGETS:
        system, arch = target.split("-")
        stem = f"alphagsm-{version}-{system}-{'X64' if arch == 'x86_64' else 'ARM64'}"
        raw = stem + (".exe" if system == "windows" else "")
        archive = archive_name(version, target)
        expected.update((raw, raw + ".sha256", stem + ".dependencies.txt", archive, archive + ".sha256"))
    if (not isinstance(document, dict) or document.get("schemaVersion") != 1
            or document.get("version") != version or document.get("revision") != revision
            or document.get("targets") != sorted(TARGETS)
            or not isinstance(document.get("files"), list) or len(document["files"]) != 30):
        raise ValueError("Release manifest identity or complete inventory is invalid")
    names = set()
    for record in document["files"]:
        if (not isinstance(record, dict) or record.get("name") not in expected
                or record["name"] in names or not re.fullmatch("[0-9a-f]{64}", record.get("sha256", ""))
                or type(record.get("size")) is not int or not 0 < record["size"] <= MAX_BYTES):
            raise ValueError("Release manifest file inventory is invalid")
        names.add(record["name"])
    signing = document.get("nativeSigning", {})
    if not isinstance(signing, dict) or set(signing) != TARGETS:
        raise ValueError("Release manifest native signing inventory is invalid")
    for target, receipt in signing.items():
        allowed = ({("not-applicable", None)} if target.startswith("linux-") else
                   {("unsigned-disclosed", None)} if target.startswith("macos-") else
                   {("unsigned-bootstrap", None), ("authenticode", "signpath")})
        if not isinstance(receipt, dict) or (receipt.get("status"), receipt.get("provider")) not in allowed:
            raise ValueError("Release manifest native signing policy is invalid")
    return document


def validate_lock(lock):
    if not isinstance(lock, dict) or lock.get("schemaVersion") != 1 or lock.get("repository") != REPOSITORY:
        raise ValueError("Unsupported published-release lock")
    identity(lock.get("version"), lock.get("revision"))
    version = lock["version"]
    if lock.get("tag") != "v" + version or lock.get("protocolVersion") != 1:
        raise ValueError("Invalid release tag or desktop protocol")
    if lock.get("releaseUrl") != ORIGIN + "/releases/tag/" + lock["tag"]:
        raise ValueError("Expected the published upstream release URL")
    if not isinstance(lock.get("assets"), dict) or set(lock["assets"]) != TARGETS:
        raise ValueError("A release lock must contain exactly six native targets")
    for target, asset in lock["assets"].items():
        name = archive_name(version, target)
        if (not isinstance(asset, dict) or asset.get("name") != name
                or asset.get("url") != ORIGIN + "/releases/download/" + lock["tag"] + "/" + name
                or not re.fullmatch("[0-9a-f]{64}", asset.get("sha256", ""))
                or type(asset.get("size")) is not int or not 0 < asset["size"] <= MAX_BYTES):
            raise ValueError("Invalid pinned release asset: " + target)
    provenance = lock.get("provenance", {})
    if (not isinstance(provenance, dict)
            or provenance.get("workflow") != REPOSITORY + "/.github/workflows/release.yml"
            or provenance.get("sourceRef") not in ("refs/heads/master", "refs/tags/" + lock["tag"])
            or any(not re.fullmatch("[0-9a-f]{64}", provenance.get(key, ""))
                   for key in ("manifestSha256", "bundleSha256"))):
        raise ValueError("A verified release manifest and provenance proof are required in the release lock")
    return lock


def read_lock(path):
    return validate_lock(json.loads(Path(path).read_text(encoding="utf-8")))


def ci_readiness(path, event, ref, publish_draft):
    """Review checks can run before publication; installers still require a real pin."""
    if publish_draft not in ("", "false", "true"):
        raise ValueError("Publication input must be true or false")
    if event not in ("push", "pull_request", "workflow_dispatch"):
        raise ValueError("Unsupported release readiness event")
    path = Path(path)
    if path.exists() or path.is_symlink():
        pinned = read_lock(path)
        return {"core_available": "true", "core_revision": pinned["revision"], "core_version": pinned["version"]}
    if ref.startswith("refs/tags/") or publish_draft == "true":
        raise ValueError("Publication requires a genuine published six-target core release pin; run pin-alphagsm-release.py after the core release is published")
    return {"core_available": "false", "core_revision": "", "core_version": ""}


def validate_machine(binary, target):
    system, arch = target.split("-")
    expected = {"x86_64": 62, "aarch64": 183}[arch]
    try:
        if system == "linux":
            valid = (binary[:6] == b"\x7fELF\x02\x01" and struct.unpack_from("<H", binary, 18)[0] == expected)
        elif system == "windows":
            offset = struct.unpack_from("<I", binary, 60)[0]
            valid = (binary[:2] == b"MZ" and binary[offset:offset + 4] == b"PE\x00\x00"
                     and struct.unpack_from("<H", binary, offset + 4)[0] == (0x8664 if arch == "x86_64" else 0xaa64))
        else:
            valid = (binary[:4] == b"\xcf\xfa\xed\xfe"
                     and struct.unpack_from("<I", binary, 4)[0] == (0x01000007 if arch == "x86_64" else 0x0100000c))
    except (struct.error, OverflowError):
        valid = False
    if not valid:
        raise ValueError("Executable format or architecture does not match " + target)


def validate_archive(path, version, revision, target):
    identity(version, revision)
    executable = "bin/alphagsm" + (".exe" if target.startswith("windows-") else "")
    required = {executable, "release.json", "alphagsm.conf-template", "LICENSE", "CREDITS",
                "notices/native-libraries.txt", "notices/native-sources.txt"}
    with zipfile.ZipFile(path) as archive:
        entries = archive.infolist()
        if len(entries) > 100_000 or sum(entry.file_size for entry in entries) > MAX_BYTES:
            raise ValueError("Release archive exceeds extraction limits")
        names = {}
        keys = set()
        for entry in entries:
            name = entry.orig_filename.rstrip("/")
            parts = name.split("/")
            key = unicodedata.normalize("NFC", name).casefold()
            if (entry.filename.rstrip("/") != name or "\\" in name or ":" in name
                    or any(not part or part in (".", "..") or part.rstrip(" .") != part for part in parts)
                    or any(ord(char) < 32 for char in name) or PurePosixPath(name).is_absolute()
                    or key in keys or entry.flag_bits & 1
                    or stat.S_IFMT(entry.external_attr >> 16) not in (0, stat.S_IFREG, stat.S_IFDIR)):
                raise ValueError("Unsafe or duplicate release archive path: " + name)
            keys.add(key)
            if not entry.is_dir():
                names[name] = entry
        if not required.issubset(names) or any(names[name].file_size == 0 for name in required):
            raise ValueError("Release archive is missing executable, source identity or redistribution notices")
        record = json.loads(archive.read("release.json"))
        if (record.get("schemaVersion") != 1 or record.get("version") != version
                or record.get("revision") != revision or record.get("target") != target
                or record.get("repository") != REPOSITORY or record.get("protocolVersion") != 1
                or record.get("sourceUrl") != ORIGIN + "/tree/" + revision
                or record.get("binary", {}).get("path") != executable):
            raise ValueError("Release archive identity differs from its pin")
        binary = archive.read(executable)
        if hashlib.sha256(binary).hexdigest() != record["binary"].get("sha256"):
            raise ValueError("Executable checksum differs from the release record")
        validate_machine(binary, target)
        return {"entryPoints": {"cli": executable}, "unpackedBytes": sum(entry.file_size for entry in entries)}


@contextmanager
def output_lock(destination):
    """Serialize publication on a persistent inode across threads/processes."""
    path = Path(destination)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.with_name("." + path.name + ".lock").open("a+b") as handle:
        if os.name == "nt":
            import msvcrt
            handle.seek(0)
            handle.write(b"0")
            handle.flush()
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(handle, fcntl.LOCK_EX)
        try:
            yield
        finally:
            if os.name == "nt":
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(handle, fcntl.LOCK_UN)


def write_json(destination, payload, *, reject_older=False):
    destination = Path(destination)
    with output_lock(destination):
        if reject_older and destination.exists():
            previous = read_lock(destination)
            if release_version_key(payload["version"]) < release_version_key(previous["version"]):
                raise ValueError("Refusing an older authenticated core release (rollback)")
        fd, name = tempfile.mkstemp(prefix="." + destination.name, dir=destination.parent)
        temporary = Path(name)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as output:
                json.dump(payload, output, indent=2)
                output.write("\n")
                output.flush()
                os.fsync(output.fileno())
            os.replace(temporary, destination)
        finally:
            temporary.unlink(missing_ok=True)


def replace_directory(prepared, destination):
    destination = Path(destination)
    with output_lock(destination):
        if destination.is_symlink():
            raise ValueError("Refusing to replace linked output directory")
        backup = None
        if destination.exists():
            backup = Path(tempfile.mkdtemp(prefix="." + destination.name + "-previous-", dir=destination.parent))
            backup.rmdir()
            os.replace(destination, backup)
        try:
            os.replace(prepared, destination)
        except BaseException:
            if backup:
                os.replace(backup, destination)
            raise
        if backup:
            shutil.rmtree(backup)


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="Validate the published core lock before dispatching installer builds")
    parser.add_argument("--release-lock", required=True, type=Path)
    parser.add_argument("--github-output", type=Path)
    parser.add_argument("--ci-readiness", action="store_true",
                        help="Report missing publication for review builds; still reject release requests")
    args = parser.parse_args()
    try:
        if args.ci_readiness:
            values = ci_readiness(args.release_lock, os.environ.get("GITHUB_EVENT_NAME", ""),
                                  os.environ.get("GITHUB_REF", ""), os.environ.get("PUBLISH_DRAFT", "false"))
        else:
            pinned = read_lock(args.release_lock)
            values = {"core_revision": pinned["revision"], "core_version": pinned["version"]}
    except (ValueError, OSError) as error:
        parser.error(str(error))
    if values.get("core_available") == "false":
        print("::notice title=Published core release pending::Installer packaging is blocked until a genuine published six-target core release is pinned. Consumer tests still run; no installer or release will be produced.")
    if args.github_output:
        with args.github_output.open("a", encoding="utf-8") as output:
            for key, value in values.items():
                output.write(key + "=" + value + "\n")
    print(json.dumps(values))
