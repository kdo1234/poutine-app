"""tip-gate.py on temp repos with stubbed steps: the lanes and logs, the docs-only rule, the green record, the failure mail,
the alone reruns, and the refusals. Run: python3 -m unittest discover -s scripts/run -p test_tip_gate.py"""
import contextlib
import io
import json
import os
import tempfile
import unittest
from unittest import mock

import runlib
from testlib import GIT_ENV, git, load_script, make_repo, make_run, write

tip_gate = load_script('tip-gate.py')
FAIL_LOG = 'Running tests with seed "4242"\n FAIL  src/a.test.ts > does a thing\n FAIL  src/b.test.ts > does b\n'


class TipGateTest(unittest.TestCase):
    def setUp(self):
        self._td = tempfile.TemporaryDirectory(); t = self._td.name
        self.repo = make_repo(os.path.join(t, 'repo'), {'src/app/a.ts': 'a\n', 'pins.json': '1\n'})
        self.run = make_run(os.path.join(t, 'run'), self.repo)
        self.R = runlib.Run(self.run)
        self.wt = os.path.join(t, 'speedups')
        git(self.repo, 'worktree', 'add', '-q', '--detach', self.wt, 'fix/review-findings')
        self.calls, self.rcs, self.logs, self.pin, self.published, self.publish_rc = [], {}, {}, None, [], 0
        self.verified, self.verify_rc = [], 0

    def tearDown(self): self._td.cleanup()

    def step(self, name, argv, env, log, cwd):
        self.calls.append((name, env))
        rc = self.rcs.get(name, 0)
        if name == 'gate' and git(cwd, 'status', '--porcelain').strip():    # npm run gate: "working tree is not clean"
            write(log, 'gate: working tree is not clean\n\ngate rc=1\n'); return 1
        if name == 'ratchets' and self.pin: write(os.path.join(cwd, 'pins.json'), self.pin)
        write(log, self.logs.get(name, 'output\n') + f'\n{name} rc={rc}\n')
        return rc

    def publish(self, wt, tip9, log, branch=None):
        """the real one commits through the hook and runs land.py; this commits and fast-forwards the repo's branch"""
        self.published.append(tip9)
        if self.publish_rc: git(wt, 'checkout', '-q', '-B', f'side/pins-{tip9}'); git(wt, 'add', '-A'); return self.publish_rc, 'land.py exit 7: the re-check failed'
        git(wt, 'checkout', '-q', '-B', f'side/pins-{tip9}'); git(wt, 'add', '-A'); git(wt, 'commit', '-q', '-m', 'fix: pins')
        git(self.repo, 'merge', '-q', '--ff-only', f'side/pins-{tip9}')
        return 0, 'landed'

    def verify(self, wt, tip, suites):
        """the real one runs `platform-verify.mjs gated`, which refuses a checkout that is dirty or holds another tree"""
        self.verified.append((tip, suites, git(wt, 'rev-parse', 'HEAD').strip(), git(wt, 'status', '--porcelain').strip()))
        return self.verify_rc, 'darwin still owes 6: browser, swift-mac, ...'

    def go(self, *args, prepared=None, publish=None):
        env = dict(GIT_ENV, POUTINE_RUN_DIR=self.run, POUTINE_REPO=self.repo)
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ, env), contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            rc = tip_gate.main([*args, '--worktree', self.wt], step=self.step, publish=publish or self.publish, prepare=lambda w: (prepared if prepared is not None else []).append(w) or 0, verify=self.verify)
        return rc, out.getvalue(), err.getvalue()

    def names(self): return [n for n, _ in self.calls]
    def land(self, path, text='x\n'):
        write(os.path.join(self.repo, path), text); git(self.repo, 'add', '-A'); git(self.repo, 'commit', '-q', '-m', 'fix: ' + path)
    def green_file(self): return self.R.p('state', 'last-green-tip.txt')

    def test_a_first_run_runs_every_step_logs_each_ends_rc_and_records_the_green_tip(self):
        prepared = []
        rc, out, err = self.go(prepared=prepared)
        tip = git(self.repo, 'rev-parse', 'HEAD').strip()
        self.assertEqual(rc, 0, err)
        self.assertEqual(sorted(self.names()), sorted(['ratchets', 'gate', 'swift', 'sim', 'e2e', 'mobile', 'bundle']))
        self.assertEqual(self.names()[0], 'ratchets')
        self.assertEqual(dict(self.calls)['gate'], {'POUTINE_GATE_FULL': '1'})
        for n in ('gate', 'swift', 'sim', 'e2e', 'mobile'):
            self.assertTrue(open(self.R.task('tip', f'tmp/{tip[:9]}-{n}.log'), encoding='utf-8').read().rstrip().endswith(f'{n} rc=0'))
        self.assertEqual(open(self.green_file(), encoding='utf-8').read().split()[0], tip)
        self.assertEqual(prepared, [self.wt]); self.assertEqual(git(self.wt, 'rev-parse', 'HEAD').strip(), tip)
        lines = runlib.split_lines(out.strip())
        self.assertEqual(len([l for l in lines if l.startswith('step ')]), 7)
        self.assertRegex(lines[-1], rf'^tip-gate: {tip[:9]} green ratchets rc=0 .*gate rc=0 \d+s'); self.assertNotIn('output', out)
        self.assertIn(f'{tip[:9]} ', open(self.R.p('state', 'tip-gates.txt'), encoding='utf-8').read())

    def test_the_changed_files_since_the_last_green_tip_decide_which_steps_run(self):
        self.assertEqual(self.go()[0], 0)
        for path, expect in (('docs/x.md', ['ratchets', 'gate', 'bundle']), ('scripts/run/y.py', ['ratchets', 'gate', 'bundle']), ('README.md', ['ratchets', 'gate', 'bundle']),
                             ('src/app/b.ts', ['ratchets', 'gate', 'swift', 'e2e', 'mobile', 'bundle']), ('swift/P/x.swift', ['ratchets', 'gate', 'swift', 'sim', 'e2e', 'mobile', 'bundle'])):
            self.calls.clear(); self.land(path)
            self.assertEqual(self.go()[0], 0, path); self.assertEqual(sorted(set(self.names())), sorted(expect), path)
        self.calls.clear(); self.land('docs/z.md'); self.land('src/app/c.ts')   # one code file among docs: not docs-only
        self.go(); self.assertIn('e2e', self.names())
        self.calls.clear(); self.land('docs/w.md'); self.go()                   # docs only again
        self.assertEqual(dict(self.calls)['gate'], {})                          # the plain commit gate, not POUTINE_GATE_FULL

    def test_a_failing_step_is_red_never_recorded_green_never_retried_and_mails_the_failing_tests_and_alone_runs(self):
        self.assertEqual(self.go()[0], 0); old_green = open(self.green_file(), encoding='utf-8').read()
        self.land('src/app/b.ts'); self.calls.clear()
        self.rcs, self.logs = {'gate': 1}, {'gate': FAIL_LOG}
        rc, out, _ = self.go()
        tip = git(self.repo, 'rev-parse', 'HEAD').strip()
        self.assertEqual(rc, 1); self.assertEqual(open(self.green_file(), encoding='utf-8').read(), old_green)
        self.assertEqual(self.names().count('gate'), 1)
        self.assertEqual([n for n in self.names() if n.startswith('rerun')], ['rerun1', 'rerun2'])
        self.assertRegex(runlib.split_lines(out.strip())[-1], rf'^tip-gate: {tip[:9]} red .*gate rc=1 .*\| failing: src/a.test.ts, src/b.test.ts seed 4242')
        mail = open(self.R.p('mail', f'tip-{tip[:9]}-failure.md'), encoding='utf-8').read()
        self.assertIn('src/a.test.ts', mail); self.assertIn('Seed: 4242', mail); self.assertIn('npx vitest run --sequence.seed=4242 src/a.test.ts src/b.test.ts', mail)
        self.assertIn('both passed', mail); self.assertIn('never retried'.replace('never', 'not'), mail)
        self.assertNotIn('FAIL  src', out)
        self.assertIn(f'{tip[:9]} ', runlib.split_lines(open(self.R.p('state', 'tip-gates.txt'), encoding='utf-8').read())[-2]); self.assertIn('red', open(self.R.p('state', 'tip-gates.txt'), encoding='utf-8').read())

    def test_alone_runs_that_fail_say_so_and_do_not_turn_the_run_green(self):
        self.rcs, self.logs = {'gate': 1, 'rerun1': 1, 'rerun2': 0}, {'gate': FAIL_LOG}
        rc, _, _ = self.go(); tip = git(self.repo, 'rev-parse', 'HEAD').strip()
        self.assertEqual(rc, 1); self.assertFalse(os.path.exists(self.green_file()))
        self.assertIn('failed again', open(self.R.p('mail', f'tip-{tip[:9]}-failure.md'), encoding='utf-8').read())

    def test_a_failing_e2e_step_alone_is_red_and_the_other_lane_still_ran(self):
        self.rcs = {'e2e': 2}
        rc, out, _ = self.go()
        self.assertEqual(rc, 1); self.assertFalse(os.path.exists(self.green_file()))
        self.assertIn('gate', self.names()); self.assertIn('mobile', self.names())      # a failed step stops nothing else
        self.assertRegex(runlib.split_lines(out.strip())[-1], r' e2e rc=2 ')

    def test_a_failed_ratchet_measure_is_red(self):
        self.rcs = {'ratchets': 3}
        self.assertEqual(self.go()[0], 1); self.assertFalse(os.path.exists(self.green_file()))

    def test_a_green_run_records_the_suites_its_steps_ran_in_full_for_the_gated_tree(self):
        everything = [s for suites in tip_gate.STEP_SUITES.values() for s in suites]
        rc, out, err = self.go(); tip = self.rev('HEAD')
        self.assertEqual(rc, 0, err); self.assertEqual(self.verified, [(tip, everything, tip, '')])
        self.assertIn('| platform-verify recorded: darwin still owes 6', runlib.split_lines(out.strip())[-1])
        for path, expect in (('docs/x.md', ['checks', 'typecheck', 'lint', 'security']),       # the plain gate: no slow tests, so no vitest
                             ('src/app/b.ts', [s for s in everything if s != 'ios-simulator-build'])):   # no sim step without a native change
            self.verified.clear(); self.land(path)
            self.assertEqual(self.go()[0], 0); self.assertEqual(self.verified[0][1], expect, path)

    def test_a_red_run_records_nothing_and_a_refused_record_leaves_a_green_run_green(self):
        self.rcs = {'mobile': 1}
        self.assertEqual(self.go()[0], 1); self.assertEqual(self.verified, [])     # mobile maps to no suite, and still nothing is recorded
        self.rcs, self.verify_rc = {}, 2
        rc, out, _ = self.go()
        self.assertEqual(rc, 0); self.assertIn('platform-verify not recorded (rc 2)', out)

    def test_the_step_suites_are_suites_macos_owes_each_named_once(self):
        root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(tip_gate.__file__))))
        with open(os.path.join(root, 'config', 'test-platforms.json'), encoding='utf-8') as f: suites = json.load(f)['suites']
        owed = {s['id'] for s in suites if s.get('landing', True) and s.get('darwin') == 'run'}
        named = [s for step in tip_gate.STEP_SUITES.values() for s in step]
        self.assertEqual(sorted(set(named) - owed), []); self.assertEqual(len(named), len(set(named)))
        self.assertEqual(set(tip_gate.STEP_SUITES) - set(tip_gate.STEPS), set())
        self.assertEqual(sorted(owed - set(named)), ['browser', 'learn-pack-python', 'mobile', 'python-sandbox', 'python-tooling', 'swift-mac'])

    def test_the_record_is_written_by_platform_verify_in_the_gate_worktree(self):
        ran = []
        def fake_run(argv, **kw): ran.append((argv, kw['cwd'])); return mock.Mock(returncode=0, stdout='a\nb\nc\nd\n', stderr='')
        with mock.patch.object(tip_gate.sys, 'platform', 'darwin'), mock.patch.object(tip_gate.subprocess, 'run', fake_run):
            self.assertEqual(tip_gate.record_platform(self.wt, 'abc', ['checks', 'vitest']), (0, 'b; c; d'))
        self.assertEqual(ran, [(['node', 'scripts/platform-verify.mjs', 'gated', 'abc', '--suite', 'checks,vitest'], self.wt)])
        with mock.patch.object(tip_gate.sys, 'platform', 'linux'):
            self.assertEqual(tip_gate.record_platform(self.wt, 'abc', ['checks'])[0], 0)

    def test_changed_ratchet_pins_become_a_landed_commit_and_the_landed_tip_is_what_gets_gated_and_recorded(self):
        self.pin = '2\n'; old = git(self.repo, 'rev-parse', 'HEAD').strip()
        rc, out, err = self.go(); tip = git(self.repo, 'rev-parse', 'HEAD').strip()
        self.assertEqual(rc, 0, err); self.assertNotEqual(tip, old); self.assertEqual(self.published, [old[:9]])
        self.assertEqual(open(os.path.join(self.repo, 'pins.json'), encoding='utf-8').read(), '2\n')
        self.assertEqual(open(self.green_file(), encoding='utf-8').read().split()[0], tip)          # the green tip contains its pins
        self.assertEqual(git(self.wt, 'rev-parse', 'HEAD').strip(), tip); self.assertEqual(git(self.wt, 'status', '--porcelain').strip(), '')
        self.assertIn('step pins rc=0', out); self.assertIn(f'tip-gate: {tip[:9]} green', out)
        self.assertEqual(self.names().count('gate'), 1); self.assertEqual([v[0] for v in self.verified], [tip])     # the record is the landed tip's

    def test_no_changed_pins_commit_nothing(self):
        self.assertEqual(self.go()[0], 0); self.assertEqual(self.published, [])

    def test_a_strict_pin_that_rose_is_red_nothing_is_committed_and_the_mail_says_so(self):
        self.pin, self.rcs = '9\n', {'ratchets': 1}; old = git(self.repo, 'rev-parse', 'HEAD').strip()
        rc, _, _ = self.go()
        self.assertEqual(rc, 1); self.assertEqual(self.published, []); self.assertEqual(git(self.repo, 'rev-parse', 'HEAD').strip(), old)
        self.assertEqual(git(self.wt, 'status', '--porcelain').strip(), ''); self.assertFalse(os.path.exists(self.green_file()))
        self.assertIn('strict pin that rose', open(self.R.p('mail', f'tip-{old[:9]}-failure.md'), encoding='utf-8').read())

    def test_a_refused_pins_commit_or_landing_is_red_with_the_reason_and_the_tip_is_not_gated_with_pins(self):
        self.pin, self.publish_rc = '2\n', 7; old = git(self.repo, 'rev-parse', 'HEAD').strip()
        rc, out, _ = self.go()
        self.assertEqual(rc, 1); self.assertIn('step pins rc=7', out); self.assertFalse(os.path.exists(self.green_file()))
        mail = open(self.R.p('mail', f'tip-{old[:9]}-failure.md'), encoding='utf-8').read()
        self.assertIn('not landed: land.py exit 7: the re-check failed', mail); self.assertIn('pins rc=7', mail)
        self.assertEqual(git(self.wt, 'status', '--porcelain').strip(), ''); self.assertEqual(self.names().count('gate'), 1)
        self.assertRegex(out, r'step gate rc=0 ')       # the refused pins (staged) are out of the tree the gate sees

    def test_the_real_gate_summary_line_names_the_relative_file_and_the_seed_comes_from_the_vitest_log_it_names(self):
        vlog = os.path.join(self._td.name, 'vitest.log'); write(vlog, 'Running tests with seed "777"\n')
        log = os.path.join(self._td.name, 'gate.log')
        write(log, f'FAIL vitest             14033 passed, 1 failed (10m41s)\n  \u2718 {self.wt}/scripts/run/run-scripts.test.mjs\n    scripts/run Python tests has the test modules\n  full log: {vlog}\n')
        self.assertEqual(tip_gate.failing_vitest(log, self.wt), (['scripts/run/run-scripts.test.mjs'], '777'))

    def test_a_failed_step_with_no_fail_lines_mails_the_last_lines_of_its_log(self):
        self.rcs, self.logs = {'sim': 65}, {'sim': 'line one\n' + 'noise\n' * 40 + 'error: no such package SomePkg\n'}
        self.assertEqual(self.go()[0], 1); tip = git(self.repo, 'rev-parse', 'HEAD').strip()
        mail = open(self.R.p('mail', f'tip-{tip[:9]}-failure.md'), encoding='utf-8').read()
        self.assertIn('last lines of the sim log', mail); self.assertIn('no such package SomePkg', mail); self.assertNotIn('line one', mail)

    def test_a_dirty_worktree_and_a_held_lock_refuse_before_anything_runs(self):
        write(os.path.join(self.wt, 'pins.json'), 'mine\n')
        rc, _, err = self.go(); self.assertEqual(rc, 4); self.assertIn('pins.json', err); self.assertEqual(self.calls, [])
        self.assertEqual(open(os.path.join(self.wt, 'pins.json'), encoding='utf-8').read(), 'mine\n')      # the dirty file was not touched
        git(self.wt, 'checkout', '-q', '--', '.')
        os.makedirs(self.R.p('state'), exist_ok=True)
        held = runlib.try_lock(self.R.p('state', 'tip-gate.lock'))
        self.assertIsNotNone(held)
        try:
            rc, _, err = self.go(); self.assertEqual(rc, 10)
        finally:
            held.close()
        self.assertEqual(self.calls, [])
        self.assertEqual(self.go('no-such-ref')[0], 5)

    # --branch: item/CFG is gated on its own; the repo's real git moves it, the steps are the only stubs
    def branch(self, name='item/CFG', checked_out=None):
        """a branch one commit past fix/review-findings; optionally checked out in a new worktree (returned)"""
        git(self.repo, 'branch', name, 'fix/review-findings')
        wt = None
        if checked_out:
            wt = os.path.join(self._td.name, checked_out); git(self.repo, 'worktree', 'add', '-q', wt, name)
            write(os.path.join(wt, 'src/app/cfg.ts'), 'cfg\n'); git(wt, 'add', '-A'); git(wt, 'commit', '-q', '-m', 'feat: cfg')
        else:
            git(self.repo, 'checkout', '-q', name); self.land('src/app/cfg.ts'); git(self.repo, 'checkout', '-q', 'fix/review-findings')
        return wt

    def rev(self, ref): return git(self.repo, 'rev-parse', ref).strip()
    def gobranch(self, name='item/CFG', **kw): return self.go(name, '--branch', publish=tip_gate.publish_pins, **kw)

    def test_branch_runs_every_step_on_the_branch_tip_and_records_only_its_own_green_file(self):
        self.assertEqual(self.go()[0], 0); tipgreen = open(self.green_file(), encoding='utf-8').read()      # a docs-only change would skip steps without --branch
        self.branch(); self.land('docs/x.md'); self.calls.clear()
        fix = self.rev('fix/review-findings')
        rc, out, err = self.gobranch(); tip = self.rev('item/CFG')
        self.assertEqual(rc, 0, err); self.assertEqual(sorted(set(self.names())), sorted(['ratchets', 'gate', 'swift', 'sim', 'e2e', 'mobile', 'bundle', 'proof']))
        self.assertEqual(dict(self.calls)['gate'], {'POUTINE_GATE_FULL': '1'}); self.assertEqual(git(self.wt, 'rev-parse', 'HEAD').strip(), tip)
        self.assertEqual(open(self.R.p('state', 'last-green-item-CFG.txt'), encoding='utf-8').read().split()[0], tip)
        self.assertEqual(open(self.green_file(), encoding='utf-8').read(), tipgreen); self.assertEqual(self.rev('fix/review-findings'), fix)
        self.assertIn(f'branch=item/CFG', runlib.split_lines(open(self.R.p('state', 'tip-gates.txt'), encoding='utf-8').read())[-2]); self.assertIn('branch item/CFG', out)
        self.assertEqual(self.verified[-1][0], tip); self.assertIn('vitest', self.verified[-1][1])      # a green --branch run records too

    def test_a_second_branch_run_after_a_docs_only_commit_on_the_branch_still_runs_every_step(self):
        self.branch(); self.assertEqual(self.gobranch()[0], 0)
        git(self.repo, 'checkout', '-q', 'item/CFG'); self.land('docs/y.md'); git(self.repo, 'checkout', '-q', 'fix/review-findings'); self.calls.clear()
        self.assertEqual(self.gobranch()[0], 0); self.assertEqual(sorted(set(self.names())), sorted(['ratchets', 'gate', 'swift', 'sim', 'e2e', 'mobile', 'bundle', 'proof']))

    def test_the_one_file_field_proof_runs_alone_after_the_other_steps_and_a_failure_fails_the_gate(self):
        self.branch(); self.rcs = {'proof': 1}; rc, out, _ = self.gobranch(); tip = self.rev('item/CFG')
        self.assertEqual(rc, 1); self.assertEqual(self.names()[-1], 'proof')      # it edits and restores the tree, so nothing else runs beside it
        self.assertIn('proof', open(self.R.p('mail', f'tip-item-CFG-{tip[:9]}-failure.md'), encoding='utf-8').read())
        self.calls.clear(); self.go(); self.assertNotIn('proof', self.names())      # only --branch runs it

    def test_branch_with_a_green_first_run_never_creates_last_green_tip(self):
        self.branch(); self.assertEqual(self.gobranch()[0], 0)
        self.assertFalse(os.path.exists(self.green_file())); self.assertTrue(os.path.exists(self.R.p('state', 'last-green-item-CFG.txt')))

    def test_a_red_branch_run_records_no_green_and_the_mail_names_the_branch(self):
        self.branch(); self.rcs = {'e2e': 1}; rc, out, _ = self.gobranch(); tip = self.rev('item/CFG')
        self.assertEqual(rc, 1)
        self.assertFalse(os.path.exists(self.R.p('state', 'last-green-item-CFG.txt'))); self.assertFalse(os.path.exists(self.green_file()))
        self.assertIn('on branch item/CFG', open(self.R.p('mail', f'tip-item-CFG-{tip[:9]}-failure.md'), encoding='utf-8').read())
        self.assertIn('red branch=item/CFG', open(self.R.p('state', 'tip-gates.txt'), encoding='utf-8').read())

    def test_branch_pins_fast_forward_a_branch_checked_out_nowhere_and_fix_review_findings_does_not_move(self):
        self.branch(); self.pin = '2\n'; fix = self.rev('fix/review-findings'); old = self.rev('item/CFG')
        rc, out, err = self.gobranch(); tip = self.rev('item/CFG')
        self.assertEqual(rc, 0, err); self.assertNotEqual(tip, old); self.assertEqual(self.rev(f'{tip}^'), old)       # one pins commit on top
        self.assertEqual(self.rev('fix/review-findings'), fix); self.assertIn('Plan-Item: TIP-GATE-PINS', git(self.repo, 'log', '-1', '--format=%B', tip))
        self.assertEqual(open(self.R.p('state', 'last-green-item-CFG.txt'), encoding='utf-8').read().split()[0], tip); self.assertEqual(git(self.wt, 'status', '--porcelain').strip(), '')

    def test_branch_pins_fast_forward_the_clean_worktree_that_has_the_branch_checked_out(self):
        other = self.branch(checked_out='cfgwt'); self.pin = '2\n'; old = self.rev('item/CFG'); fix = self.rev('fix/review-findings')
        rc, _, err = self.gobranch(); tip = self.rev('item/CFG')
        self.assertEqual(rc, 0, err); self.assertEqual(self.rev(f'{tip}^'), old)
        self.assertEqual(git(other, 'rev-parse', 'HEAD').strip(), tip); self.assertEqual(git(other, 'status', '--porcelain').strip(), '')
        self.assertEqual(open(os.path.join(other, 'pins.json'), encoding='utf-8').read(), '2\n'); self.assertEqual(self.rev('fix/review-findings'), fix)

    def test_a_dirty_worktree_that_has_the_branch_refuses_before_anything_runs(self):
        other = self.branch(checked_out='cfgwt'); write(os.path.join(other, 'src/app/cfg.ts'), 'dirty\n'); old = self.rev('item/CFG')
        rc, _, err = self.gobranch(); self.assertEqual(rc, 6); self.assertIn('not clean', err); self.assertEqual(self.calls, [])
        self.assertEqual(self.rev('item/CFG'), old); self.assertEqual(open(os.path.join(other, 'src/app/cfg.ts'), encoding='utf-8').read(), 'dirty\n')
        self.assertFalse(os.path.exists(self.R.p('state', 'last-green-item-CFG.txt')))

    def test_a_worktree_that_turns_dirty_during_the_run_stops_the_pins_move_and_the_run_is_red(self):
        other = self.branch(checked_out='cfgwt'); self.pin = '2\n'; old = self.rev('item/CFG')
        orig = self.step
        def dirtying(name, argv, env, log, cwd):
            rc = orig(name, argv, env, log, cwd)
            if name == 'ratchets': write(os.path.join(other, 'src/app/cfg.ts'), 'late\n')
            return rc
        self.step = dirtying
        rc, out, _ = self.gobranch(); self.assertEqual(rc, 1); self.assertIn('step pins rc=6', out); self.assertEqual(self.rev('item/CFG'), old)
        self.assertFalse(os.path.exists(self.R.p('state', 'last-green-item-CFG.txt')))

    def test_move_branch_uses_branch_f_only_for_a_true_fast_forward(self):
        self.branch(); git(self.repo, 'branch', 'side/other', 'fix/review-findings')
        git(self.repo, 'checkout', '-q', '-b', 'side/diverged', 'fix/review-findings'); self.land('src/app/d.ts'); git(self.repo, 'checkout', '-q', 'fix/review-findings')
        old = self.rev('item/CFG')
        self.assertEqual(tip_gate.move_branch(self.repo, 'item/CFG', 'side/diverged')[0], 8); self.assertEqual(self.rev('item/CFG'), old)
        self.assertEqual(tip_gate.move_branch(self.repo, 'side/other', 'side/diverged')[0], 0); self.assertEqual(self.rev('side/other'), self.rev('side/diverged'))

    # --no-move: a stage gate on one pinned commit while others keep working on the branch
    def gonomove(self, name='item/CFG', *extra, **kw): return self.go(name, '--branch', '--no-move', *extra, publish=tip_gate.publish_pins, **kw)

    def test_no_move_pins_go_to_the_side_branch_only_and_a_dirty_worktree_holding_the_branch_does_not_refuse(self):
        other = self.branch(checked_out='cfgwt'); write(os.path.join(other, 'src/app/cfg.ts'), 'dirty\n'); self.pin = '2\n'
        old = self.rev('item/CFG'); fix = self.rev('fix/review-findings')
        rc, out, err = self.gonomove(); pins = self.rev(f'side/pins-{old[:9]}')
        self.assertEqual(rc, 0, err); self.assertEqual(self.rev('item/CFG'), old); self.assertEqual(self.rev('fix/review-findings'), fix)
        self.assertEqual(self.rev(f'{pins}^'), old); self.assertEqual(git(other, 'status', '--porcelain').strip(), 'M src/app/cfg.ts')
        self.assertEqual(open(self.R.p('state', 'last-green-item-CFG.txt'), encoding='utf-8').read().split()[0], pins)
        self.assertIn('NOT applied to item/CFG', out); self.assertIn(f'pins-not-applied={pins[:9]}', open(self.R.p('state', 'tip-gates.txt'), encoding='utf-8').read())

    def test_no_move_tests_the_tip_when_the_run_started_even_if_the_branch_advances_during_it(self):
        self.branch(); old = self.rev('item/CFG'); seen = []; real = self.step
        def advancing(name, argv, env, log, cwd):
            if name == 'gate':
                git(self.repo, 'checkout', '-q', 'item/CFG'); self.land('src/app/more.ts'); git(self.repo, 'checkout', '-q', 'fix/review-findings')
            seen.append((name, git(cwd, 'rev-parse', 'HEAD').strip()))
            return real(name, argv, env, log, cwd)
        with mock.patch.object(self, 'step', advancing):
            rc, _, err = self.gonomove()
        self.assertEqual(rc, 0, err); self.assertNotEqual(self.rev('item/CFG'), old)
        self.assertEqual({h for n, h in seen if n != 'ratchets'}, {old}); self.assertEqual(open(self.R.p('state', 'last-green-item-CFG.txt'), encoding='utf-8').read().split()[0], old)

    def test_no_move_at_tests_that_commit(self):
        self.branch(); first = self.rev('item/CFG')
        git(self.repo, 'checkout', '-q', 'item/CFG'); self.land('src/app/more.ts'); git(self.repo, 'checkout', '-q', 'fix/review-findings')
        rc, _, err = self.gonomove('item/CFG', '--at', first); self.assertEqual(rc, 0, err)
        self.assertEqual(open(self.R.p('state', 'last-green-item-CFG.txt'), encoding='utf-8').read().split()[0], first)

    def test_no_move_refuses_without_branch_at_without_no_move_and_still_refuses_fix_review_findings_and_an_unknown_branch(self):
        self.branch()
        self.assertEqual(self.go('item/CFG', '--no-move')[0], 7); self.assertEqual(self.go('item/CFG', '--branch', '--at', 'HEAD')[0], 7)
        self.assertEqual(self.gonomove('fix/review-findings')[0], 7); self.assertEqual(self.gonomove('item/NOPE')[0], 7); self.assertEqual(self.calls, [])

    def test_branch_refuses_fix_review_findings_and_a_branch_that_does_not_exist(self):
        self.assertEqual(self.gobranch('fix/review-findings')[0], 7); self.assertEqual(self.gobranch('item/NOPE')[0], 7); self.assertEqual(self.calls, [])

    def test_without_branch_a_branch_name_gates_that_ref_as_before_and_writes_the_tip_green(self):
        self.branch(); self.assertEqual(self.go('item/CFG')[0], 0); self.assertTrue(os.path.exists(self.green_file()))
        self.assertFalse(os.path.exists(self.R.p('state', 'last-green-item-CFG.txt')))


if __name__ == '__main__':
    unittest.main()
