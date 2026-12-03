"""Tests for the guards: the layout check refusing a mix both ways, the coordinator.lock check around launches,
the tools check following the tip, and an `env -i` run finding the hard-coded default run dir."""
import json
import os
import tempfile
import unittest

import runlib
from testlib import BASE, git, make_repo, make_run, run, script, write

ID = 'claude:coord-1'


class GuardTest(unittest.TestCase):
    def setUp(self):
        self._td = tempfile.TemporaryDirectory(); t = self._td.name
        self.repo = make_repo(os.path.join(t, 'repo'))
        self.run = make_run(os.path.join(t, 'run'), self.repo)
        self.env = {'POUTINE_RUN_DIR': self.run, 'POUTINE_REPO': self.repo}

    def tearDown(self): self._td.cleanup()

    def check(self, *args, env=None):
        return run(['python3', script('run-check.py'), *args], env=dict(self.env, **(env or {})))

    def launch(self, *args, env=None):
        return run(['python3', script('launch.py'), *args], env=dict(self.env, **(env or {})))

    def test_env_i_finds_the_default_run_dir(self):
        res = run(['/usr/bin/env', '-i', script('run-check.py'), 'where'], clean=True)
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(res.stdout, f'run dir {runlib.DEFAULT_RUN_DIR}\nrepo {runlib.DEFAULT_REPO}\n')

    def test_tests_cannot_touch_the_real_run_dir(self):
        from testlib import REAL_RUN_DIR
        with self.assertRaises(AssertionError): run(['python3', script('run-check.py'), 'where'], env={'POUTINE_RUN_DIR': ''})   # no run dir: would default to the real one
        with self.assertRaises(AssertionError): run(['python3', script('run-check.py'), 'where'], env={'POUTINE_RUN_DIR': REAL_RUN_DIR})
        with self.assertRaises(AssertionError): runlib.Run(REAL_RUN_DIR)

    def test_new_script_refuses_old_state(self):
        old = os.path.join(self._td.name, 'old')
        write(os.path.join(old, 'briefs/units.tsv'), '# id\n')
        for args in (['layout'], ['lock', '--as', ID]):
            res = self.check(*args, env={'POUTINE_RUN_DIR': old})
            self.assertEqual(res.returncode, 3); self.assertIn(f'layout check: {os.path.join(old, "LAYOUT")} is missing', res.stderr)
        res = run(['python3', script('plan-status.py'), os.path.join(old, 'page.html')], env={'POUTINE_RUN_DIR': old})
        self.assertEqual(res.returncode, 3); self.assertIn('layout check:', res.stderr)
        self.assertFalse(os.path.exists(os.path.join(old, 'page.html')))

    def test_layout_refuses_a_mix_and_a_wrong_version(self):
        write(os.path.join(self.run, 'followups.md'), 'old ledger\n')
        res = self.check('layout')
        self.assertEqual(res.returncode, 3); self.assertIn('old-layout files (followups.md): a mix, refused', res.stderr)
        os.remove(os.path.join(self.run, 'followups.md'))
        write(os.path.join(self.run, 'LAYOUT'), '1\n')
        res = self.check('layout')
        self.assertEqual(res.returncode, 3); self.assertIn("holds '1', these scripts need 2", res.stderr)
        write(os.path.join(self.run, 'LAYOUT'), '2\n')
        self.assertEqual(self.check('layout').returncode, 0)

    def test_tools_must_follow_the_tip(self):
        git(self.repo, 'commit', '-q', '--allow-empty', '-m', 'fix: a run script changed')
        res = self.check('layout')
        self.assertEqual(res.returncode, 3); self.assertIn('tools check:', res.stderr); self.assertIn('checkout --detach', res.stderr)
        git(os.path.join(self.run, 'tools'), 'checkout', '-q', '--detach', BASE)
        self.assertEqual(self.check('layout').returncode, 0, self.check('layout').stderr)
        self.assertEqual(self.check('layout', '--no-tools').returncode, 0)

    def test_lock_take_writes_a_free_lock_and_replaces_a_held_one_only_when_it_names_the_holder(self):
        res = self.check('lock-take', '--as', ID)
        self.assertEqual(res.returncode, 0, res.stderr); self.assertEqual(self.check('lock', '--as', ID).returncode, 0)
        res = self.check('lock-take', '--as', 'grok:other')
        self.assertEqual(res.returncode, 4); self.assertIn(f'pass --replace {ID}', res.stderr)
        self.assertEqual(self.check('lock', '--as', ID).returncode, 0)
        self.assertEqual(self.check('lock-take', '--as', 'grok:other', '--replace', 'claude:typo').returncode, 4)
        self.assertEqual(self.check('lock-take', '--as', 'grok:other', '--replace', ID).returncode, 0)
        self.assertEqual(self.check('lock', '--as', 'grok:other').returncode, 0)
        self.assertEqual(self.check('lock-take', '--as', 'grok:other').returncode, 0)
        self.assertEqual(self.check('lock-take', '--as', 'nobody').returncode, 4)

    def test_launch_refuses_without_the_lock_and_records_the_agent(self):
        res = self.launch('before', '--as', ID)
        self.assertEqual(res.returncode, 4); self.assertIn('coordinator.lock check:', res.stderr); self.assertIn('is missing', res.stderr)
        runlib.write_lock(runlib.Run(self.run), 'grok', 'other')
        res = self.launch('before', '--as', ID)
        self.assertEqual(res.returncode, 4); self.assertIn('names grok:other', res.stderr)
        runlib.write_lock(runlib.Run(self.run), 'claude', 'coord-1')
        self.assertEqual(self.launch('before', '--as', ID).returncode, 0)
        self.assertEqual(self.launch('before', env={'POUTINE_COORDINATOR': ID}).returncode, 0)
        self.assertEqual(self.check('lock', '--as', ID).returncode, 0)
        self.assertEqual(self.check('lock', '--as', 'claude:someone-else').returncode, 4)
        args = ['after', '--as', ID, '--id', 'a1', '--unit', 'S9', '--harness', 'grok', '--model', 'grok-4.7', '--effort', 'high',
                '--worktree', self._td.name, '--log', '/logs/s1']
        res = self.launch(*args)
        self.assertEqual(res.returncode, 0, res.stderr)
        rows = runlib.read_registry(os.path.join(self.run, 'state/active-agents'))
        self.assertEqual([(r['id'], r['unit'], r['harness'], r['model'], r['effort'], r['log']) for r in rows],
                         [('a1', 'S9', 'grok', 'grok-4.7', 'high', '/logs/s1')])
        self.assertEqual(rows[0]['report'], os.path.join(self.run, 'tasks', 'S9', 'report.md'))
        self.assertEqual(self.launch(*args).returncode, 2)   # the same id twice
        runlib.write_lock(runlib.Run(self.run), 'grok', 'other')
        res = self.launch(*(args[:4] + ['a2'] + args[5:]))
        self.assertEqual(res.returncode, 4)
        self.assertEqual(len(runlib.read_registry(os.path.join(self.run, 'state/active-agents'))), 1)
        self.assertEqual(self.launch('done', '--as', ID, '--id', 'a1').returncode, 4)   # done checks the lock too
        runlib.write_lock(runlib.Run(self.run), 'claude', 'coord-1')
        self.assertEqual(self.launch(*(args[:4] + ['a2'] + args[5:])).returncode, 0)
        res = self.launch('done', '--as', ID, '--id', 'a1', '--status', 'handoff')
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual([r['id'] for r in runlib.read_registry(os.path.join(self.run, 'state/active-agents'))], ['a2'])
        hist = runlib.read_registry(os.path.join(self.run, 'state/agents-history.tsv'), runlib.HISTORY_COLUMNS)
        self.assertEqual([(r['id'], r['unit'], r['log'], r['status']) for r in hist], [('a1', 'S9', '/logs/s1', 'handoff')])
        self.assertGreater(runlib.iso_epoch(hist[0]['ended']), 0)
        self.assertEqual(self.launch('done', '--as', ID, '--id', 'a1').returncode, 2)   # no longer active
        self.assertEqual(self.launch('done', '--as', ID, '--id', 'a2', '--status', 'lost').returncode, 2)   # argparse refuses

    def test_agent_logs_read_the_same_for_both_harnesses(self):
        d = self._td.name
        cl = os.path.join(d, 'c.jsonl')
        write(cl, '\n'.join(json.dumps(r) for r in [
            {'type': 'user', 'agentId': 'c', 'timestamp': '2026-10-25T10:00:00Z', 'message': {'content': 'You are S1'}},
            {'type': 'assistant', 'timestamp': '2026-10-25T10:01:00Z', 'message': {'model': 'claude-opus-5-5', 'usage': {'input_tokens': 5, 'cache_read_input_tokens': 1000},
                                                                                    'content': [{'type': 'tool_use', 'name': 'Bash', 'input': {'command': 'rg -n fooBar src/'}}]}},
            {'type': 'assistant', 'timestamp': '2026-10-25T10:02:00Z', 'message': {'content': [{'type': 'tool_use', 'name': 'SubagentHandback', 'input': {}}]}}]) + '\n')
        write(os.path.join(d, 'c.meta.json'), '{"effort": "high"}')
        gd = os.path.join(d, 'g')
        write(os.path.join(gd, 'events.jsonl'), '{"type":"turn_started","model_id":"grok-4.7"}\n{"type":"turn_ended"}\n')
        write(os.path.join(gd, 'updates.jsonl'), json.dumps({'timestamp': 1792770373, 'params': {'update': {
            'sessionUpdate': 'tool_call', 'title': 'run_terminal_command', 'rawInput': {'command': 'rg -n fooBar src/'}}, '_meta': {'totalTokens': 1005}}}) + '\n')
        c, g = runlib.read_agent_log('claude', cl), runlib.read_agent_log('grok', gd)
        for log, model, effort in ((c, 'claude-opus-5-5', 'high'), (g, 'grok-4.7', '')):
            self.assertTrue(log.final); self.assertEqual(log.model, model); self.assertEqual(log.effort, effort)
            self.assertEqual([x['command'] for x in log.calls if x['command']], ['rg -n fooBar src/'])
            self.assertEqual(max(x['ctx'] for x in log.calls), 1005)
        self.assertIsNone(runlib.read_agent_log('grok', os.path.join(d, 'missing')))
        oc = os.path.join(d, 'oc.jsonl')
        write(oc, ''.join(json.dumps(r) + '\n' for r in [
            {'type': 'poutine', 'model': 'fireworks-ai/accounts/fireworks/models/kimi-k3', 'effort': 'high'},
            {'type': 'step_start', 'timestamp': 1767036059338, 'part': {'type': 'step-start'}},
            {'type': 'tool_use', 'timestamp': 1767036061199, 'part': {'tool': 'bash', 'state': {
                'input': {'command': 'rg -n fooBar src/'}, 'output': 'x'}}},
            {'type': 'step_finish', 'timestamp': 1767036061205, 'part': {
                'reason': 'tool-calls', 'tokens': {'input': 100, 'cache': {'read': 900}}}},
            {'type': 'step_finish', 'timestamp': 1767036064273, 'part': {
                'reason': 'stop', 'tokens': {'input': 671, 'cache': {'read': 21415}}}},
        ]))
        o = runlib.read_agent_log('opencode', oc)
        self.assertTrue(o.final)
        self.assertEqual(o.model, 'fireworks-ai/accounts/fireworks/models/kimi-k3')
        self.assertEqual(o.effort, 'high')
        self.assertEqual([x['command'] for x in o.calls if x['command']], ['rg -n fooBar src/'])
        self.assertEqual(max(x['ctx'] for x in o.calls), 671 + 21415)
        with self.assertRaises(ValueError): runlib.read_agent_log('codex', cl)


if __name__ == '__main__':
    unittest.main()
