"""Exercise the provenance-pinned Terraria handshake in copied runtime source."""

import ast
import hashlib
import importlib.util
import json
from pathlib import Path
import struct
import tempfile
from types import SimpleNamespace
import unittest


REPO = Path(__file__).resolve().parents[2]
SOURCES = json.loads((REPO / "scripts/runtime-pack-sources.v1.json").read_text(encoding="utf-8"))
PATCH_ID = "desktop-terraria-handshake-greeting-v1"
SPEC = importlib.util.spec_from_file_location("runtime_pack_builder", REPO / "scripts/build-runtime-pack.py")
BUILDER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(BUILDER)


def packet(kind, payload=b""):
    return struct.pack("<HB", len(payload) + 3, kind) + payload


class ControlledSocket:
    def __init__(self, data, fragment=1, read_seconds=0):
        self.data = data
        self.fragment = fragment
        self.read_seconds = read_seconds
        self.elapsed = 0
        self.timeout = 2
        self.timeouts = []
        self.closed = False
        self.sent = None

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        self.closed = True

    def settimeout(self, timeout):
        self.timeout = timeout
        self.timeouts.append(timeout)

    def sendall(self, data):
        self.sent = data

    def recv(self, length):
        if self.read_seconds > self.timeout:
            raise TimeoutError("controlled timeout")
        self.elapsed += self.read_seconds
        count = min(length, self.fragment)
        answer, self.data = self.data[:count], self.data[count:]
        return answer


class TerrariaQueryRuntimeTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="alphagsm-terraria-query-runtime-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        for entry in SOURCES["desktopPatches"]:
            patch = json.loads((REPO / entry["path"]).read_text(encoding="utf-8"))
            target = self.root / patch["path"]
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes((REPO / "AlphaGSM" / patch["path"]).read_bytes())
        self.target = self.root / "src/utils/query.py"
        self.target.parent.mkdir(parents=True, exist_ok=True)
        self.original = (REPO / "AlphaGSM/src/utils/query.py").read_bytes()
        self.target.write_bytes(self.original)
        self.applied = BUILDER.apply_desktop_patches(self.root, SOURCES)
        tree = ast.parse(self.target.read_text(encoding="utf-8"))
        tree.body = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == "terraria_info"]
        self.tree = tree

    def query(self, sock):
        scope = {"struct": struct, "QueryError": RuntimeError,
                 "time": SimpleNamespace(monotonic=lambda: sock.elapsed),
                 "socket": SimpleNamespace(create_connection=lambda *_args, **_kwargs: sock)}
        exec(compile(self.tree, "copied-runtime-query.py", "exec"), scope)
        return scope["terraria_info"]("127.0.0.1", 7777, timeout=2)

    def test_complete_fragmented_greeting_and_terminal_response_are_drained(self):
        sock = ControlledSocket(packet(163, b"greeting-body") + packet(2, b"unsupported version"))
        self.assertEqual(self.query(sock), {"response": "disconnect"})
        self.assertEqual(sock.data, b"")
        self.assertTrue(sock.closed)
        self.assertIn(b"Terraria0", sock.sent)

    def test_direct_legacy_terminal_packets_remain_supported(self):
        for kind, response in ((2, "disconnect"), (3, "continue"), (37, "password")):
            with self.subTest(kind=kind):
                sock = ControlledSocket(packet(kind, b"payload"))
                self.assertEqual(self.query(sock), {"response": response})
                self.assertEqual(sock.data, b"")
                self.assertTrue(sock.closed)

    def test_greeting_alone_repeated_greeting_and_unknown_terminal_are_rejected(self):
        for data in (packet(163), packet(163) + packet(163), packet(163) + packet(99)):
            with self.subTest(data=data):
                sock = ControlledSocket(data)
                with self.assertRaises(RuntimeError):
                    self.query(sock)
                self.assertTrue(sock.closed)

    def test_truncated_greeting_or_terminal_body_is_not_readiness(self):
        for data in (packet(163, b"greeting")[:-2], packet(163) + packet(2, b"reason")[:-2]):
            with self.subTest(data=data):
                sock = ControlledSocket(data)
                with self.assertRaises(RuntimeError):
                    self.query(sock)
                self.assertTrue(sock.closed)

    def test_fragmented_reads_share_one_deadline_instead_of_refreshing_timeout(self):
        for data in (packet(2, b"reason"), packet(163, b"hi") + packet(2)):
            with self.subTest(data=data):
                sock = ControlledSocket(data, read_seconds=0.4)
                with self.assertRaises(RuntimeError):
                    self.query(sock)
                self.assertLessEqual(sock.elapsed, 2)
                self.assertTrue(sock.closed)

    def test_pinned_manifest_and_applied_source_provenance_match(self):
        entry = next((item for item in SOURCES["desktopPatches"] if item["id"] == PATCH_ID), None)
        self.assertIsNotNone(entry, "The private runtime must carry the handshake correction")
        self.assertEqual(hashlib.sha256((REPO / entry["path"]).read_bytes()).hexdigest(), entry["sha256"])
        applied = next(item for item in self.applied if item["id"] == PATCH_ID)
        self.assertEqual(applied["sourceSha256"], hashlib.sha256(self.original).hexdigest())
        self.assertEqual(applied["patchedSha256"], hashlib.sha256(self.target.read_bytes()).hexdigest())
        self.assertEqual((REPO / "AlphaGSM/src/utils/query.py").read_bytes(), self.original)
        self.assertTrue((self.root / f"runtime-patches/{PATCH_ID}.json").is_file())


if __name__ == "__main__":
    unittest.main()
