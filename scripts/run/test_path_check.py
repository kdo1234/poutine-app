"""Tests for the run's path check and the old-path map (checks.py, pathmap.py), on a fixture shaped like the old run folder (testfixture.py)."""
import os
import tempfile
import unittest

import checks
import pathmap
import testfixture
from testlib import write


class CheckTest(unittest.TestCase):
    def test_path_check_finds_an_old_path_in_a_run_file(self):
        with tempfile.TemporaryDirectory() as td:
            write(os.path.join(td, 'tasks/S5/item.md'), f'see {testfixture.H}/followups.md\n')
            write(os.path.join(td, 'tasks/S6/item.md'), 'see rules/task-rules.md\n')
            self.assertEqual(checks.path_check(run=td), [f'tasks/S5/item.md:1: see {testfixture.H}/followups.md'])

    def test_path_map_round_trips(self):
        pm = pathmap.PathMap('grok-x', lambda n: n in {'19', 'S7'})
        for old, new in (('briefs/units.tsv', 'plan/units.tsv'), ('handoff-19.md', 'tasks/19/handoff.md'),
                         ('briefs/item-13-parts.md', 'tasks/13/item-parts.md'), ('briefs/brief-<item>.md', 'tasks/<item>/brief.md'),
                         ('tmp/19/a/b.txt', 'tasks/19/tmp/a/b.txt'), ('tmp/merge/x.log', 'logs/merge/x.log'),
                         ('followups.md', 'ledger.md'), ('bin/plan-status.py', 'tools/scripts/run/plan-status.py'),
                         ('gate-wt/poutine-a', 'gate-wt/poutine-a'), ('sessions/s1', 'archive/grok-x/sessions/s1'),
                         ('briefs/preflight-9.05.md', 'tasks/9.05/preflight.md')):
            self.assertEqual(pm.forward(old), new, old); self.assertEqual(pm.reverse(new), old, new)
        self.assertEqual(pm.forward('briefs/RULES.md'), 'rules/task-rules.md')
        self.assertEqual(pm.forward('bin/wait-for'), 'tools/scripts/dev/wait-for.sh')
        self.assertIsNone(pm.reverse('logs/agents/index.tsv'))

    def test_repo_holds_no_old_path(self):
        """the inventory: no old-folder path (or Claude session temp path) left in scripts/run or the agent definitions"""
        repo = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
        self.assertEqual(checks.path_check(repo=repo), [])


if __name__ == '__main__':
    unittest.main()
