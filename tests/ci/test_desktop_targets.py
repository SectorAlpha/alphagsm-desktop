import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[2] / 'scripts/ci-desktop-targets.py'
EXPECTED = {
    'linux-x86_64': 'ubuntu-24.04',
    'linux-aarch64': 'ubuntu-24.04-arm',
    'windows-x86_64': 'windows-2025',
    'windows-aarch64': 'windows-11-arm',
    'macos-x86_64': 'macos-15-intel',
    'macos-aarch64': 'macos-15',
}


class DesktopTargetsTests(unittest.TestCase):
    def resolver(self):
        self.assertTrue(SCRIPT.is_file(), 'The shared desktop CI target resolver is missing')
        spec = importlib.util.spec_from_file_location('desktop_ci_targets', SCRIPT)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module.make_matrix

    def test_all_includes_each_native_runner_once(self):
        rows = self.resolver()('workflow_dispatch', 'all')['include']
        self.assertEqual(len(rows), 6)
        self.assertEqual({row['target']: row['os'] for row in rows}, EXPECTED)

    def test_each_manual_target_selects_only_its_native_runner(self):
        resolve = self.resolver()
        for target, runner in EXPECTED.items():
            with self.subTest(target=target):
                self.assertEqual(resolve('workflow_dispatch', target), {'include': [{'target': target, 'os': runner}]})

    def test_push_and_pr_always_cover_all_targets(self):
        resolve = self.resolver()
        for event in ('push', 'pull_request'):
            self.assertEqual(len(resolve(event, 'windows-x86_64')['include']), 6)

    def test_unknown_manual_target_is_rejected(self):
        with self.assertRaises(ValueError):
            self.resolver()('workflow_dispatch', 'unknown; echo untrusted')

    def test_focused_build_cannot_publish_an_incomplete_release(self):
        with self.assertRaises(ValueError):
            self.resolver()('workflow_dispatch', 'macos-aarch64', publish_draft=True)

    def test_all_targets_can_publish(self):
        self.assertEqual(len(self.resolver()('workflow_dispatch', 'all', publish_draft=True)['include']), 6)

    def test_real_tf2_is_available_only_when_linux_x64_is_selected(self):
        resolve = self.resolver()
        for target in ('all', 'linux-x86_64'):
            self.assertTrue(resolve('workflow_dispatch', target, real_tf2=True)['include'])
        for target in EXPECTED.keys() - {'linux-x86_64'}:
            with self.subTest(target=target), self.assertRaises(ValueError):
                resolve('workflow_dispatch', target, real_tf2=True)

    def test_callers_cannot_mutate_later_results(self):
        resolve = self.resolver()
        resolve('workflow_dispatch', 'all')['include'][0]['os'] = 'changed'
        self.assertEqual({r['target']: r['os'] for r in resolve('push')['include']}, EXPECTED)


class DesktopTargetsCliTests(unittest.TestCase):
    def invoke(self, directory, **options):
        self.assertTrue(SCRIPT.is_file(), 'The shared desktop CI target resolver is missing')
        env = {**os.environ, 'GITHUB_EVENT_NAME': 'workflow_dispatch',
               'INPUT_VALIDATION_TARGET': 'all', 'INPUT_REAL_TF2': 'false',
               'INPUT_PUBLISH_DRAFT': 'false', 'GITHUB_OUTPUT': str(Path(directory) / 'output')}
        env.update(options)
        return subprocess.run([sys.executable, '-B', str(SCRIPT)], env=env, capture_output=True, text=True, timeout=5)

    def test_real_cli_writes_a_single_valid_github_matrix_output(self):
        with tempfile.TemporaryDirectory() as directory:
            result = self.invoke(directory, INPUT_VALIDATION_TARGET='macos-aarch64')
            self.assertEqual(result.returncode, 0, result.stderr)
            output = (Path(directory) / 'output').read_text()
            self.assertEqual(output.count('\n'), 1)
            self.assertEqual(json.loads(output.removeprefix('matrix=')), {'include': [{'os': 'macos-15', 'target': 'macos-aarch64'}]})

    def test_invalid_selection_never_writes_job_outputs(self):
        with tempfile.TemporaryDirectory() as directory:
            result = self.invoke(directory, INPUT_VALIDATION_TARGET='not-a-runner')
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse((Path(directory) / 'output').exists())

    def test_invalid_boolean_is_rejected_before_writing_outputs(self):
        with tempfile.TemporaryDirectory() as directory:
            result = self.invoke(directory, INPUT_REAL_TF2='yes')
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse((Path(directory) / 'output').exists())


if __name__ == '__main__':
    unittest.main()
