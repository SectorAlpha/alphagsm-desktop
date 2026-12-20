import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "src/alphagsm/ssh_inventory_helper.py"
spec = importlib.util.spec_from_file_location("inventory_helper", SCRIPT)
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)

class InventoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)

    def test_only_valid_module_fields_are_returned_without_secrets_or_raw_config(self):
        (self.directory / "l4d2.json").write_text(json.dumps({"module":"l4d2server", "password":"private", "rcon_password":"secret", "dir":"/private/config"}))
        (self.directory / "minecraft.json").write_text(json.dumps({"module":"minecraft.paper"}))
        (self.directory / "l4d2.secrets.json").write_text(json.dumps({"module":"never_read"}))
        (self.directory / "bad.json").write_text("malformed password=private")
        (self.directory / "invalid.json").write_text(json.dumps({"module":"../../private"}))
        result = helper.inventory(self.directory)
        self.assertEqual(result, [{"serverId":"l4d2", "moduleId":"l4d2server"}, {"serverId":"minecraft", "moduleId":"minecraft.paper"}])
        self.assertNotIn("private", json.dumps(result))
        self.assertNotIn("secret", json.dumps(result))

    def test_symlinks_directories_and_oversized_files_are_skipped(self):
        outside = self.directory / "secret-data"
        outside.write_text(json.dumps({"module":"private"}))
        (self.directory / "link.json").symlink_to(outside)
        (self.directory / "directory.json").mkdir()
        (self.directory / "large.json").write_text(json.dumps({"module":"private", "data":"x"*65536}))
        self.assertEqual(helper.inventory(self.directory), [])

if __name__ == "__main__": unittest.main()
