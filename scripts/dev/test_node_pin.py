"""The Windows pinned-node zip install. Run: python -m unittest discover -s scripts/dev -p test_node_pin.py"""
import hashlib
import io
import os
import pathlib
import shutil
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import node_pin


def _zip_bytes(folder, payload):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w') as archive:
        archive.writestr(f'{folder}/node.exe', payload)
    return buffer.getvalue()


class NodePinTest(unittest.TestCase):
    def setUp(self):
        self._td = tempfile.TemporaryDirectory()
        self.home = os.path.join(self._td.name, 'home')
        self.dist = os.path.join(self._td.name, 'dist')
        os.makedirs(self.dist)

    def tearDown(self):
        self._td.cleanup()

    def _publish(self, version, payload, sha=None):
        folder = f'node-v{version}-win-x64'
        filename = folder + '.zip'
        body = _zip_bytes(folder, payload)
        version_dir = os.path.join(self.dist, f'v{version}')
        os.makedirs(version_dir, exist_ok=True)
        zip_path = os.path.join(version_dir, filename)
        with open(zip_path, 'wb') as handle:
            handle.write(body)
        digest = sha if sha is not None else hashlib.sha256(body).hexdigest()
        with open(os.path.join(version_dir, 'SHASUMS256.txt'), 'w', encoding='utf-8') as handle:
            handle.write(f'{digest}  {filename}\n')
        checkout = os.path.join(self._td.name, 'repo')
        os.makedirs(checkout, exist_ok=True)
        with open(os.path.join(checkout, '.node-version'), 'w', encoding='utf-8') as handle:
            handle.write(version + '\n')
        return checkout

    def _env(self):
        return {
            'POUTINE_NODE_HOME': self.home,
            'POUTINE_NODE_DIST': pathlib.Path(self.dist).as_uri(),
            'POUTINE_NODE_MACHINE': 'AMD64',
        }

    def test_refuses_a_zip_whose_sha256_is_not_listed_and_unpacks_nothing(self):
        checkout = self._publish('9.8.7', b'not-node', sha='f' * 64)
        with self.assertRaises(SystemExit) as raised:
            node_pin.install_windows(checkout, self._env())
        self.assertEqual(raised.exception.code, 69)
        self.assertFalse(os.path.exists(os.path.join(self.home, '9.8.7')))

    def test_unpacks_node_exe_after_the_checksum_matches(self):
        checkout = self._publish('9.8.7', b'not-a-real-node')
        real_version = node_pin.node_version
        node_pin.node_version = lambda path: 'v9.8.7' if os.path.isfile(path) else None
        try:
            node = node_pin.install_windows(checkout, self._env())
        finally:
            node_pin.node_version = real_version
        self.assertTrue(node.endswith('node.exe'))
        with open(node, 'rb') as handle:
            self.assertEqual(handle.read(), b'not-a-real-node')
        self.assertEqual(os.listdir(self.home), ['9.8.7'])


if __name__ == '__main__':
    unittest.main()
