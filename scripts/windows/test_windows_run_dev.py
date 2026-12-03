"""The Windows dev run starts the dev server and nothing Mac-only.

Run: python -m unittest discover -s scripts/windows -p test_windows_run_dev.py
"""

import importlib.util
import unittest
from pathlib import Path

# Loaded by path: scripts/linux has a module of the same name, and one pytest run reads both folders.
_spec = importlib.util.spec_from_file_location('windows_run_dev', Path(__file__).with_name('run_dev.py'))
run_dev = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(run_dev)


class RunDevTest(unittest.TestCase):
    def test_command_is_the_dev_server_only(self):
        root = Path('D:/repo')
        command = run_dev.dev_server_command('node', root)
        self.assertEqual(command[0], 'node')
        self.assertTrue(command[1].endswith('scripts\\dev-server-manager.mjs') or command[1].endswith('scripts/dev-server-manager.mjs'))
        self.assertEqual(command[2], 'start')
        self.assertEqual(len(command), 3)
        joined = ' '.join(command)
        self.assertNotIn('mac-helper', joined)
        self.assertNotIn('learn', joined)
        self.assertNotIn('mac:helper', joined)

    def test_outside_job_command_is_this_script_and_not_a_mac_helper(self):
        command = run_dev.outside_job_command('python', run_dev.__file__, 'env.json', 'status.txt')
        self.assertEqual(command[1], run_dev.__file__)
        self.assertEqual(command[2], '--outside-job')
        self.assertEqual(command[3], 'env.json')
        self.assertEqual(command[4], 'status.txt')
        joined = run_dev.wmi_command_line(command)
        self.assertNotIn('mac:helper', joined)
        self.assertNotIn('mac-helper', joined)
        self.assertIn('--outside-job', joined)

    def test_launch_env_keeps_the_vault_seam_and_drops_other_secrets(self):
        kept = run_dev.launch_env({
            'PATH': r'C:\git',
            'POUTINE_VAULT': r'C:\vault',
            'POUTINE_PROFILE_DIR': r'C:\profile',
            'EXAMPLE_TOKEN': 'secret',
        })
        self.assertEqual(kept['POUTINE_VAULT'], r'C:\vault')
        self.assertEqual(kept['POUTINE_PROFILE_DIR'], r'C:\profile')
        self.assertEqual(kept['PATH'], r'C:\git')
        self.assertNotIn('EXAMPLE_TOKEN', kept)

    def test_status_splits_the_manager_output_from_the_exit_code(self):
        body, code = run_dev.split_status('Started Poutine dev app at http://127.0.0.1:5173\nexit=0\n')
        self.assertIn('Started Poutine dev app', body)
        self.assertEqual(code, 0)


if __name__ == '__main__':
    unittest.main()
