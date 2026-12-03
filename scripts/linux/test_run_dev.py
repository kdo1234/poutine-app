"""The Linux dev run starts the dev server and nothing Mac-only.

Run: python3 -m unittest discover -s scripts/linux -p test_run_dev.py
"""

import unittest
from pathlib import Path

import run_dev


class RunDevTest(unittest.TestCase):
    def test_command_is_the_dev_server_only(self):
        command = run_dev.dev_server_command('/node', Path('/repo'))
        self.assertEqual(command[0], '/node')
        self.assertTrue(command[1].endswith('scripts/dev-server-manager.mjs'))
        self.assertEqual(command[2], 'start')
        self.assertEqual(len(command), 3)
        joined = ' '.join(command)
        self.assertNotIn('mac-helper', joined)
        self.assertNotIn('learn', joined)
        self.assertNotIn('mac:helper', joined)

    def test_pinned_node_uses_the_version_file(self):
        node = run_dev.pinned_node({'POUTINE_NODE_HOME': '/opt/node', 'HOME': '/home/me'})
        version = (run_dev.ROOT / '.node-version').read_text(encoding='utf-8').strip()
        self.assertEqual(node, f'/opt/node/{version}/bin/node')
        default = run_dev.pinned_node({'HOME': '/home/me'})
        self.assertTrue(default.endswith(f'.local/share/poutine-node/{version}/bin/node'))


if __name__ == '__main__':
    unittest.main()
