"""Check that TF2 acceptance queries the address declared by the core."""
import importlib.util
import ast
import errno
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("tf2_probe", Path(__file__).with_name("tf2-runtime-probe.py"))
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)
query_tree = ast.parse((Path(__file__).resolve().parents[2] / "AlphaGSM/src/utils/query.py").read_text())
query_tree.body = [node for node in query_tree.body if isinstance(node, ast.ClassDef) and node.name == "QueryError"]
query_scope = {}
exec(compile(query_tree, "pinned_query_error.py", "exec"), query_scope)
QueryError = query_scope["QueryError"]


class TF2QueryAddressTests(unittest.TestCase):
    def query(self, responder, parser=lambda raw: {"name": "Owned test", "appid": 440}):
        server = object()
        modules = {
            "server.server": SimpleNamespace(Server=lambda server_id: server),
            "utils.valve_server": SimpleNamespace(source_query_address=lambda actual: ("192.0.2.44", 39235, "a2s") if actual is server else None),
            "utils.query": SimpleNamespace(QueryError=QueryError, a2s_info=responder, parse_a2s_info=parser),
        }
        with patch.dict("sys.modules", modules):
            return probe.query_server("tf2-acceptance")

    def test_query_uses_authoritative_non_loopback_address(self):
        observed = []
        def responder(host, port, timeout):
            observed.append((host, port, timeout))
            return b"fixture reply"
        result = self.query(responder)
        self.assertEqual(observed, [("192.0.2.44", 39235, 2)])
        self.assertEqual(result["endpoint"], {"host": "192.0.2.44", "port": 39235, "protocol": "a2s"})
        self.assertEqual(result["info"]["appid"], 440)

    def test_stopped_server_retains_the_resolved_endpoint_without_a_response(self):
        def unavailable(*args, **kwargs):
            raise TimeoutError("No test server is listening")
        result = self.query(unavailable)
        self.assertIsNone(result["info"])
        self.assertEqual(result["endpoint"]["host"], "192.0.2.44")

    def test_core_query_error_caused_by_network_timeout_is_unavailable(self):
        def unavailable(*args, **kwargs):
            try:
                raise TimeoutError("No response from the owned server")
            except TimeoutError as error:
                raise QueryError("A2S query failed") from error
        self.assertIsNone(self.query(unavailable)["info"])

    def test_core_total_network_deadline_is_unavailable(self):
        def unavailable(*args, **kwargs):
            raise QueryError("Query total deadline exceeded")
        self.assertIsNone(self.query(unavailable)["info"])

    def test_malformed_query_errors_remain_fatal_even_when_core_wraps_them(self):
        for wrapped in (False, True):
            with self.subTest(wrapped=wrapped):
                def malformed(*args, **kwargs):
                    if not wrapped:
                        raise QueryError("Unexpected A2S response header")
                    try:
                        raise QueryError("Invalid A2S challenge")
                    except QueryError as error:
                        raise QueryError("A2S query failed") from error
                with self.assertRaises(QueryError):
                    self.query(malformed)

    def test_unexpected_os_errors_are_not_treated_as_a_stopped_server(self):
        def invalid(*args, **kwargs):
            raise OSError(errno.EINVAL, "Invalid query request")
        with self.assertRaises(OSError):
            self.query(invalid)

    def test_received_but_unparseable_reply_is_not_a_stopped_server(self):
        with self.assertRaises(ValueError):
            self.query(lambda *args, **kwargs: b"malformed reply", parser=lambda raw: None)

    def test_console_status_uses_core_and_exposes_only_safe_metadata(self):
        seen = []
        server = object()
        def status(actual, timeout):
            seen.append((actual, timeout))
            return {"name": "AlphaGSM TF2 acceptance", "map": "cp_dustbowl", "players": 0, "private": "never emit arbitrary fields"}
        with patch.dict("sys.modules", {
            "server.server": SimpleNamespace(Server=lambda server_id: server),
            "utils.valve_server": SimpleNamespace(source_console_status=status),
        }):
            result = probe.console_server("tf2-acceptance")
        self.assertEqual(seen, [(server, 5)])
        self.assertEqual(result, {"name": "AlphaGSM TF2 acceptance", "map": "cp_dustbowl", "players": 0})

    def test_missing_console_status_cannot_be_reported_as_success(self):
        with patch.dict("sys.modules", {
            "server.server": SimpleNamespace(Server=lambda server_id: object()),
            "utils.valve_server": SimpleNamespace(source_console_status=lambda *args, **kwargs: None),
        }):
            with self.assertRaises(ValueError):
                probe.console_server("tf2-acceptance")


if __name__ == "__main__":
    unittest.main()
