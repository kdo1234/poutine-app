"""Tests for the smaller run scripts on a layout-2 run dir: followups-collect, agent-efficiency, overlap-check,
codemap, plan-deps and the merge helpers wordmerge and insmerge."""
import contextlib
import datetime
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

import runlib
import testfixture
from testlib import GIT_ENV, git, load_script, make_repo, make_run, run, script, write


class RunScriptsTest(unittest.TestCase):
    def setUp(self):
        self._td = tempfile.TemporaryDirectory(); t = self._td.name
        self.repo = make_repo(os.path.join(t, 'repo'), {'src/app/chatDelete.ts': 'export const chatDelete = 1\n'})
        self.run = make_run(os.path.join(t, 'run'), self.repo)
        self.env = {'POUTINE_RUN_DIR': self.run, 'POUTINE_REPO': self.repo}
        self.R = runlib.Run(self.run)

    def tearDown(self): self._td.cleanup()

    def py(self, name, *args): return run([sys.executable, script(name), *args], env=self.env)

    def test_npm_runs_on_the_checkouts_pinned_node_and_names_the_install_when_it_is_missing(self):
        version = '24.22.0'
        home = os.path.join(self._td.name, 'node-home')
        co = os.path.join(self._td.name, 'checkout')
        write(os.path.join(co, '.node-version'), version + '\n')
        dest = os.path.join(home, version)
        bindir = dest if os.name == 'nt' else os.path.join(dest, 'bin')
        node = os.path.join(bindir, 'node.exe' if os.name == 'nt' else 'node')
        env = {'POUTINE_NODE_HOME': home}
        install = 'install it with scripts/dev/node_pin.py' if os.name == 'nt' else 'install it with scripts/dev/node-pin.sh'
        with mock.patch.dict(os.environ, env):
            missing = runlib.npm(co, 'ci')
        self.assertEqual((missing.returncode, missing.stderr.strip()),
                         (69, f'node-pin: node {version} is not installed at {dest}; {install}'))
        write(node, '')
        if os.name != 'nt': os.chmod(node, 0o755)
        with mock.patch.dict(os.environ, env):
            bad = runlib.npm(co, 'ci')
        self.assertEqual(bad.returncode, 69, bad.stderr)
        self.assertIn(install, bad.stderr)
        self._install_fake_npm(bindir)
        version_of = (lambda path: f'v{version}' if os.path.isfile(path) else None) if os.name == 'nt' else runlib._pinned_node_version
        if os.name != 'nt':
            write(node, f'#!/bin/sh\necho "v{version}"\n'); os.chmod(node, 0o755)
        with mock.patch.dict(os.environ, env), mock.patch.object(runlib, '_pinned_node_version', version_of):
            ran = runlib.npm(co, 'ci', '--no-audit')
        self.assertEqual(ran.returncode, 0, ran.stderr)
        self.assertEqual(ran.stdout.strip(), f'ci --no-audit {os.path.realpath(co)} {bindir}')

    def _install_fake_npm(self, bindir):
        """An npm beside the pinned node that prints its arguments, the checkout, and the first PATH entry."""
        if os.name == 'nt':
            helper = os.path.join(bindir, 'echo_npm.py')
            write(helper, 'import os, sys\nprint(" ".join(sys.argv[1:]), os.path.realpath(os.getcwd()), os.environ["PATH"].split(os.pathsep)[0])\n')
            exe = sys.executable
            write(os.path.join(bindir, 'npm.cmd'), f'@echo off\r\n"{exe}" "{helper}" %*\r\n')
            return
        write(os.path.join(bindir, 'npm'), '#!/bin/sh\necho "$* $(pwd -P) ${PATH%%:*}"\n')
        os.chmod(os.path.join(bindir, 'npm'), 0o755)

    def test_followups_collect_adds_only_new_bullets(self):
        write(self.R.task('19', 'handoff.md'), '# 19\n## Follow-ups\n- a gap in the chat delete path\n- the ledger already has this one\n## Done\n- not a follow-up\n')
        write(self.R.ledger, '# ledger\n\n## 19\n- [ ] the ledger already has this one\n')
        res = self.py('followups-collect.py', '19')
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(res.stdout.strip(), '19: 2 follow-up bullets in handoff, 1 new to the ledger')
        led = open(self.R.ledger, encoding='utf-8').read()
        self.assertIn('## 19 (collected from handoff, untriaged)\n- [ ] a gap in the chat delete path — status: UNTRIAGED\n', led)
        self.assertNotIn('not a follow-up', led)

    def test_agent_efficiency_reads_running_agents_from_the_registry(self):
        now = datetime.datetime.now(datetime.timezone.utc).isoformat()
        log = os.path.join(self._td.name, 'a1.jsonl')
        cmds = [f'rg -n "fooBar{i}" src/app' for i in range(4)] + ['cat /x/scratchpad/y']
        write(log, '\n'.join(json.dumps({'type': 'assistant', 'timestamp': now, 'message': {'content': [
            {'type': 'tool_use', 'name': 'Bash', 'input': {'command': c}}]}}) for c in cmds) + '\n')
        done = os.path.join(self._td.name, 'a2.jsonl')
        write(done, json.dumps({'type': 'assistant', 'timestamp': now, 'message': {'content': [{'type': 'tool_use', 'name': 'SubagentHandback', 'input': {}}]}}) + '\n')
        for aid, p in (('a1', log), ('a2', done)):
            runlib.append_registry(self.R.active_agents, {'id': aid, 'unit': 'S9', 'harness': 'claude', 'model': 'opus', 'effort': 'high',
                                                          'worktree': '', 'log': p, 'launched': now, 'report': ''})
        runlib.append_registry(self.R.agents_history, {'id': 'a0', 'unit': 'S8', 'harness': 'claude', 'model': 'opus', 'effort': 'high', 'worktree': '',
                                                       'log': '', 'launched': now, 'report': '', 'ended': now, 'status': 'handoff'}, runlib.HISTORY_COLUMNS)
        res = self.py('agent-efficiency.py')
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn(f'finished: S8 a0 handoff {now}\n', res.stdout)
        lines = [l for l in runlib.split_lines(res.stdout.strip()) if not l.startswith('finished: ')]
        self.assertTrue(lines[0].startswith('S9: running 1 steps, 5 cmds'), lines[0])
        self.assertIn('tsrefs 0/rg-sym 4', lines[0]); self.assertNotIn('S9 a2', res.stdout)
        self.assertIn('NUDGE S9 a1: use node scripts/dev/tsrefs.mjs', lines[1])
        self.assertIn(f'keep temp files in {self.R.task("S9", "tmp")}/', lines[1])
        self.assertTrue(os.path.isfile(self.R.nudge_state))
        self.assertEqual(self.py('agent-efficiency.py').stdout.strip().count('NUDGE'), 0)   # no new slips since the last nudge

    def test_agent_efficiency_nudges_results_over_8kb_and_context_over_200k(self):
        now = datetime.datetime.now(datetime.timezone.utc).isoformat()
        log = os.path.join(self._td.name, 'b1.jsonl')
        recs = [{'type': 'assistant', 'timestamp': now, 'message': {'usage': {'input_tokens': 250000}, 'content': [
                    {'type': 'tool_use', 'id': f't{i}', 'name': 'Bash', 'input': {'command': 'git log -p'}} for i in range(3)]}},
                {'type': 'user', 'message': {'content': [{'type': 'tool_result', 'tool_use_id': f't{i}', 'content': 'x' * 9000} for i in range(3)]}}]
        write(log, '\n'.join(json.dumps(r) for r in recs) + '\n')
        runlib.append_registry(self.R.active_agents, {'id': 'b1', 'unit': 'S7', 'harness': 'claude', 'model': 'opus', 'effort': 'high',
                                                      'worktree': '', 'log': log, 'launched': now, 'report': ''})
        res = self.py('agent-efficiency.py')
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn('3 results over 8 KB (total 3)', res.stdout)
        self.assertIn('NUDGE S7 b1: cap output at ~6 KB: head -c 6000, cut, --stat or a line range (3 results over 8 KB, last: Bash: git log -p)', res.stdout)
        self.assertIn('past the 200K backstop', res.stdout)
        self.assertEqual(self.py('agent-efficiency.py').stdout.count('NUDGE'), 0)

    def test_agent_efficiency_stays_quiet_for_two_results_over_8kb(self):
        now = datetime.datetime.now(datetime.timezone.utc).isoformat()
        log = os.path.join(self._td.name, 'b2.jsonl')
        recs = [{'type': 'assistant', 'timestamp': now, 'message': {'usage': {'input_tokens': 1000}, 'content': [
                    {'type': 'tool_use', 'id': f't{i}', 'name': 'Bash', 'input': {'command': 'git log -p'}} for i in range(2)]}},
                {'type': 'user', 'message': {'content': [{'type': 'tool_result', 'tool_use_id': f't{i}', 'content': 'x' * 9000} for i in range(2)]}}]
        write(log, '\n'.join(json.dumps(r) for r in recs) + '\n')
        runlib.append_registry(self.R.active_agents, {'id': 'b2', 'unit': 'S6', 'harness': 'claude', 'model': 'opus', 'effort': 'high',
                                                      'worktree': '', 'log': log, 'launched': now, 'report': ''})
        res = self.py('agent-efficiency.py')
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn('2 results over 8 KB (total 2)', res.stdout)
        self.assertEqual(res.stdout.count('NUDGE'), 0)

    def test_overlap_check_names_the_branch_touching_the_task_files(self):
        write(self.R.task('S9', 'item.md'), '# S9\nfix src/app/chatDelete.ts\n')
        write(self.R.gate_commits, '# none\n'); write(self.R.plan_compact, testfixture.PLAN); write(self.R.ledger, '')
        wt = os.path.join(self._td.name, 'slot-a')
        git(self.repo, 'worktree', 'add', '-q', '-b', 'side/s8', wt, 'fix/review-findings')
        write(os.path.join(wt, 'src/app/chatDelete.ts'), 'export const chatDelete = 2\n')
        git(wt, 'commit', '-q', '-am', 'fix: s8 touches chat delete')
        res = self.py('overlap-check.py', 'S9', '20')
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn('S9: OVERLAP with side/s8 (1: src/app/chatDelete.ts)', res.stdout)
        self.assertIn('20: no files named in its spec/plan/ledger; check by hand', res.stdout)

    def test_overlap_check_ignores_a_branch_whose_subjects_already_landed(self):
        write(self.R.task('S9', 'item.md'), '# S9\nfix src/app/chatDelete.ts\n')
        write(self.R.gate_commits, '# none\n'); write(self.R.plan_compact, testfixture.PLAN); write(self.R.ledger, '')
        wt = os.path.join(self._td.name, 'slot-landed')
        git(self.repo, 'worktree', 'add', '-q', '-b', 'side/landed', wt, 'fix/review-findings')
        write(os.path.join(wt, 'src/app/chatDelete.ts'), 'export const chatDelete = 2\n')
        git(wt, 'commit', '-q', '-am', 'fix: chat delete already on the base')
        write(os.path.join(self.repo, 'src/app/chatDelete.ts'), 'export const chatDelete = 9\n')
        git(self.repo, 'add', 'src/app/chatDelete.ts')
        git(self.repo, 'commit', '-q', '-m', 'fix: chat delete already on the base')
        git(os.path.join(self.run, 'tools'), 'checkout', '-q', '--detach', 'fix/review-findings')
        res = self.py('overlap-check.py', 'S9')
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn('S9: CLEAR', res.stdout)
        self.assertNotIn('side/landed', res.stdout)

    def _agent(self, aid, unit, log='', now=None):
        runlib.append_registry(self.R.active_agents, {'id': aid, 'unit': unit, 'harness': 'claude', 'model': 'opus', 'effort': 'high', 'worktree': '',
                                                      'log': log, 'launched': now or '', 'report': ''})

    def _units(self, *rows):
        write(self.R.units, '# id\tdone_trailer\titem\tdepends\ttitle\tdescription\tshape\n' + ''.join('\t'.join((r[0], r[0], r[0], '', 't', 'd') + r[1:]) + '\n' for r in rows))

    def test_overlap_check_allows_one_wide_unit_and_only_file_disjoint_narrow_ones_beside_it(self):
        self._units(('W1', 'wide'), ('W2', 'wide'), ('N1', 'narrow'), ('N2', ''), ('N3',))
        write(self.R.gate_commits, '# none\n'); write(self.R.plan_compact, testfixture.PLAN); write(self.R.ledger, '')
        write(self.R.task('W1', 'item.md'), '# W1\n## Files\n- src/app/a.ts\n- src/app/b.ts\n## Other\nsrc/app/zzz.ts\n')
        write(self.R.task('W2', 'item.md'), '# W2\n## Files\nsrc/app/c.ts\n')
        write(self.R.task('N1', 'item.md'), 'touch src/app/b.ts\n'); write(self.R.task('N2', 'item.md'), 'touch src/app/d.ts\n')
        write(self.R.task('N3', 'item.md'), 'touch src/app/c.ts\n')
        self._agent('a1', 'W1')
        res = self.py('overlap-check.py', 'W2')
        self.assertEqual(res.returncode, 3); self.assertIn('W2: REFUSED, wide unit W1 is running (one wide unit at a time)', res.stdout)
        res = self.py('overlap-check.py', 'N1')
        self.assertEqual(res.returncode, 3); self.assertIn('N1: REFUSED, narrow N1 shares files with wide W1: src/app/b.ts', res.stdout)
        res = self.py('overlap-check.py', 'N2', 'N3')
        self.assertEqual(res.returncode, 0, res.stdout); self.assertIn('N2: CLEAR', res.stdout)
        self.assertNotIn('src/app/zzz.ts', self.py('overlap-check.py', 'N1').stdout)   # only the Files section counts
        runlib.write_atomic(self.R.active_agents, '')
        self._agent('a2', 'N1')
        res = self.py('overlap-check.py', 'W1')   # a wide unit starting beside a running narrow one is held to the same rule
        self.assertEqual(res.returncode, 3); self.assertIn('W1: REFUSED, narrow N1 shares files with wide W1', res.stdout)

    def test_codemap_and_plan_slice_read_the_run_plan(self):
        write(self.R.plan_compact, testfixture.PLAN); write(self.R.plan_reference, 'reference\n')
        res = self.py('plan-slice.py', self.R.plan_compact, '19')
        self.assertEqual(res.returncode, 0, res.stderr)
        slice_path = res.stdout.split()[0]
        self.assertEqual(os.path.dirname(slice_path), self.R.slices)
        self.assertTrue(os.path.basename(slice_path).startswith('seg-'))
        text = open(slice_path, encoding='utf-8').read()
        self.assertIn(f'The full plan is {self.R.plan_compact}', text)
        out = os.path.join(self._td.name, 'map.md')
        res = self.py('codemap.py', '19', slice_path, self.repo, out, '4096')
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn('src/app/chatDelete.ts', open(out, encoding='utf-8').read())

    def test_a_brief_for_a_part_names_its_own_scope_and_a_side_batch_carries_its_item_md(self):
        write(self.R.plan_compact, testfixture.PLAN); write(self.R.plan_reference, 'reference\n'); write(self.R.task_rules, 'RULES\n')
        write(self.R.plan_items, '19\tfull\n20\tfast\n'); write(self.R.grandfathered, '')
        write(self.R.units, '# id\tdone_trailer\titem\tdepends\ttitle\tdescription\n' + ''.join('\t'.join(r) + '\n' for r in [
            ('19', '19', '19', '', 'chat delete', 'removes attachments'), ('20', '20', '20', '', 'tabs', 'keep their order'),
            ('20a', '20a', '20', '', 'tabs part a', 'order on reload'), ('20b', '20', '20', '20a', 'tabs part b', 'order across windows'),
            ('S9', 'S9', 'S9', '', 'refused save', 'a save the vault refused'), ('S9b', 'S9', 'S9', '', 'refused save b', 'the retry', 'wide')]))
        write(self.R.task('S9b', 'item.md'), '# S9b\nretry the refused save in src/app/chatDelete.ts\n')
        brief = lambda uid: (self.assertEqual(run([sys.executable, script('claude-brief.py'), uid], env=self.env).returncode, 0), open(self.R.task(uid, 'brief.md'), encoding='utf-8').read())[1]
        b = brief('20a')
        self.assertIn('Your part is 20a: tabs part a. order on reload\n', b)
        self.assertIn('The other parts of 20 are: 20b: tabs part b. order across windows. Do not do their scope.', b)
        self.assertNotIn('Your part is 20b', b); self.assertIn('PLAN SLICE for item 20: ', ' '.join(b.split()))  # fold wraps a long Windows path after the colon
        self.assertNotIn('WIDE unit', b)
        b = brief('S9b')
        self.assertIn('YOUR UNIT: side batch S9b: refused save b. the retry\n', b)
        self.assertIn('retry the refused save in src/app/chatDelete.ts', b); self.assertNotIn('PLAN SLICE', b)
        self.assertIn('This is a WIDE unit: mechanical repetition goes in a script (rules/task-rules.md), land in short steps, and list your file set first.', ' '.join(b.split()))  # the brief folds long lines (WF-BRIEF)
        self.assertIn('src/app/chatDelete.ts', open(self.R.task('S9b', 'codemap.md'), encoding='utf-8').read())
        res = self.py('plan-slice.py', self.R.plan_compact, '20b')
        self.assertEqual(res.returncode, 0, res.stderr); self.assertIn('>>20. [model: fast]', open(res.stdout.split()[0], encoding='utf-8').read())
        res = self.py('plan-slice.py', self.R.plan_compact, 'S9b')
        self.assertEqual(res.returncode, 1); self.assertIn('S9b is a side batch: its spec is', res.stderr)
        res = run([sys.executable, script('claude-brief.py'), 'S77'], env=self.env)
        self.assertEqual(res.returncode, 2); self.assertIn('S77 is not declared', res.stderr)

    def test_unit_add_appends_a_checked_row_and_refuses_a_bad_one(self):
        head = '# id\tdone_trailer\titem\tdepends\ttitle\tdescription\n35\t35\t35\t\tsearch\tsearch is correct\n'
        write(self.R.units, head)
        add = lambda *a: self.py('unit.py', 'add', *a)
        res = add('35w', '--item', '35', '--depends', '35', '--title', 'wide part', '--description', 'rename', '--shape', 'wide')
        self.assertEqual(res.returncode, 0, res.stderr); self.assertTrue(open(self.R.units, encoding='utf-8').read().rstrip('\n').endswith('rename\twide'))
        self.assertEqual(runlib.parse_units(self.R.units)[0]['35w'].shape, 'wide'); self.assertEqual(runlib.parse_units(self.R.units)[0]['35'].shape, 'narrow')
        res = add('35x', '--item', '35', '--depends', '35', '--title', 't', '--description', 'd', '--shape', 'huge')
        self.assertNotEqual(res.returncode, 0)
        res = add('35b', '--item', '35', '--depends', '35', '--title', 'search part b', '--description', 'SQ1 and SQ2')
        self.assertEqual(res.returncode, 0, res.stderr)
        res = add('S18e', '--item', 'S18e', '--depends', '35b, 35', '--title', 'finish S18', '--description', 'Mac backups', '--done-trailer', 'S18')
        self.assertEqual(res.returncode, 0, res.stderr)
        good = head + '35w\t35w\t35\t35\twide part\trename\twide\n35b\t35b\t35\t35\tsearch part b\tSQ1 and SQ2\tnarrow\nS18e\tS18\tS18e\t35b,35\tfinish S18\tMac backups\tnarrow\n'
        self.assertEqual(open(self.R.units, encoding='utf-8').read(), good)
        for args, why in [(('35c', '--item', '36'), '35c is a part of 36, which is not declared'),
                          (('35b', '--item', '35'), '35b is declared twice'),
                          (('35c', '--item', '35', '--depends', '35z'), '35c depends on 35z, which is not a declared unit'),
                          (('35c', '--item', '35', '--depends', 'batch/m4'), '35c depends on batch/m4: the batch/mN dependency form is gone'),
                          (('35c', '--item', '35', '--description', ''), 'has an empty id')]:
            full = list(args) + [x for k, v in (('--depends', ''), ('--title', 't'), ('--description', 'd')) if k not in args for x in (k, v)]
            res = add(*full)
            self.assertEqual(res.returncode, 2, (args, res.stdout)); self.assertIn(why, res.stderr)
            self.assertEqual(open(self.R.units, encoding='utf-8').read(), good)

    def slot(self, name, files=None, msg=None):
        """a worktree on side/<name> off BASE with one commit of `files`, as an agent's slot"""
        wt = os.path.join(self._td.name, 'slot-' + name)
        git(self.repo, 'worktree', 'add', '-q', '-b', f'side/{name}', wt, 'fix/review-findings')
        for f, t in (files or {f'src/app/{name}.ts': f'export const {name} = 1\n'}).items(): write(os.path.join(wt, f), t)
        git(wt, 'add', '-A'); git(wt, 'commit', '-q', '-m', msg or f'fix: {name}')
        return wt

    def land_in(self, land, wt, check=None, verify=(0, ''), **kw):
        """land.main in `wt`; returns (rc, stdout, stderr, files the re-check saw or None)"""
        env = dict(GIT_ENV, POUTINE_RUN_DIR=self.run, POUTINE_REPO=self.repo)
        out, err, seen = io.StringIO(), io.StringIO(), []
        def fake(w, files): seen.append(list(files)); return check(w, files) if callable(check) else check or (0, '')
        with mock.patch.dict(os.environ, env), contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            rc = land.main(kw.pop('args', []), now=datetime.datetime(2026, 11, 2, 9, 0), install=lambda d: self.installs.append(d) or 0, check=fake, cwd=wt, verify=lambda w, tip, base: verify)
        return rc, out.getvalue(), err.getvalue(), seen

    def init_run_repo(self):
        git(self.run, 'init', '-q'); write(self.R.p('state', 'merge-history.txt'), 'old line\n'); write(self.R.p('.gitignore'), 'tools/\n')
        git(self.run, 'add', '-A'); git(self.run, 'commit', '-q', '-m', 'run: init'); self.installs = []

    def test_land_fast_forwards_the_main_checkout_and_tools_after_a_rebase_and_a_re_check_and_never_pushes(self):
        land = load_script('land.py'); R = self.R; self.init_run_repo()
        wt = self.slot('a')
        rc, out, err, seen = self.land_in(land, wt)                      # the base has not moved and the last touch is a commit: no re-check
        self.assertEqual((rc, seen), (0, []), err)
        tip = git(wt, 'rev-parse', 'HEAD').strip()
        self.assertEqual(git(self.repo, 'rev-parse', 'fix/review-findings').strip(), tip)
        self.assertEqual(git(R.tools, 'rev-parse', 'HEAD').strip(), tip)
        self.assertEqual(open(R.p('state', 'merge-history.txt'), encoding='utf-8').read(), f'old line\n{tip[:9]} side/a landed 2026-11-02 09:00\n')
        self.assertEqual(git(self.run, 'log', '-1', '--format=%s').strip(), f'land side/a at {tip[:9]}')
        self.assertNotRegex(open(script('land.py'), encoding='utf-8').read(), r"'push'")
        wt2 = self.slot('b', {'src/app/b.ts': 'export const b = 1\n', 'package-lock.json': '{}\n'})
        write(os.path.join(self.repo, 'src/app/other.ts'), 'x\n'); git(self.repo, 'add', '-A'); git(self.repo, 'commit', '-q', '-m', 'fix: moved on')
        git(wt2, 'checkout', '-q', 'side/b')                             # b was cut before the base moved: it rebases, then re-checks only its own files
        git(self.repo, 'reset', '-q', '--hard')
        rc, out, err, seen = self.land_in(land, wt2)
        self.assertEqual(rc, 0, err); self.assertEqual(seen, [['package-lock.json', 'src/app/b.ts']])
        self.assertEqual(git(self.repo, 'rev-parse', 'fix/review-findings').strip(), git(wt2, 'rev-parse', 'HEAD').strip())
        self.assertEqual(runlib.split_lines(git(self.repo, 'log', '--format=%s', '-3').strip()), ['fix: b', 'fix: moved on', 'fix: a'])
        self.assertEqual(self.installs, [R.tools])                       # package-lock.json changed
        self.assertNotIn('push', out)

    def test_land_asks_the_landing_system_or_the_systems_state_land_platforms_names(self):
        land = load_script('land.py'); self.init_run_repo()
        for host in ('darwin', 'linux', 'win32'):                         # no ruling: only the system that lands
            with mock.patch.object(land.sys, 'platform', host): self.assertEqual(land.land_platforms(self.R), [host])
        with mock.patch.object(land.sys, 'platform', 'freebsd'): self.assertIsNone(land.land_platforms(self.R))
        write(self.R.p('state', 'land-platforms'), 'darwin\n')
        self.assertEqual(land.land_platforms(self.R), ['darwin'])
        calls = []
        with mock.patch.object(land.subprocess, 'run', lambda argv, **kw: calls.append(argv) or mock.Mock(returncode=0, stdout='', stderr='')), \
             mock.patch.dict(os.environ, dict(POUTINE_RUN_DIR=self.run)):
            land.platforms_verified(self.repo, 'tip', 'base')
        self.assertEqual(calls[-1][-2:], ['--platforms', 'darwin'])

    def test_land_waits_until_every_system_has_passed_the_tree(self):
        land = load_script('land.py'); self.init_run_repo()
        wt = self.slot('v'); base = git(self.repo, 'rev-parse', 'fix/review-findings').strip()
        rc, _, err, _ = self.land_in(land, wt, verify=(1, 'Windows still owes 1: electron'))
        self.assertEqual(rc, 12, err); self.assertIn('Windows still owes 1: electron', err)
        self.assertEqual((git(self.repo, 'rev-parse', 'fix/review-findings').strip(), self.installs), (base, []))
        rc, _, err, _ = self.land_in(land, wt)                           # the same tree, now recorded everywhere
        self.assertEqual(rc, 0, err)
        self.assertEqual(git(self.repo, 'rev-parse', 'fix/review-findings').strip(), git(wt, 'rev-parse', 'HEAD').strip())

    def test_land_stops_on_a_rebase_conflict_a_failed_re_check_and_a_branch_the_gate_did_not_last_see(self):
        land = load_script('land.py'); self.init_run_repo()
        wt = self.slot('c', {'src/app/chatDelete.ts': 'export const chatDelete = 2\n'})
        write(os.path.join(self.repo, 'src/app/chatDelete.ts'), 'export const chatDelete = 3\n'); git(self.repo, 'commit', '-qam', 'fix: same file')
        base = git(self.repo, 'rev-parse', 'HEAD').strip(); mine = git(wt, 'rev-parse', 'HEAD').strip()
        rc, _, err, seen = self.land_in(land, wt)
        self.assertEqual(rc, 6); self.assertIn('git rebase fix/review-findings', err)
        self.assertEqual((git(wt, 'rev-parse', 'HEAD').strip(), git(wt, 'status', '--porcelain').strip()), (mine, ''))   # aborted, branch as it was
        wt = self.slot('d')                                              # cut from the new base: lands clean
        git(self.repo, 'commit', '-q', '--allow-empty', '-m', 'fix: again'); git(self.repo, 'reset', '-q', '--hard')
        rc, _, err, seen = self.land_in(land, wt, check=(1, 'tsc: boom'))   # the base moved: rebase, then the re-check fails
        self.assertEqual(rc, 7); self.assertIn('tsc: boom', err); self.assertIn('gate-why', err)
        self.assertNotEqual(git(self.repo, 'rev-parse', 'fix/review-findings').strip(), git(wt, 'rev-parse', 'HEAD').strip())
        rc, _, err, seen = self.land_in(land, wt, check=(1, 'tsc: boom'))   # the rebase is the newest reflog entry: checked again though nothing moved
        self.assertEqual((rc, len(seen)), (7, 1))
        rc, _, err, seen = self.land_in(land, wt)
        self.assertEqual((rc, len(seen)), (0, 1), err)

    def test_land_refuses_a_dirty_tree_a_wrong_branch_nothing_to_land_a_busy_lock_and_a_main_checkout_off_base(self):
        land = load_script('land.py'); R = self.R; self.init_run_repo()
        wt = self.slot('e'); write(os.path.join(wt, 'x.txt'), 'x\n')
        rc, _, err, _ = self.land_in(land, wt); self.assertEqual(rc, 4); self.assertIn('x.txt', err)
        os.remove(os.path.join(wt, 'x.txt'))
        rc, _, err, _ = self.land_in(land, self.repo); self.assertEqual(rc, 4)    # fix/review-findings itself is not landable
        empty = os.path.join(self._td.name, 'slot-empty'); git(self.repo, 'worktree', 'add', '-q', '-b', 'side/empty', empty, 'fix/review-findings')
        rc, _, err, _ = self.land_in(land, empty); self.assertEqual(rc, 5)
        os.makedirs(R.p('state'), exist_ok=True)
        held = runlib.try_lock(R.p('state', 'land.lock'))
        self.assertIsNotNone(held)
        try:
            rc, _, err, _ = self.land_in(land, wt, args=['--lock-wait', '0']); self.assertEqual(rc, 10)
        finally:
            held.close()
        base = git(self.repo, 'rev-parse', 'HEAD').strip()
        w2 = self.slot('f', {'src/app/chatDelete.ts': 'export const chatDelete = 2\n'})
        write(os.path.join(R.tools, 'src/app/chatDelete.ts'), 'export const chatDelete = 7\n')     # a tracked edit unlike the landing's
        rc, _, err, _ = self.land_in(land, w2); self.assertEqual(rc, 8); self.assertIn('src/app/chatDelete.ts', err)
        self.assertEqual(git(self.repo, 'rev-parse', 'HEAD').strip(), base)                           # refused before anything moved
        git(R.tools, 'checkout', '-q', '--', 'src/app/chatDelete.ts')
        git(self.repo, 'checkout', '-q', '--detach')
        rc, _, err, _ = self.land_in(land, wt); self.assertEqual(rc, 11); self.assertIn('not fix/review-findings', err)
        git(self.repo, 'checkout', '-q', 'fix/review-findings')
        self.assertEqual(git(self.repo, 'rev-parse', 'HEAD').strip(), base)
        rc, _, err, _ = self.land_in(land, wt); self.assertEqual(rc, 0, err)

    def test_land_goes_round_again_when_the_tip_moves_while_it_waits_for_the_lock(self):
        land = load_script('land.py'); R = self.R; self.init_run_repo()
        wt = self.slot('g'); self.installs = []
        os.makedirs(R.p('state'), exist_ok=True)
        held = runlib.try_lock(R.p('state', 'land.lock')); self.assertIsNotNone(held)
        seen = []
        def sleep(_):                                        # another landing finishes: the tip moves, the lock frees
            write(os.path.join(self.repo, 'src/app/other.ts'), 'x\n'); git(self.repo, 'add', '-A'); git(self.repo, 'commit', '-q', '-m', 'fix: landed first')
            held.close()
        with mock.patch.dict(os.environ, dict(GIT_ENV, POUTINE_RUN_DIR=self.run)):
            branch, tip, _ = land.land(R, self.repo, wt, check=lambda w, f: seen.append(f) or (0, ''), install=lambda d: 0, lock_wait=5, sleep=sleep, verify=lambda w, t, b: (0, ''))
        self.assertEqual(runlib.split_lines(git(self.repo, 'log', '--format=%s', '-2').strip()), ['fix: g', 'fix: landed first'])
        self.assertEqual(seen, [['src/app/g.ts']])           # the rebase after the wait is re-checked

    def test_land_lands_stacked_work_once_in_either_order(self):
        land = load_script('land.py'); self.init_run_repo()
        a = self.slot('s1'); b = os.path.join(self._td.name, 'slot-s2')
        git(self.repo, 'worktree', 'add', '-q', '-b', 'side/s2', b, 'side/s1'); write(os.path.join(b, 'src/app/s2.ts'), 's2\n')
        git(b, 'add', '-A'); git(b, 'commit', '-q', '-m', 'fix: s2')
        self.assertEqual(self.land_in(land, a)[0], 0)
        rc, _, err, seen = self.land_in(land, b); self.assertEqual((rc, seen), (0, []), err)    # s1's commit is on the base already: nothing to rebase
        self.assertEqual(runlib.split_lines(git(self.repo, 'log', '--format=%s', '-3').strip()), ['fix: s2', 'fix: s1', 'init: fixture'])

    def queued(self, land, names, files=None):
        """slots for `names`, all cut from the same base, with every one but the last already in the landing queue; returns (last slot, {name: request id}), the last is the caller"""
        wts = {n: self.slot(n, (files or {}).get(n)) for n in names}
        ids = {n: land.enqueue(self.R, wts[n], f'side/{n}', '') for n in names[:-1]}
        return wts[names[-1]], ids

    def test_land_keeps_two_requests_queued_in_one_clock_step_and_drops_only_a_dead_callers(self):
        land = load_script('land.py'); self.init_run_repo()
        with mock.patch.object(land.time, 'time_ns', lambda: 5):
            ids = [land.enqueue(self.R, '/wt', f'side/{n}', '') for n in 'ab']
        self.assertEqual([r['id'] for r in land.pending(self.R)], ids)
        with mock.patch.object(land.heavy_run, 'alive', lambda pid: False), mock.patch.object(land.os, 'kill', side_effect=AssertionError('signalled a process')):
            self.assertEqual(land.pending(self.R), [])
        self.assertEqual(os.listdir(land.queue_dir(self.R)), [])

    def test_land_lands_three_queued_branches_with_one_re_check_and_a_history_line_each(self):
        land = load_script('land.py'); R = self.R; self.init_run_repo()
        c, ids = self.queued(land, ['a', 'b', 'c'])
        rc, _, err, seen = self.land_in(land, c)
        self.assertEqual(rc, 0, err); self.assertEqual(seen, [['src/app/b.ts', 'src/app/c.ts']])   # a is the commit gate's tree; b and c are rebased: one re-check
        self.assertEqual(runlib.split_lines(git(self.repo, 'log', '--format=%s', '-4').strip()), ['fix: c', 'fix: b', 'fix: a', 'init: fixture'])
        self.assertEqual([land.read_result(R, i)['code'] for i in ids.values()], [0, 0])
        self.assertEqual([l.split()[1] for l in open(R.p('state', 'merge-history.txt'), encoding='utf-8').read().splitlines()[1:]], ['side/a', 'side/b', 'side/c'])
        self.assertEqual(git(R.tools, 'rev-parse', 'HEAD').strip(), git(self.repo, 'rev-parse', 'fix/review-findings').strip())
        self.assertEqual(os.listdir(land.queue_dir(R)), [])

    def test_land_isolates_a_failing_middle_branch_by_bisection_and_lands_the_rest(self):
        land = load_script('land.py'); R = self.R; self.init_run_repo()
        c, ids = self.queued(land, ['a', 'b', 'c'])
        has_b = lambda w, files: (1, 'tsc: b') if os.path.exists(os.path.join(w, 'src/app/b.ts')) else (0, '')
        rc, _, err, seen = self.land_in(land, c, check=has_b)
        self.assertEqual(rc, 0, err)                                        # c, the caller's own, lands after b is dropped
        self.assertEqual(land.read_result(R, ids['b'])['code'], 7); self.assertIn('gate-why', land.read_result(R, ids['b'])['message'])
        self.assertEqual(land.read_result(R, ids['a'])['code'], 0)
        self.assertEqual(runlib.split_lines(git(self.repo, 'log', '--format=%s', '-3').strip()), ['fix: c', 'fix: a', 'init: fixture'])
        bc = ['src/app/b.ts', 'src/app/c.ts']
        self.assertEqual(seen, [bc, bc, ['src/app/b.ts'], ['src/app/c.ts']])   # the stack; a (nothing to check) lands; the rest; b alone fails; c restacked

    def test_land_merges_the_gate_passes_of_the_stacked_worktrees_into_the_one_that_is_checked(self):
        land = load_script('land.py'); self.init_run_repo()
        tool = {'scripts/dev/merge-gate-passes.mjs': '//\n'}
        c, ids = self.queued(land, ['a', 'b', 'c'], {'c': tool})
        calls, real = [], subprocess.run
        def spy(cmd, *a, **k):
            if cmd[0] == 'node': calls.append(cmd); return subprocess.CompletedProcess(cmd, 0, '2\n', '')
            return real(cmd, *a, **k)
        with mock.patch.object(land.subprocess, 'run', spy): rc, _, err, seen = self.land_in(land, c)
        self.assertEqual(rc, 0, err); self.assertEqual(len(calls), 1)
        slot = lambda n: os.path.join(self._td.name, 'slot-' + n)
        want = ['node', os.path.join(slot('c'), 'scripts', 'dev', 'merge-gate-passes.mjs'), '--into', os.path.join(slot('c'), land.PASSES), os.path.join(slot('a'), land.PASSES), os.path.join(slot('b'), land.PASSES)]
        self.assertEqual(calls[0], want)

    def test_land_drops_a_conflicting_branch_with_exit_6_and_lands_the_rest(self):
        land = load_script('land.py'); R = self.R; self.init_run_repo()
        c, ids = self.queued(land, ['a', 'b', 'c'], {'a': {'src/app/x.ts': '1\n'}, 'b': {'src/app/x.ts': '2\n'}})
        rc, _, err, seen = self.land_in(land, c)
        self.assertEqual(rc, 0, err); self.assertEqual(seen, [['src/app/c.ts']])
        self.assertEqual((land.read_result(R, ids['a'])['code'], land.read_result(R, ids['b'])['code']), (0, 6))
        self.assertIn('conflicts', land.read_result(R, ids['b'])['message'])
        self.assertEqual(runlib.split_lines(git(self.repo, 'log', '--format=%s', '-3').strip()), ['fix: c', 'fix: a', 'init: fixture'])
        self.assertEqual(git(os.path.join(self._td.name, 'slot-b'), 'status', '--porcelain').strip(), '')   # the dropped branch's worktree is left clean

    def test_prepare_reinstalls_only_when_the_lock_hash_is_missing_or_differs(self):
        launch = load_script('launch.py'); wt = os.path.join(self._td.name, 'slot'); calls = []
        write(os.path.join(wt, 'package-lock.json'), '{"a":1}\n')
        def install(w, log): calls.append(w); os.makedirs(os.path.join(w, 'node_modules'), exist_ok=True); return 0
        def go(fn=install):
            out = io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
                return launch.prepare(wt, fn), out.getvalue().strip()
        self.assertEqual(go(), (0, 'prepare: reinstalled'))                    # no node_modules, no hash
        self.assertEqual(go(), (0, 'prepare: up to date'))                     # fresh
        write(os.path.join(wt, 'package-lock.json'), '{"a":2}\n')
        self.assertEqual(go(), (0, 'prepare: reinstalled'))                    # stale: the lock changed
        os.remove(os.path.join(wt, 'node_modules', '.cache', 'poutine-lock-hash'))
        self.assertEqual(go(), (0, 'prepare: reinstalled'))                    # node_modules without a hash
        self.assertEqual(len(calls), 3)
        write(os.path.join(wt, 'package-lock.json'), '{"a":3}\n')
        self.assertEqual(go(lambda w, log: 7)[0], 1)                           # a failed install writes no hash
        self.assertTrue(launch.lock_is_stale(wt))

    def test_every_status_change_rebuilds_the_page_and_a_failed_rebuild_never_fails_the_caller(self):
        launch, unit, land = load_script('launch.py'), load_script('unit.py'), load_script('land.py'); R = self.R
        write(R.units, '# id\tdone_trailer\titem\tdepends\ttitle\tdescription\n')
        runlib.write_lock(R, 'claude', 'c1')
        env = dict(GIT_ENV, POUTINE_RUN_DIR=self.run, POUTINE_REPO=self.repo, POUTINE_COORDINATOR='claude:c1')
        def call(fn, *a, **k):
            out, err = io.StringIO(), io.StringIO()
            with mock.patch.dict(os.environ, env), contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                return fn(*a, **k), err.getvalue()
        spy = mock.Mock(return_value=True)
        with mock.patch.object(runlib, 'rebuild_status_page', spy):
            call(unit.add, R, 'S9', 'S9', '', 'refused save', 'a save the vault refused')
            args = ['--as', 'claude:c1', '--id', 'a1']
            call(launch.main, ['after', *args, '--unit', 'S9', '--harness', 'claude', '--model', 'opus', '--effort', 'high',
                               '--worktree', self.run, '--log', '/x/a1.jsonl'])
            call(launch.main, ['done', *args])
            wt = self.slot('m1')
            git(self.run, 'init', '-q'); write(R.p('state', 'merge-history.txt'), ''); write(R.p('.gitignore'), 'tools/\n')
            git(self.run, 'add', '-A'); git(self.run, 'commit', '-q', '-m', 'run: init')
            call(land.land, R, self.repo, wt, install=lambda d: 0, check=lambda w, f: (0, ''), verify=lambda w, t, b: (0, ''))
        self.assertEqual(spy.call_count, 4, spy.call_args_list)           # unit add, launch after, launch done, land
        self.assertTrue(all(c.args[0].root == R.root for c in spy.call_args_list))
        # the real rebuild: a failing one prints one line to stderr and returns False; the caller's own result stands
        write(R.units, '# id\tdone_trailer\titem\tdepends\ttitle\tdescription\n')
        line, err = call(unit.add, R, 'S9', 'S9', '', 'refused save', 'a save the vault refused')
        self.assertEqual(line.split('\t')[0], 'S9')
        self.assertRegex(err, r'^status page not rebuilt: [^\n]+\n$')
        self.assertIn('S9\tS9', open(R.units, encoding='utf-8').read())

    def test_the_rebuild_writes_the_page_through_a_temp_file_and_a_rename(self):
        path = os.path.join(self._td.name, 'logs', 'status.html')
        runlib.write_atomic(path, 'old\n')
        real_replace = os.replace
        def broken(src, dst):
            self.assertNotEqual(src, path); self.assertEqual(open(path, encoding='utf-8').read(), 'old\n')    # readers see the old page until the rename
            raise OSError('disk gone')
        with mock.patch.object(os, 'replace', broken):
            with self.assertRaises(OSError): runlib.write_atomic(path, 'half a new pa')
        self.assertEqual(open(path, encoding='utf-8').read(), 'old\n'); self.assertEqual(os.listdir(os.path.dirname(path)), ['status.html'])
        seen = []
        def spying(src, dst): seen.append(src); real_replace(src, dst)
        with mock.patch.object(os, 'replace', spying): runlib.write_atomic(path, 'new\n')
        self.assertEqual(open(path, encoding='utf-8').read(), 'new\n'); self.assertIn(str(os.getpid()), seen[0])   # one temp name per process
        self.assertEqual(os.listdir(os.path.dirname(path)), ['status.html'])

    COMMANDS = ['plan-status.py', 'efficiency-loop.py', 'overlap-check.py', 'agent-efficiency.py', 'followups-collect.py', 'codemap.py',
                'plan-deps.py', 'plan-slice.py', 'insmerge.py', 'wordmerge.py', 'session-monitor.py', 'land.py', 'launch.py', 'tip-gate.py',
                'run-check.py', 'unit.py', 'claude-brief.py']

    def command(self, name, *args):
        return run([sys.executable, script(name), *args], env=self.env)

    def test_every_command_refuses_an_unknown_option_by_name_before_writing_anything_and_prints_help_on_request(self):
        before = sorted(os.listdir(self.run)); cwd = os.getcwd()
        for name in self.COMMANDS:
            for args in (('--bogus',), ('--bogus', 'x')):
                res = self.command(name, *args)
                self.assertNotEqual(res.returncode, 0, (name, args))
                self.assertIn('--bogus', res.stderr, (name, args))
            self.assertEqual(self.command(name, '--help').returncode, 0, name)
            self.assertEqual(self.command(name, '-h').returncode, 0, name)
        for name, step in (('launch.py', 'before'), ('unit.py', 'brief'), ('run-check.py', 'layout')):
            res = self.command(name, step, '--bogus')
            self.assertNotEqual(res.returncode, 0, name); self.assertIn('--bogus', res.stderr, name)
        self.assertEqual(sorted(os.listdir(self.run)), before)
        self.assertEqual(os.getcwd(), cwd)

    def test_a_path_positional_never_takes_a_value_starting_with_a_dash(self):
        for name, args in (('plan-status.py', ['-']), ('insmerge.py', ['-']), ('wordmerge.py', ['-']), ('plan-slice.py', ['-', '1']),
                           ('plan-deps.py', ['-', 'x', '1', '2']), ('codemap.py', ['1', '-', 'r', 'o']), ('run-check.py', ['paths', '-'])):
            res = self.command(name, *args)
            self.assertNotEqual(res.returncode, 0, name); self.assertIn('may not start with "-"', res.stderr, name)

    def test_plan_deps(self):
        plan = os.path.join(self._td.name, 'plan.txt'); tsv = os.path.join(self._td.name, 'items.tsv')
        write(plan, testfixture.PLAN.replace('REORDER v5', '  21. [model: fast] docs only\nREORDER v5')); write(tsv, '19\tfull\n20\tfast\n21\tfast\n')
        res = run([sys.executable, script('plan-deps.py'), plan, tsv, '20', '19'], env=self.env)
        self.assertEqual(res.returncode, 1); self.assertIn('dependent: item 20 text names item 19', res.stdout)
        res = run([sys.executable, script('plan-deps.py'), plan, tsv, '21', '19'], env=self.env)
        self.assertEqual(res.returncode, 0, res.stdout)

    def test_merge_helpers_resolve_diff3_hunks(self):
        f = os.path.join(self._td.name, 'doc.md')
        write(f, 'start\n<<<<<<< ours\nThe quick brown fox jumps\n||||||| base\nthe quick brown fox jumps\n=======\nthe quick brown fox leaps\n>>>>>>> theirs\nend\n')
        res = run([sys.executable, script('wordmerge.py'), f], env=self.env)
        self.assertIn('unresolved 0', res.stdout)
        self.assertEqual(open(f, encoding='utf-8').read(), 'start\nThe quick brown fox leaps\nend\n')
        write(f, '<<<<<<< ours\na\nb\nX\nc\n||||||| base\na\nb\nc\n=======\nY\na\nb\nc\n>>>>>>> theirs\n')
        res = run([sys.executable, script('insmerge.py'), f], env=self.env)
        self.assertEqual(res.stdout.strip(), 'ok')
        self.assertEqual(open(f, encoding='utf-8').read(), 'Y\na\nb\nX\nc\n')

    def test_dropped_units_show_as_dropped_and_no_tool_proposes_them(self):
        from test_plan_status import Fixture, U
        with tempfile.TemporaryDirectory() as td:
            fx = Fixture(td)
            fx.units([U('20'), U('106'), U('107'), U('108'), U('S9')])
            fx.commit('fix: S9', 'S9', 'S9')
            fx.write('plan/units-dropped.txt', '# dropped\n106\n108\nS9\n')   # S9 is done: its own status stands
            self.assertEqual(fx.status(), {'20': 'not started', '106': 'dropped', '107': 'not started', '108': 'dropped', 'S9': 'done'})
            rc, page, err = fx.run()
            self.assertEqual(rc, 0, err)
            self.assertIn('<p>1 done</p>', page)
            self.assertIn('<input type="checkbox" value="dropped" checked> dropped (2)', page)
            self.assertIn('<input type="checkbox" value="not started" checked> not started (2)', page)
            self.assertIn('<tr data-status="dropped"><td class="nw">106</td>', page)
            self.assertIn('tr[data-status="dropped"]{display:none}', page)
            loop = load_script('efficiency-loop.py')
            rows = ''.join(f'<tr data-status="not started"><td class="nw">{i}</td><td class="nw"></td></tr>\n' for i in ('106', '20'))
            with mock.patch.object(loop, 'PAUSED', os.path.join(fx.home, 'plan', 'paused.txt')):
                self.assertEqual(loop.next_not_started(rows), '20')      # a stale page still lists 106
                fx.write('plan/paused.txt', '20\tK holds it\n')
                self.assertIsNone(loop.next_not_started(rows))            # paused.txt still works beside it


if __name__ == '__main__':
    unittest.main()
