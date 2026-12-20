import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

HELPER = Path(__file__).resolve().parents[1] / "scripts/installation_folder_helper.py"


class FolderHelperTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.src = self.root / "src"
        self.data = self.root / "data"
        self.data.mkdir()
        for name in ["server", "utils", "core"]:
            (self.src / name).mkdir(parents=True)
            (self.src / name / "__init__.py").write_text("")
        (self.src / "server/runtime.py").write_text("def validate_mount_path_identity(mounts): pass\n")
        (self.src / "utils/state_io.py").write_text("from contextlib import contextmanager\n@contextmanager\ndef state_lock(path): yield\n")
        (self.src / "server/server.py").write_text('''import json, os
from pathlib import Path
from types import SimpleNamespace
DATAPATH = os.environ['FIXTURE_DATA']
class ServerError(RuntimeError): pass
class Data(dict):
 def save(self): Path(DATAPATH, 'Friday.json').write_text(json.dumps(self))
def configure(server, *args, **kwargs):
 if os.environ.get('CHANGE_DIR'):
  server.data['dir'] = os.environ['CHANGE_DIR']
  server.data['keep'] = 'configured'
  server.data.save()
 if os.environ.get('CHANGE_RAISE'): raise RuntimeError('private-configure-failure')
 return (), {}
def install(server): Path(os.environ['INSTALLED']).write_text(server.data['dir'])
module = SimpleNamespace(configure=configure, install=install)
class Server:
 def __init__(self, name):
  self.name=name
  self.data=Data(json.loads(Path(DATAPATH, name+'.json').read_text()))
  self.module=module
 def setup(self, *args, **kwargs):
  self.module.configure(self,*args,**kwargs)
  self.module.install(self)
''')
        (self.src / "core/__init__.py").write_text('''from server.server import Server, ServerError
from sys import stdout
def main(binary,args):
 assert args[1]=='setup'
 print('guarded setup log', file=stdout)
 try: Server(args[0]).setup()
 except ServerError as error:
  print(str(error))
  return 1
 return 0
''')
        self.cli = self.root / "alphagsm"
        self.cli.write_text('''#!/usr/bin/env python3
import json,os,sys
from pathlib import Path
with open(os.environ['CALLS'],'a') as f: f.write(json.dumps(sys.argv[1:])+'\\n')
if os.environ.get('FAIL_CREATE'): sys.exit(3)
assert sys.argv[2]=='create'
Path(os.environ['FIXTURE_DATA'],sys.argv[1]+'.json').write_text(json.dumps({'module':sys.argv[3],'keep':'value'}))
''')
        self.cli.chmod(0o700)
        self.folder = self.root / "Games with spaces" / "Friday"
        self.calls = self.root / "calls"
        self.installed = self.root / "installed"
        self.env = {**os.environ, "FIXTURE_DATA": str(self.data), "CALLS": str(self.calls), "INSTALLED": str(self.installed), "PYTHONDONTWRITEBYTECODE": "1"}

    def run_helper(self, setup=True, folder=None):
        return subprocess.run([sys.executable, "-I", "-B", str(HELPER), "create", str(self.cli), str(self.root), "Friday", "fixture", str(folder or self.folder), json.dumps(["--noask"] if setup else None)], env=self.env, text=True, capture_output=True, timeout=5)

    def test_create_persists_exact_directory_and_guarded_setup_installs_there(self):
        result = self.run_helper()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(self.calls.read_text()), ["Friday", "create", "fixture"])
        definition = json.loads((self.data / "Friday.json").read_text())
        self.assertEqual(definition['dir'], str(self.folder))
        self.assertEqual(definition['keep'], 'value')
        self.assertEqual(self.installed.read_text(), str(self.folder))
        self.assertIn('guarded setup log', result.stdout)

    def test_register_only_still_persists_directory_without_setup(self):
        result = self.run_helper(setup=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads((self.data / "Friday.json").read_text())['dir'], str(self.folder))
        self.assertFalse(self.installed.exists())

    def test_invalid_target_fails_before_create(self):
        result = self.run_helper(folder="relative")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.calls.exists())

    def test_create_failure_never_runs_setup(self):
        self.env['FAIL_CREATE']='1'
        result = self.run_helper()
        self.assertEqual(result.returncode, 3)
        self.assertFalse(self.installed.exists())

    def test_module_cannot_silently_replace_the_selected_directory(self):
        self.env['CHANGE_DIR']=str(self.root / 'wrong')
        result = self.run_helper()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.installed.exists())
        definition = json.loads((self.data / 'Friday.json').read_text())
        self.assertEqual(definition['dir'], str(self.folder))
        self.assertEqual(definition['keep'], 'configured')

    def test_configure_exception_restores_the_selected_persisted_folder(self):
        self.env['CHANGE_DIR'] = str(self.root / 'wrong')
        self.env['CHANGE_RAISE'] = 'yes'
        result = self.run_helper()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.installed.exists())
        self.assertEqual(json.loads((self.data / 'Friday.json').read_text())['dir'], str(self.folder))
        self.assertNotIn('private-configure-failure', result.stdout + result.stderr)


if __name__ == '__main__': unittest.main()
