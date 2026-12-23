"""Published core fixtures prove pins, archive validation and transactional staging."""
import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))


def load(name):
    path = REPO / "scripts" / (name + ".py")
    if not path.is_file():
        raise AssertionError("Missing published-binary integration: " + path.name)
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class PublishedBinaryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.version = "1.2.3-fixture"
        self.revision = "1" * 40
        self.targets = [f"{system}-{arch}" for system in ("linux", "macos", "windows")
                        for arch in ("x86_64", "aarch64")]
        self.payloads = {}
        self.release = {"tag_name": "v" + self.version, "draft": False,
                        "html_url": "https://github.com/SectorAlpha/AlphaGSM/releases/tag/v" + self.version,
                        "assets": []}
        self.archives = {}
        for target in self.targets:
            self.make_archive(target)
        self.api = "https://api.github.com/repos/SectorAlpha/AlphaGSM/releases/tags/v" + self.version

    def make_archive(self, target, *, damage=None):
        system, arch = target.split("-")
        binary = bytearray(256)
        if system == "linux":
            binary[:6] = b"\x7fELF\x02\x01"
            struct.pack_into("<H", binary, 18, 62 if arch == "x86_64" else 183)
        elif system == "windows":
            binary[:2] = b"MZ"
            struct.pack_into("<I", binary, 60, 128)
            binary[128:132] = b"PE\x00\x00"
            struct.pack_into("<H", binary, 132, 0x8664 if arch == "x86_64" else 0xaa64)
        else:
            binary[:4] = b"\xcf\xfa\xed\xfe"
            struct.pack_into("<I", binary, 4, 0x01000007 if arch == "x86_64" else 0x0100000c)
        executable = "bin/alphagsm" + (".exe" if system == "windows" else "")
        record = {"schemaVersion": 1, "version": self.version, "revision": self.revision,
                  "target": target, "repository": "SectorAlpha/AlphaGSM", "protocolVersion": 1,
                  "sourceUrl": "https://github.com/SectorAlpha/AlphaGSM/tree/" + self.revision,
                  "binary": {"path": executable, "sha256": hashlib.sha256(binary).hexdigest()}}
        if damage in ("version", "revision", "target", "protocolVersion"):
            record[damage] = {"version": "9.9.9", "revision": "2" * 40,
                              "target": "windows-x86_64", "protocolVersion": 2}[damage]
        members = {executable: bytes(binary), "release.json": json.dumps(record).encode(),
                   "LICENSE": b"fixture GPL notice", "CREDITS": b"fixture credits",
                   "alphagsm.conf-template": b"[core]\n", "notices/native-libraries.txt": b"fixture.so\n",
                   "notices/native-sources.txt": b"fixture upstream attribution\n"}
        if damage == "notices":
            del members["notices/native-sources.txt"]
        if damage == "traversal":
            members["../outside"] = b"untrusted"
        if damage == "binary":
            members[executable] = b"wrong binary"
        name = f"alphagsm-{self.version}-{target}.zip"
        path = self.root / name
        with zipfile.ZipFile(path, "w") as archive:
            for member, contents in members.items():
                archive.writestr(member, contents)
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        url = "https://github.com/SectorAlpha/AlphaGSM/releases/download/v" + self.version + "/" + name
        self.payloads[url] = path.read_bytes()
        self.payloads[url + ".sha256"] = (digest + "  " + name + "\n").encode()
        self.release["assets"] = [entry for entry in self.release["assets"] if not entry["name"].startswith(name)]
        self.release["assets"].extend({"name": filename, "size": len(self.payloads[address]),
                                       "browser_download_url": address}
                                      for filename, address in ((name, url), (name + ".sha256", url + ".sha256")))
        self.archives[target] = path

    def fetch(self, url, limit):
        data = json.dumps(self.release).encode() if url == self.api else self.payloads[url]
        assert len(data) <= limit
        return data

    def add_provenance(self):
        names = []
        for target in self.targets:
            system, arch = target.split("-")
            stem = f"alphagsm-{self.version}-{system}-{'X64' if arch == 'x86_64' else 'ARM64'}"
            raw = stem + (".exe" if system == "windows" else "")
            archive = f"alphagsm-{self.version}-{target}.zip"
            names.extend([raw, raw + ".sha256", stem + ".dependencies.txt", archive, archive + ".sha256"])
        base = "https://github.com/SectorAlpha/AlphaGSM/releases/download/v" + self.version + "/"
        files = [{"name": name, "size": len(self.payloads.get(base + name, b"fixture")),
                  "sha256": hashlib.sha256(self.payloads.get(base + name, b"fixture")).hexdigest()} for name in names]
        manifest = {"schemaVersion": 1, "version": self.version, "revision": self.revision,
                    "targets": sorted(self.targets), "files": files,
                    "nativeSigning": {target: {"status": "not-applicable" if target.startswith("linux-") else "unsigned-disclosed" if target.startswith("macos-") else "unsigned-bootstrap", "provider": None} for target in self.targets}}
        for name, data in (("release-manifest.json", json.dumps(manifest).encode()), ("release-manifest.sigstore.json", b"fixture external verifier proof")):
            self.payloads[base + name] = data
            self.release["assets"] = [asset for asset in self.release["assets"] if asset["name"] != name]
            self.release["assets"].append({"name": name, "size": len(data), "browser_download_url": base + name})

    def pin(self):
        pin = load("pin-alphagsm-release")
        output = self.root / "release-lock.json"
        self.add_provenance()
        with patch.object(pin, "verify_subject") as verify:
            pin.pin_release("v" + self.version, self.revision, output, fetch=self.fetch)
        self.assertEqual(verify.call_count, 7)
        return output

    def test_pin_verifies_all_six_published_archives_and_uses_core_version(self):
        lock = json.loads(self.pin().read_text())
        self.assertEqual(set(lock["assets"]), set(self.targets))
        self.assertEqual(lock["version"], self.version)
        for target, asset in lock["assets"].items():
            self.assertEqual(asset["sha256"], hashlib.sha256(self.archives[target].read_bytes()).hexdigest())

    def test_pin_failure_preserves_previous_pin(self):
        output = self.root / "release-lock.json"
        output.write_bytes(b"previous pin")
        self.release["draft"] = True
        with self.assertRaises(ValueError):
            load("pin-alphagsm-release").pin_release("v" + self.version, self.revision, output, fetch=self.fetch)
        self.assertEqual(output.read_bytes(), b"previous pin")

    def test_missing_asset_or_changed_sidecar_is_rejected(self):
        for damage in ("missing", "sidecar"):
            with self.subTest(damage=damage):
                self.setUp()
                if damage == "missing":
                    self.release["assets"].pop()
                else:
                    url = next(key for key in self.payloads if key.endswith(".sha256"))
                    self.payloads[url] = self.payloads[url].replace(self.payloads[url][:64], b"0" * 64)
                with self.assertRaises(ValueError):
                    self.pin()

    def test_release_identity_notices_binary_and_paths_are_checked(self):
        for damage in ("version", "revision", "target", "protocolVersion", "notices", "traversal", "binary"):
            with self.subTest(damage=damage):
                self.make_archive("linux-x86_64", damage=damage)
                with self.assertRaises(ValueError):
                    self.pin()

    def test_collector_publishes_exact_original_zip_in_schema_two_manifest(self):
        lock_path = self.pin()
        output = self.root / "runtime-pack"
        load("build-binary-runtime-pack").collect(lock_path, "linux-x86_64", output, fetch=self.fetch)
        manifest = json.loads((output / "manifest.json").read_text())
        self.assertEqual(manifest["schemaVersion"], 2)
        pack = manifest["packs"][0]
        self.assertEqual(pack["alphaGsm"]["revision"], self.revision)
        self.assertEqual(pack["entryPoints"], {"cli": "bin/alphagsm"})
        self.assertEqual((output / pack["archive"]).read_bytes(), self.archives["linux-x86_64"].read_bytes())

    def test_collector_rejects_tampering_before_replacing_existing_output(self):
        lock_path = self.pin()
        output = self.root / "runtime-pack"
        output.mkdir()
        (output / "keep").write_bytes(b"previous pack")
        url = next(key for key in self.payloads if key.endswith("linux-x86_64.zip"))
        self.payloads[url] += b"corrupt"
        with self.assertRaises(ValueError):
            load("build-binary-runtime-pack").collect(lock_path, "linux-x86_64", output, fetch=self.fetch)
        self.assertEqual((output / "keep").read_bytes(), b"previous pack")

    def stage_resources(self, pack, resources, lock=None):
        options = {"packInput": str(pack), "resourcesRoot": str(resources)}
        if lock:
            options["releaseLock"] = str(lock)
        code = "import {stageDesktopResources} from " + json.dumps((REPO / "scripts/stage-desktop-resources.mjs").as_uri()) + ";stageDesktopResources(" + json.dumps(options) + ")"
        env = {key: value for key, value in os.environ.items() if key not in ("ALPHAGSM_RELEASE_LOCK", "ALPHAGSM_SOURCE_ONLY_TEST_BUILD")}
        env["ALPHAGSM_BUILD_PYTHON"] = sys.executable
        return subprocess.run([shutil.which("node"), "--input-type=module", "-e", code], env=env, capture_output=True, text=True, timeout=30)

    def test_stager_requires_release_pin_and_preserves_existing_resources_on_failure(self):
        lock = self.pin()
        pack = self.root / "runtime-pack"
        target = load("binary_release").native_target()
        load("build-binary-runtime-pack").collect(lock, target, pack, fetch=self.fetch)
        resources = self.root / "resources"
        resources.mkdir()
        (resources / "keep").write_bytes(b"previous runtime")
        result = self.stage_resources(pack, resources)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("release lock", result.stderr.lower())
        manifest = json.loads((pack / "manifest.json").read_text())
        manifest["packs"][0]["alphaGsm"]["revision"] = "2" * 40
        (pack / "manifest.json").write_text(json.dumps(manifest))
        result = self.stage_resources(pack, resources, lock)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((resources / "keep").read_bytes(), b"previous runtime")

    def test_stager_replaces_all_generated_resources_without_a_private_interpreter(self):
        lock = self.pin()
        pack = self.root / "runtime-pack"
        target = load("binary_release").native_target()
        load("build-binary-runtime-pack").collect(lock, target, pack, fetch=self.fetch)
        resources = self.root / "resources"
        resources.mkdir()
        (resources / "stale-archive.zip").write_bytes(b"stale")
        result = self.stage_resources(pack, resources, lock)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((resources / "stale-archive.zip").exists())
        self.assertFalse((resources / "runtime/AlphaGSM/python").exists())
        self.assertFalse((resources / "runtime/AlphaGSM/src").exists())
        for name in ("server_settings_helper.py", "installation_folder_guard.py", "installation_folder_helper.py"):
            self.assertEqual((resources / "scripts" / name).read_bytes(),
                             (REPO / "src-tauri/scripts" / name).read_bytes())
        self.assertEqual(json.loads((resources / "runtime-packs/manifest.json").read_text())["schemaVersion"], 2)

    def test_lock_gate_rejects_incomplete_pin_before_writing_ci_outputs(self):
        lock = self.pin()
        payload = json.loads(lock.read_text())
        del payload["assets"]["macos-aarch64"]
        lock.write_text(json.dumps(payload))
        outputs = self.root / "job-outputs"
        result = subprocess.run([sys.executable, str(REPO / "scripts/binary_release.py"),
                                 "--release-lock", str(lock), "--github-output", str(outputs)],
                                capture_output=True, text=True, timeout=20)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(outputs.exists())

    def test_lock_gate_reports_the_core_identity_independently_of_desktop_version(self):
        lock = self.pin()
        outputs = self.root / "job-outputs"
        result = subprocess.run([sys.executable, str(REPO / "scripts/binary_release.py"),
                                 "--release-lock", str(lock), "--github-output", str(outputs)],
                                capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(outputs.read_text(), "core_revision=" + self.revision + "\ncore_version=" + self.version + "\n")

    def test_archive_machine_header_must_match_native_target(self):
        common = load("binary_release")
        wrong = self.archives["linux-aarch64"]
        with self.assertRaises(ValueError):
            common.validate_archive(wrong, self.version, self.revision, "linux-x86_64")


if __name__ == "__main__":
    unittest.main()
