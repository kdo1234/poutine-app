"""Tests for plan-status.py: each builds a throwaway git repo, a layout-2 run dir and agent logs in a temp dir.
Run: python3 -m unittest discover -s scripts/run -p 'test_*.py'"""
from unittest import mock
import pathlib, urllib.parse, io, json, os, re, subprocess, tempfile, html, unittest, contextlib, datetime

import runlib
from testlib import load_script

ps = load_script('plan-status.py')

BASE = 'fix/review-findings'
OLD = '2026-10-20T10:00:00'
NOW = datetime.datetime(2026, 10, 25, 15, 0).timestamp()     # local time, like the page's
TIERS = {1: ['1.1', '13', '19', '20', '32', '34', '35', '38.1'], 2: ['40', '89'], 3: ['90', '104']}
ROW = re.compile(r'<tr data-status="([^"]+)"><td class="nw">(.*?)</td><td class="nw">(.*?)</td><td class="nw">(.*?)'
                 r'(?:<span class="t">(.*?)</span>)?</td><td>(.*?)</td><td>(.*?)</td></tr>\n', re.S)


class Fixture:
    def __init__(self, tmp):
        self.tmp = tmp
        self.repo = os.path.join(tmp, 'repo'); self.home = os.path.join(tmp, 'run'); self.logs = os.path.join(tmp, 'agent-logs')
        for d in (self.repo, self.home, self.logs): os.makedirs(d)
        self.write('LAYOUT', '2\n')
        self.now = NOW
        self.git('init', '-q', '-b', BASE)
        self.commit('init: empty')
        self.units([]); self.run_order([]); self.plan([]); self.compact(TIERS)

    def compact(self, tiers):
        """the compact plan: a THE ORDER header, then each tier's heading and item lines, then a REORDER note"""
        text = 'THE ORDER (THE ONLY ORDERING)\n'
        for t, ids in tiers.items():
            text += f'====\nTIER {t}: NAME\n====\n' + ''.join(f'  {i}. [model: full] item {i}\n' for i in ids) + '  -- PHASE END\n'
        self.write('plan/grokbot-plan-v4-compact.txt', text + 'REORDER v5 (note)\n  99. [model: full] not a tier item\n')

    def run_commit(self, msg, date):
        """commits the run dir as it is now to its own git (made on first use), dated `date`"""
        if not os.path.isdir(os.path.join(self.home, '.git')): self.git('init', '-q', repo=self.home)
        self.git('add', '-A', repo=self.home)
        self.git('commit', '-q', '--allow-empty', '-m', msg, env={'GIT_COMMITTER_DATE': date, 'GIT_AUTHOR_DATE': date}, repo=self.home)

    def git(self, *a, env=None, repo=None):
        e = dict(os.environ, GIT_AUTHOR_DATE=OLD, GIT_COMMITTER_DATE=OLD, GIT_AUTHOR_NAME='t', GIT_AUTHOR_EMAIL='t@t',
                 GIT_COMMITTER_NAME='t', GIT_COMMITTER_EMAIL='t@t'); e.update(env or {})
        r = subprocess.run(['git', '-C', repo or self.repo, *a], capture_output=True, text=True, env=e)
        if r.returncode: raise RuntimeError(r.stderr)
        return r.stdout

    def commit(self, subject, item=None, done=None, date=None):
        msg = subject + ('\n\n' if item or done else '')
        if item: msg += f'Plan-Item: {item}\n'
        if done: msg += f'Plan-Item-Done: {done}\n'
        env = {'GIT_COMMITTER_DATE': date, 'GIT_AUTHOR_DATE': date} if date else None
        self.git('commit', '-q', '--allow-empty', '-m', msg, env=env)
        return self.git('rev-parse', '--short', 'HEAD').strip()

    def branch(self, name, start=BASE): self.git('branch', name, start)
    def on(self, name):
        """context: commits go to branch `name`, then BASE is checked out again"""
        fx = self
        class C:
            def __enter__(s): fx.git('checkout', '-q', name)
            def __exit__(s, *a): fx.git('checkout', '-q', BASE)
        return C()

    def write(self, rel, text):
        p = os.path.join(self.home, rel); os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, 'w', encoding='utf-8') as fh: fh.write(text)
        return p

    def units(self, rows):
        """rows: (id, done, item, depends, title, description)"""
        self.write('plan/units.tsv', '# id\tdone_trailer\titem\tdepends\ttitle\tdescription\tshape\n' + ''.join('\t'.join(r) + '\n' for r in rows))
    def run_order(self, rows): self.write('plan/run-order.txt', '# order\n' + ''.join((r if '\t' in r else f'{r}\t\tnote') + '\n' for r in rows))
    def plan(self, ids): self.write('plan/plan-v4-items.tsv', ''.join(f'{i}\tfull\n' for i in ids))

    def agent(self, aid, unit, final=False, launched_min=120, registry='state/active-agents', log=True, harness_log=None):
        """a Claude Code transcript plus its registry row (launch.py writes state/active-agents; the cutover wrote the index)"""
        path = harness_log or os.path.join(self.logs, f'{aid}.jsonl')
        launched = datetime.datetime.fromtimestamp(self.now - launched_min * 60, datetime.timezone.utc).isoformat()
        rows = [{'type': 'user', 'agentId': aid, 'timestamp': launched, 'message': {'role': 'user', 'content': f'You are {unit}'}},
                {'type': 'assistant', 'agentId': aid, 'message': {'model': 'claude-opus-5-5', 'content': [{'type': 'tool_use', 'name': 'Bash', 'input': {}}]}}]
        if final:
            rows.append({'type': 'assistant', 'agentId': aid, 'message': {'content': [{'type': 'tool_use', 'name': 'SubagentHandback', 'input': {'message': 'done'}}]}})
            rows.append({'type': 'user', 'agentId': aid, 'message': {'content': [{'type': 'tool_result', 'content': 'ok'}]}})
        if log and not harness_log: open(path, 'w', encoding='utf-8').write(''.join(json.dumps(r, separators=(',', ':')) + '\n' for r in rows))
        runlib.append_registry(os.path.join(self.home, registry), {'id': aid, 'unit': unit, 'harness': 'grok' if harness_log else 'claude',
                               'model': 'opus', 'effort': 'high', 'worktree': '', 'log': path, 'launched': launched, 'report': ''})
        return path

    def cfg(self, now=None):
        return ps.Config(run=runlib.Run(self.home), repo=self.repo, base=BASE, out=os.path.join(self.tmp, 'page.html'), now=now or self.now)

    def status(self):
        units, order, F, agents, S = ps.compute(self.cfg())
        return {u: S[u]['status'] for u in S}

    def run(self, now=None):
        err = io.StringIO()
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()): rc = ps.main([], self.cfg(now))
        p = os.path.join(self.tmp, 'page.html')
        page = open(p, encoding='utf-8').read() if os.path.exists(p) else None
        self.open_page = page
        self.done_exists = os.path.exists(os.path.join(self.tmp, 'page-done.html'))
        if os.path.exists(p): os.remove(p)
        return rc, page, err.getvalue()

    def rows(self):
        """{id: {status, phase, status_word, time, description, details}} of the page's table, in page order;
        description and time unescaped, details as written"""
        rc, page, err = self.run()
        assert rc == 0, err
        out = {}
        for m in ROW.finditer(page):
            if m:
                st, uid, phase, word, when, desc, det = m.groups()
                out[html.unescape(uid)] = {'status': st, 'phase': phase, 'status_word': word,
                                           'time': html.unescape(when or ''), 'description': html.unescape(desc), 'details': det}
        assert len(out) == page.count('<tr data-status='), 'a row the test pattern does not read'
        return out


STARTED = ps.STARTED


def href(path): return html.escape(ps.view_uri(path), quote=True)


def U(i, done=None, item=None, deps='', title=None, desc=None, shape=''):
    return (i, done or i, item or i, deps, title or f'title of {i}', desc or f'what {i} does', shape)


class PlanStatusTest(unittest.TestCase):
    def setUp(self):
        self._td = tempfile.TemporaryDirectory(); self.fx = Fixture(self._td.name)
    def tearDown(self): self._td.cleanup()

    # ------------------------------------------------------------ the status rules
    def test_done_is_the_units_own_done_trailer_on_base(self):
        fx = self.fx
        fx.units([U('1.1', done='grandfathered'), U('19'), U('20'), U('S25'), U('S25b', 'S25', 'S25'), U('S24'), U('S24b', 'S24', 'S24')])
        fx.commit('fix: chat delete', '19', '19')
        fx.commit('fix: e2e suites green', 'S25', 'S25')             # S25b continues S25 and carries its Done
        self.assertEqual(fx.status(), {'1.1': 'done', '19': 'done', '20': 'not started', 'S25': 'done', 'S25b': 'done',
                                       'S24': 'not started', 'S24b': 'not started'})

    def test_a_parts_own_done_never_finishes_its_item(self):
        fx = self.fx
        fx.units([U('32'), U('32c', item='32'), U('32d', item='32'), U('32e', '32', '32')])
        fx.commit('fix: runs on picker', '32', '32c')
        S = fx.status()
        self.assertEqual((S['32c'], S['32d'], S['32e']), ('done', 'not started', 'not started'))
        self.assertEqual(S['32'], STARTED)                 # it has commits (Plan-Item: 32) but no Done
        fx.commit('fix: restore tests', '32', '32')
        self.assertEqual(fx.status()['32'], 'done')

    def test_a_unit_is_done_by_its_own_id_trailer_and_a_parent_by_all_its_parts(self):
        fx = self.fx
        fx.units([U('14'), U('14a', item='14'), U('14f', '14d', '14', deps='14a'), U('15'), U('15a', item='15'), U('15b', item='15')])
        fx.commit('fix: part a', '14', '14a')
        fx.commit('fix: part f', '14', '14f')                    # the commit carries 14f, units.tsv declares 14d for the unit
        fx.commit('fix: part a', '15', '15a')
        S = fx.status()
        self.assertEqual((S['14f'], S['14']), ('done', 'done'))  # every part done: the parent is done without a trailer
        self.assertEqual((S['15a'], S['15b'], S['15']), ('done', 'not started', STARTED))
        fx.commit('fix: part b', '15', '15b')
        self.assertEqual(fx.status()['15'], 'done')

    def test_waiting_to_be_merged_is_a_done_commit_on_a_task_branch(self):
        fx = self.fx
        fx.units([U('S9b'), U('S26')])
        fx.branch('side/s9b')
        with fx.on('side/s9b'): orig = fx.commit('fix: an edit typed after a refused save survives', 'S9b', 'S9b')
        self.assertEqual(fx.status()['S9b'], 'committed')
        copy = fx.commit('fix: an edit typed after a refused save survives', 'S9b', 'S9b', date='2026-10-21T10:00:00')
        self.assertNotEqual(orig, copy)
        self.assertEqual(fx.status()['S9b'], 'done')              # the rebased copy on BASE matches by subject
        fx.branch('side/s26')
        with fx.on('side/s26'): fx.commit('fix: gate --staged runs related tests', 'S26', 'S26')
        fx.commit('fix: gate --staged runs related tests', 'S26', date='2026-10-21T10:00:00')   # landed without its Done line
        self.assertEqual(fx.status()['S26'], STARTED)

    def test_a_unit_committed_on_its_branch_waits_to_be_merged_until_land_fast_forwards_the_base(self):
        fx = self.fx
        fx.units([U('19'), U('S32b', item='S32'), U('S32'), U('20')])
        fx.branch('item/19')
        with fx.on('item/19'): fx.commit('fix: chat delete removes attachments', '19', '19')
        fx.branch('side/s32b')
        with fx.on('side/s32b'): fx.commit('fix: signed chunks, part one', 'S32b')
        S = fx.status()
        self.assertEqual((S['19'], S['S32b'], S['S32'], S['20']), ('committed', STARTED, STARTED, 'not started'))
        fx.git('merge', '-q', '--ff-only', 'item/19')             # land.py's fast-forward keeps the hashes: the unit is done
        S = fx.status()
        self.assertEqual((S['19'], S['S32b']), ('done', STARTED))

    def test_a_running_row_of_the_retired_merge_agent_adds_no_unit_and_no_warning(self):
        fx = self.fx
        fx.units([U('S60')])
        fx.agent('mg1', 'merge-m167'); fx.agent('mg2', 'MERGE')
        rc, page, err = fx.run()
        self.assertEqual(rc, 0, err); self.assertNotIn('merge-m167', err + (page or '')); self.assertNotIn('batch/m167', page)
        self.assertEqual(fx.rows()['S60']['status'], 'not started')

    def test_in_progress_is_a_running_agent_or_commits_without_done(self):
        fx = self.fx
        fx.units([U('S32'), U('32b'), U('S40'), U('S41'), U('S42')])
        fx.agent('aaa', 'S32')                                     # log with no final result
        fx.agent('bbb', '32b', final=True)                         # handed back
        fx.agent('ccc', 'S40', log=False)                          # just launched: no log yet
        fx.agent('ddd', 'S41', final=True, registry='logs/agents/index.tsv')
        fx.commit('fix: half of it', 'S42')
        self.assertEqual(fx.status(), {'S32': 'in progress', '32b': 'not started', 'S40': 'in progress', 'S41': 'not started', 'S42': STARTED})

    def test_started_with_no_agent_running_is_not_in_progress_and_parents_roll_up(self):
        fx = self.fx
        fx.units([U('T1'), U('T2'), U('T3'), U('T4'), U('T5a', item='T5'), U('T5')])
        fx.commit('fix: t1 half', 'T1')                             # commits, no agent: item 89's case
        fx.commit('fix: t2 half', 'T2'); fx.agent('t2', 'T2')       # commits and a running agent
        fx.commit('fix: t3 half', 'T3'); fx.agent('t3', 'T3', final=True)   # its agent handed back
        fx.agent('t5', 'T5a')
        S = fx.status()
        self.assertEqual([S[u] for u in ('T1', 'T2', 'T3', 'T4', 'T5a', 'T5')], [STARTED, 'in progress', STARTED, 'not started', 'in progress', 'in progress'])
        rows = fx.rows()
        self.assertEqual(rows['T1']['status'], STARTED)
        self.assertIn(f'<input type="checkbox" value="{STARTED}" checked> {STARTED} (2)', fx.open_page)

    def test_a_finished_grok_session_is_not_running_when_the_registry_names_a_notes_file(self):
        fx = self.fx
        fx.units([U('S60'), U('S61')])
        root = os.path.join(fx.tmp, 'grok-sessions')
        ended, live = '01a1b844-aa6c-71c1-9d24-1f96e5277765', '01a1b979-2784-71b3-b43a-a8cc12e26018'
        for aid, events, unit in (
            (ended, '{"type":"turn_started","model_id":"grok-4.7"}\n{"type":"turn_ended"}\n', 'S60'),
            (live, '{"type":"turn_started","model_id":"grok-4.7"}\n', 'S61'),
        ):
            session = os.path.join(root, 'encoded', aid)
            os.makedirs(session)
            open(os.path.join(session, 'events.jsonl'), 'w', encoding='utf-8').write(events)
            open(os.path.join(session, 'chat_history.jsonl'), 'w', encoding='utf-8').write('')
            notes = os.path.join(fx.logs, aid + '.log')
            open(notes, 'w', encoding='utf-8').write('notes\n')
            fx.agent(aid, unit, harness_log=notes)
        fx.commit('fix: half', 'S60')
        old = os.environ.get('POUTINE_GROK_SESSIONS')
        os.environ['POUTINE_GROK_SESSIONS'] = root
        try:
            self.assertEqual(fx.status(), {'S60': STARTED, 'S61': 'in progress'})
        finally:
            if old is None:
                os.environ.pop('POUTINE_GROK_SESSIONS', None)
            else:
                os.environ['POUTINE_GROK_SESSIONS'] = old

    def test_running_is_read_only_from_active_agents_and_its_log(self):
        fx = self.fx
        fx.units([U('S50'), U('S51'), U('S52')])
        for sid, ended in (('g1', False), ('g2', True)):
            d = os.path.join(fx.logs, sid); os.makedirs(d)
            ev = [{'type': 'turn_started', 'model_id': 'grok-4.7'}] + ([{'type': 'turn_ended', 'outcome': 'completed'}] if ended else [])
            open(os.path.join(d, 'events.jsonl'), 'w', encoding='utf-8').write(''.join(json.dumps(e) + '\n' for e in ev))
        fx.agent('g1', 'S50', harness_log=os.path.join(fx.logs, 'g1'))
        fx.agent('g2', 'S51', harness_log=os.path.join(fx.logs, 'g2'))
        fx.agent('old', 'S52', registry='logs/agents/index.tsv')  # an index row never runs, whatever its log says
        self.assertEqual(fx.status(), {'S50': 'in progress', 'S51': 'not started', 'S52': 'not started'})

    def test_a_unit_whose_parts_started_is_in_progress(self):
        fx = self.fx
        fx.units([U('34'), U('34a', item='34'), U('34b', '34', '34', deps='34a'), U('35'), U('35a', item='35')])
        fx.agent('a34a', '34a')
        S = fx.status()
        self.assertEqual((S['34'], S['34a'], S['34b']), ('in progress', 'in progress', 'not started'))
        self.assertEqual((S['35'], S['35a']), ('not started', 'not started'))
        fx.commit('fix: shortcuts part b', '34', '34')
        S = fx.status()
        self.assertEqual((S['34'], S['34b']), ('done', 'done'))

    def test_every_status_is_one_of_the_five(self):
        fx = self.fx
        fx.units([U('a1'), U('a2'), U('a3'), U('a4'), U('a5')])
        fx.commit('fix: a1', 'a1', 'a1')
        fx.branch('side/a2')
        with fx.on('side/a2'): fx.commit('fix: a2', 'a2', 'a2')
        fx.agent('x4', 'a4')
        S = fx.status()
        self.assertEqual([S[u] for u in ('a1', 'a2', 'a3', 'a4', 'a5')], ['done', 'committed', 'not started', 'in progress', 'not started'])
        self.assertEqual(sorted(set(S.values())), sorted(set(ps.STATUSES) - {'dropped', STARTED}))   # dropped needs plan/units-dropped.txt
        rows = fx.rows()
        self.assertEqual([rows[u]['status'] for u in ('a1', 'a2', 'a3', 'a4', 'a5')], [S[u] for u in ('a1', 'a2', 'a3', 'a4', 'a5')])

    # ------------------------------------------------------------ the page
    def test_page_shows_wide_under_the_phase_of_wide_units_only(self):
        fx = self.fx
        fx.units([U('19', shape='wide'), U('20', shape='narrow'), U('S5')])
        fx.run_order(['S5', '20']); fx.plan(['19', '20'])
        rc, page, err = fx.run()
        self.assertEqual(rc, 0, err); self.assertEqual(page.count('<br>wide</td>'), 1)
        self.assertRegex(page, r'<td class="nw">19</td><td class="nw">[^<]*<br>wide</td>')
        fx.units([U('19', shape='huge')])
        rc, _, err = fx.run(); self.assertEqual(rc, 2); self.assertIn('shape "huge"', err)

    def test_page_is_one_self_contained_html_file_with_five_columns(self):
        fx = self.fx
        fx.units([U('19'), U('S5'), U('20', deps='19')])
        fx.run_order(['S5', '20']); fx.plan(['19', '20'])
        rc, page, err = fx.run()
        self.assertEqual(rc, 0, err)
        self.assertTrue(page.startswith('<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Poutine v4 plan: status</title>'))
        self.assertTrue(page.endswith('</body></html>\n'))
        self.assertRegex(page, r'\n<p>Updated \d{4}-\d\d-\d\d \d\d:\d\d</p>\n')
        self.assertIn('<thead><tr><th>ID</th><th>Phase</th><th>Status</th><th>Description</th><th>Details</th></tr></thead>', page)
        self.assertIn('padding:2px 6px', page); self.assertIn('@media (prefers-color-scheme:dark)', page)
        for word in ('http:', 'https:', '<link', 'src=', '| ID |', 'min ago', 'title of'): self.assertNotIn(word, page)
        self.assertEqual(set(fx.rows()), {'19', 'S5', '20'})
        self.assertFalse(os.path.exists(os.path.join(fx.home, 'logs', 'status.md')))
        cfg = ps.Config(run=runlib.Run(fx.home), repo=fx.repo)
        self.assertEqual(cfg.out, os.path.join(fx.home, 'logs', 'status.html'))
        self.assertFalse(hasattr(cfg, 'done_out'))

    def test_the_filter_has_a_checkbox_per_open_status_with_its_count_all_checked(self):
        fx = self.fx
        fx.units([U('a1'), U('a2'), U('a3'), U('a4')])
        fx.commit('fix: a1', 'a1', 'a1'); fx.commit('fix: a2', 'a2', 'a2'); fx.agent('x3', 'a3')
        rc, page, err = fx.run()
        boxes = re.findall(r'<label><input type="checkbox" value="([^"]+)"( checked)?> ([^<]+)</label>', page)
        self.assertEqual(boxes, [('not started', ' checked', 'not started (1)'), ('dropped', ' checked', 'dropped (0)'), (STARTED, ' checked', f'{STARTED} (0)'), ('in progress', ' checked', 'in progress (1)'),
                                 ('committed', ' checked', 'committed (0)'),
                                 ('done', ' checked', 'done (2)')])
        rows = fx.rows()
        self.assertEqual({u: r['status'] for u, r in rows.items()},
                         {'a1': 'done', 'a2': 'done', 'a3': 'in progress', 'a4': 'not started'})
        self.assertNotIn('hidden', ''.join(re.findall(r'<tr [^>]*>', page)))
        for s in ps.STATUSES:     # the filter is pure CSS: it works with scripts off
            self.assertIn(f'body:has(#filter input[value="{s}"]:not(:checked)) tbody tr[data-status="{s}"]{{display:none}}', page)
        self.assertNotIn('r.hidden', page)
        self.assertIn("localStorage.setItem(K,JSON.stringify(o))}catch(e){}", page)
        self.assertIn("try{var s=JSON.parse(localStorage.getItem(K)", page)

    def test_done_and_open_units_share_one_page_and_a_leftover_done_file_is_removed(self):
        fx = self.fx
        fx.units([U('a1'), U('a2'), U('a3'), U('a4')])
        fx.commit('fix: a1', 'a1', 'a1', date='2026-10-21T10:00:00'); fx.commit('fix: a2', 'a2', 'a2', date='2026-10-22T10:00:00'); fx.agent('x3', 'a3')
        with open(os.path.join(fx.tmp, 'page-done.html'), 'w', encoding='utf-8') as fh: fh.write('old done page')
        rc, page, err = fx.run()
        self.assertEqual(rc, 0, err)
        ids = re.findall(r'<tr data-status="[^"]+"><td class="nw">([^<]+)</td>', page)
        self.assertEqual(ids, ['a3', 'a2', 'a1', 'a4'])   # one phase: newest status time first, no time last
        self.assertIn('<tr data-status="done"', page); self.assertIn('id="filter"', page); self.assertIn('<script', page)
        self.assertIn('<p>2 done</p>', page)
        self.assertFalse(fx.done_exists)

    def test_a_long_report_is_a_link_and_its_text_stays_out_of_the_page(self):
        fx = self.fx
        fx.units([U('a'), U('b')]); fx.commit('fix: a', 'a', 'a')
        report = fx.write('tasks/a/report.md', 'x' * 5000); fx.write('tasks/b/report.md', 'y' * 20000)
        rc, page, err = fx.run()
        self.assertEqual(rc, 0, err)
        self.assertNotIn('x' * 20, page); self.assertNotIn('y' * 20, page)
        self.assertIn(f'<a href="{href(report)}" target="_blank" rel="noopener">Report</a>', page)
        self.assertLess(len(page.encode()), 5000)

    def test_description_is_declared_required_and_escaped(self):
        fx = self.fx
        fx.units([U('S7', title='LAN relay fixes', desc='The relay <streams> & "replies"')])
        rc, page, err = fx.run()
        self.assertIn('<td>The relay &lt;streams&gt; &amp; &quot;replies&quot;</td>', page)
        self.assertEqual(fx.rows()['S7']['description'], 'The relay <streams> & "replies"')
        fx.units([('S7', 'S7', 'S7', '', 'LAN relay fixes', '')])
        rc, page, err = fx.run()
        self.assertEqual(rc, 2); self.assertIsNone(page)
        self.assertIn('S7 has an empty id, done_trailer, item, title or description', err)
        fx.write('plan/units.tsv', '# id\tdone_trailer\titem\tdepends\ttitle\nS7\tS7\tS7\t\tLAN relay fixes\n')
        rc, page, err = fx.run()
        self.assertEqual(rc, 2); self.assertIn('units.tsv:2: needs 6 tab-separated columns', err)

    # ------------------------------------------------------------ the phase
    def test_phase_of_a_plan_item_a_part_a_side_batch_and_a_workflow_unit(self):
        fx = self.fx
        fx.units([U('19'), U('13a', item='13'), U('13'), U('40'), U('40a', item='40'), U('40b', item='40a'),
                  U('S5', deps='90'), U('S12', deps='19,40'), U('S6', deps='S5,40'), U('32f', deps='S6'),
                  U('S7'), U('S8'), U('S9'), U('S9b', item='S9'), U('S10'), U('S11', done='grandfathered'),
                  U('38.1'), U('90'), U('H1'), U('STATUS-T2'), U('DOCS-WF')])
        fx.plan(['19', '13', '38.1', '40']); fx.run_order(['S7', '40', 'S8'])
        fx.commit('fix: 19', '19', '19'); fx.commit('fix: 13', '13', '13')
        fx.commit('fix: s9 early', 'S9', 'S9')                       # done before the Tier 1 end landed
        fx.commit('fix: the tier 1 end', '38.1', '38.1')
        fx.commit('fix: s10 late', 'S10', 'S10')                     # done after it
        got = {u: r['phase'] for u, r in fx.rows().items()}
        self.assertEqual(got, {
            '19': 'Tier 1', '13': 'Tier 1', '13a': 'Tier 1', '38.1': 'Tier 1',     # plan items and their parts
            '40': 'Tier 2', '40a': 'Tier 2', '40b': 'Tier 2',
            '90': 'Tier 3', 'S5': 'Tier 3',  # the plan item it depends on
            'S6': 'Tier 2',                  # only plan items count among its dependencies
            'S12': 'Tier 2',                 # several plan items: the highest tier
            '32f': 'Tier 2',                 # a numbered follow-up the plan does not list: the side-batch rule
            'S7': 'Tier 2',                  # the next plan item after it in the run order
            'S8': 'Tier 2',                  # no plan item left after it (the unlisted ones are done): the tier in progress now
            'S9': 'Tier 1', 'S9b': 'Tier 2',  # done before the Tier 1 end landed; a part not done is placed itself
            'S10': 'Tier 2', 'S11': 'Tier 1',  # done after the Tier 1 end; grandfathered: the first tier
            'H1': 'Workflow', 'STATUS-T2': 'Workflow', 'DOCS-WF': 'Workflow'})

    def test_a_named_unit_takes_the_tier_plan_unit_tiers_gives_it_else_workflow(self):
        fx = self.fx
        fx.units([U('19'), U('LOOP-WIDE'), U('H1')])
        fx.plan(['19']); fx.run_order(['19'])
        fx.write('plan/unit-tiers.txt', '# notes\nLOOP-WIDE\t2.a\n')
        got = {u: r['phase'] for u, r in fx.rows().items()}
        self.assertEqual((got['LOOP-WIDE'], got['H1']), ('Tier 2.a', 'Workflow'))

    def test_side_batch_before_a_listed_plan_item_takes_its_tier_and_unlisted_done_items_are_skipped(self):
        fx = self.fx
        fx.units([U('19'), U('20'), U('40'), U('S1'), U('S2')])
        fx.plan(['19', '20', '40']); fx.run_order(['S1', '20', 'S2'])
        fx.commit('fix: 19', '19', '19')
        rows = fx.rows()
        self.assertEqual((rows['S1']['phase'], rows['S2']['phase']), ('Tier 1', 'Tier 2'))   # 20 next; then 40 (19 is done)

    def test_a_plan_unit_the_plan_gives_no_tier_refuses_the_page(self):
        fx = self.fx
        fx.units([U('19'), U('S1')]); fx.compact({})
        rc, page, err = fx.run()
        self.assertEqual(rc, 2); self.assertIsNone(page)
        self.assertIn('19: the compact plan gives it no tier', err); self.assertIn('S1: the compact plan gives it no tier', err)

    # ------------------------------------------------------------ status time and order
    def test_status_time_of_each_status(self):
        fx = self.fx
        fx.units([U('a1'), U('a2'), U('a3'), U('a4'), U('a5'), U('a6'), U('a7'), U('a8'), U('19'), U('a9')])
        fx.run_commit('cutover A: snapshot', '2026-10-20T08:00:00')
        fx.units([U('a1'), U('a2'), U('a3'), U('a4'), U('a5'), U('a6'), U('a7'), U('a8'), U('19'), U('a9'), U('b1')])
        fx.run_commit('b1 added', '2026-10-24T16:20:00')
        fx.units([U('a1'), U('a2'), U('a3'), U('a4'), U('a5'), U('a6'), U('a7'), U('a8'), U('19'), U('a9'), U('b1'), U('b2')])
        fx.commit('fix: a1', 'a1', 'a1', date='2026-10-21T09:05:00')
        fx.commit('fix: a9', 'a9', 'a9', date='2025-12-30T23:10:00')
        fx.branch('side/a2')
        with fx.on('side/a2'): fx.commit('fix: a2', 'a2', 'a2', date='2026-10-22T08:00:00')
        fx.branch('side/a3')
        with fx.on('side/a3'):
            fx.commit('fix: a3 one', 'a3', date='2026-10-23T07:00:00'); fx.commit('fix: a3 two', 'a3', 'a3', date='2026-10-23T09:30:00')
        fx.commit('fix: a4 half', 'a4', date='2026-10-24T11:00:00'); fx.agent('x4', 'a4', launched_min=120)
        fx.agent('x6', 'a6', launched_min=120)
        fx.agent('x7', 'a7', launched_min=30); fx.commit('fix: a7 half', 'a7', date='2026-10-25T14:50:00')
        rows = fx.rows()
        got = {u: (r['status'], r['time']) for u, r in rows.items()}
        self.assertEqual(got, {
            'a1': ('done', 'Oct 21 09:05'),                  # its Done commit on BASE
            'a9': ('done', 'Dec 30 2025 23:10'),             # the year when it is not this year's
            'a2': ('committed', 'Oct 22 08:00'),  # its Done commit on the task branch
            'a3': ('committed', 'Oct 23 09:30'),  # its Done commit on the task branch
            'a4': ('in progress', 'Oct 24 11:00'),           # its first Plan-Item commit, before its agent's launch
            'a6': ('in progress', 'Oct 25 13:00'),           # its first agent's launch
            'a7': ('in progress', 'Oct 25 14:30'),           # the launch, before its first commit
            'a5': ('not started', '≤Oct 20'), 'a8': ('not started', '≤Oct 20'), '19': ('not started', '≤Oct 20'),  # in the snapshot
            'b1': ('not started', 'Oct 24 16:20'),           # the run git commit that added its row
            'b2': ('not started', '')})                      # a row not committed yet has no time
        self.assertIn('<td class="nw">done<span class="t">Oct 21 09:05</span></td>', fx.run()[1])

    def test_a_plan_items_not_started_time_is_when_the_plan_text_listed_it(self):
        fx = self.fx
        fx.units([U('19'), U('40')]); fx.compact({1: ['19']})
        fx.run_commit('cutover A: snapshot', '2026-10-20T08:00:00')
        fx.compact({1: ['19'], 2: ['40']}); fx.run_commit('plan: item 40', '2026-10-23T12:00:00')
        rows = fx.rows()
        self.assertEqual((rows['19']['time'], rows['40']['time']), ('≤Oct 20', 'Oct 23 12:00'))

    def test_order_is_phase_then_newest_status_time_first(self):
        fx = self.fx
        fx.units([U('H1'), U('40'), U('19'), U('20'), U('S5'), U('90'), U('13'), U('DOCS-WF')])
        fx.plan(['19', '20', '13', '40', '90']); fx.run_order(['S5', '19'])
        fx.commit('fix: 19', '19', '19', date='2026-10-21T10:00:00')
        fx.commit('fix: 20', '20', '20', date='2026-10-22T10:00:00')
        fx.commit('fix: h1', 'H1', 'H1', date='2026-10-23T10:00:00')
        fx.commit('fix: 40 half', '40', date='2026-10-20T10:00:00')
        fx.agent('x5', 'S5', launched_min=60)
        rows = list(fx.rows())
        # one page: phase, then newest status time, units with no time last. Done units stay in that order.
        self.assertEqual(rows, ['S5', '20', '19', '13', '40', '90', 'H1', 'DOCS-WF'])

    # ------------------------------------------------------------ the details cell
    def test_specs_briefs_plans_and_reports_are_links_that_open_in_a_new_tab(self):
        fx = self.fx
        fx.units([U('a'), U('b'), U('c'), U('19')])
        rep = fx.write('tasks/a/report.md', 'r <b>&"x"</b>'); spec_a = fx.write('tasks/a/item.md', 'i')
        spec_b = fx.write('tasks/b/item.md', 'spec'); brief_b = fx.write('tasks/b/brief.md', 'b')
        brief_c = fx.write('tasks/c/brief.md', 'brief'); fx.write('tasks/c/handoff.md', 'h')
        rows = fx.rows()
        plan = os.path.join(fx.home, 'plan', 'slices', '19.txt')
        link = lambda label, path: f'<a href="{href(path)}" target="_blank" rel="noopener">{label}</a>'
        self.assertEqual(rows['a']['details'], ' · '.join((link('Spec', spec_a), link('Report', rep))))
        self.assertEqual(rows['b']['details'], ' · '.join((link('Spec', spec_b), link('Brief', brief_b))))
        self.assertEqual(rows['c']['details'], link('Brief', brief_c))
        self.assertEqual(rows['19']['details'], link('Plan', plan))
        # the link opens the unit's own item, not the whole compact plan
        text = open(plan, encoding='utf-8').read()
        self.assertTrue(text.startswith('  19. [model:'))
        _, page, _ = fx.run()
        self.assertNotIn('r &lt;b&gt;', page); self.assertNotIn('<details', page); self.assertNotIn('<pre>', page)
        self.assertNotIn('handoff.md', page)
        self.assertIn('target="_blank"', page)

    def test_a_long_file_is_not_embedded(self):
        fx = self.fx
        fx.units([U('a')])
        p = fx.write('tasks/a/report.md', 'x' * 20000)
        det = fx.rows()['a']['details']
        self.assertEqual(det, f'<a href="{href(p)}" target="_blank" rel="noopener">Report</a>')
        self.assertNotIn('xxx', det)

    def test_depends_on_is_text_and_a_unit_with_no_file_or_plan_text_has_no_details_element(self):
        fx = self.fx
        fx.units([U('d', deps='b,a'), U('a'), U('b')])
        d = fx.rows()['d']['details']
        self.assertEqual(d, 'Depends on: b, a')

    def test_sessions_are_links_oldest_first_and_a_grok_directory_opens_its_chat_history(self):
        fx = self.fx
        fx.units([U('d')])
        p1 = fx.agent('a1', 'd', final=True, launched_min=900, registry='logs/agents/index.tsv')
        p2 = fx.agent('a2', 'd', launched_min=30)
        p3 = fx.agent('a3', 'd', launched_min=600)
        launch = load_script('launch.py')
        launch.done(runlib.Run(fx.home), 'a3', 'handoff', datetime.datetime.fromtimestamp(fx.now - 500 * 60, datetime.timezone.utc))
        session = os.path.join(fx.logs, 'grok-session')
        os.makedirs(session)
        chat = os.path.join(session, 'chat_history.jsonl')
        open(chat, 'w', encoding='utf-8').write('hello\n')
        fx.agent('g4', 'd', launched_min=10, harness_log=session)
        links = re.findall(r'<a class="s" href="([^"]+)" target="_blank" rel="noopener">(.*?)</a>', fx.rows()['d']['details'])
        self.assertEqual([(html.unescape(h), html.unescape(t)) for h, t in links], [
            (pathlib.Path(p1).resolve().as_uri(), '1 opus high launched Oct 25 00:00 ended - done'),
            (pathlib.Path(p3).resolve().as_uri(), '2 opus high launched Oct 25 05:00 ended Oct 25 06:40 handoff'),
            (pathlib.Path(p2).resolve().as_uri(), '3 opus high launched Oct 25 14:30 ended - running'),
            (ps.view_uri(chat), '4 opus high launched Oct 25 14:50 ended - running')])
        encoded = ps.view_uri('/tmp/sessions/%2FUsers%2Fexample/abc/chat_history.jsonl')
        self.assertIn('%252FUsers%252Fexample', encoded)
        self.assertTrue(encoded.startswith('http://127.0.0.1:8765/?path='))

    def test_a_missing_recorded_session_directory_opens_the_real_chat_history(self):
        fx = self.fx
        fx.units([U('d')])
        sid = '01a182ed-0453-70b1-bb66-a3f257f9454c'
        recorded = f'/tmp/not-a-session/%2Fwrong-worktree/{sid}'
        root = os.path.join(fx.tmp, 'grok-sessions')
        real = os.path.join(root, '%2Factual-cwd', sid)
        os.makedirs(real)
        chat = os.path.join(real, 'chat_history.jsonl')
        for path in (chat, os.path.join(real, 'events.jsonl')):
            with open(path, 'w', encoding='utf-8') as fh: fh.write('{}\n')
        other = os.path.join(root, '%2Fother', '01a10000-0000-4000-8000-000000000001')
        os.makedirs(other)
        with open(os.path.join(other, 'chat_history.jsonl'), 'w', encoding='utf-8') as fh: fh.write('{}\n')
        fx.agent('g', 'd', harness_log=recorded)
        with mock.patch.object(ps, 'GROK_SESSIONS', root):
            links = re.findall(r'<a class="s" href="([^"]+)" target="_blank" rel="noopener">', fx.rows()['d']['details'])
        self.assertEqual([html.unescape(h) for h in links], [ps.view_uri(chat)])
        self.assertTrue(links[0].startswith('http://127.0.0.1:8765/?path='))

    def test_the_same_git_and_state_give_the_same_page(self):
        fx = self.fx
        fx.units([U('19'), U('20', deps='19'), U('S5'), U('S6')]); fx.plan(['19', '20'])
        fx.run_commit('cutover A: snapshot', '2026-10-20T08:00:00')
        fx.commit('fix: 19', '19', '19'); fx.branch('side/s5')
        with fx.on('side/s5'): fx.commit('fix: s5', 'S5', 'S5')
        fx.agent('a1', '20'); fx.write('tasks/19/report.md', 'r')
        rc1, p1, _ = fx.run(now=NOW); rc2, p2, _ = fx.run(now=NOW)
        self.assertEqual((rc1, rc2), (0, 0))
        self.assertEqual(p1.encode(), p2.encode())
        rc3, p3, _ = fx.run(now=NOW + 7200)
        drop = lambda p: [l for l in runlib.split_lines(p) if not l.startswith('<p>Updated ')]
        self.assertNotEqual(p1, p3); self.assertEqual(drop(p1), drop(p3))

    # ------------------------------------------------------------ declarations and the self-check
    def test_declaration_errors_refuse_the_page(self):
        fx = self.fx
        fx.units([U('S9'), U('S10', deps='S99'), U('S11', item='S12')])
        rc, page, err = fx.run()
        self.assertEqual(rc, 2); self.assertIsNone(page)
        self.assertIn('S10 depends on S99, which is not a declared unit', err)
        self.assertIn('S11 is a part of S12, which is not declared', err)
        fx.units([U('S9'), U('S10', deps='batch/m4')]); rc, page, err = fx.run()
        self.assertEqual(rc, 2); self.assertIn('S10 depends on batch/m4: the batch/mN dependency form is gone', err)
        fx.units([U('S9'), U('S10', deps='S99'), U('S11', item='S12')])
        fx.units([U('S9')]); fx.run_order(['S9', 'S99'])
        rc, _, err = fx.run(); self.assertEqual(rc, 2); self.assertIn('S99 is not declared in plan/units.tsv', err)
        fx.run_order(['S9\tafter S8\tnote'])
        rc, _, err = fx.run(); self.assertEqual(rc, 2); self.assertIn('dependencies live in the depends column', err)
        fx.run_order([]); fx.plan(['77'])
        rc, _, err = fx.run(); self.assertEqual(rc, 2); self.assertIn('plan-v4-items.tsv: 77 is not declared', err)

    def test_done_and_running_is_a_contradiction(self):
        fx = self.fx
        fx.units([U('S9')])
        fx.commit('fix: s9', 'S9', 'S9'); fx.agent('a1', 'S9')
        rc, page, err = fx.run()
        self.assertEqual(rc, 2); self.assertIsNone(page)
        self.assertIn('S9 is done (S9 is on BASE) and running (a1)', err)

    def test_notes_go_to_stderr_only(self):
        fx = self.fx
        fx.units([U('S9'), U('S9b', item='S9')])
        fx.commit('fix: s9', 'S9', 'S9'); fx.commit('fix: stray', 'X', 'X'); fx.agent('a1', 'Q7')
        rc, page, err = fx.run()
        self.assertEqual(rc, 0)
        self.assertIn('Done trailers in git that no unit in units.tsv declares: X', err)
        self.assertIn('S9 is done, but its parts S9b are not started', err)
        self.assertIn('running agent a1 works on Q7', err)
        for word in ('declares', 'Q7', 'note'): self.assertNotIn(word, page)


if __name__ == '__main__':
    unittest.main()


class RebuildStatusPageTest(unittest.TestCase):
    def test_the_rebuild_rewrites_the_page_when_a_units_status_changes_and_a_refusal_is_one_stderr_line(self):
        with tempfile.TemporaryDirectory() as tmp:
            fx = Fixture(tmp); run = runlib.Run(fx.home); page = os.path.join(fx.home, 'logs', 'status.html')
            fx.plan(['13']); fx.units([('13', '13', '13', '', 'chat', 'does a thing')])
            err = io.StringIO()
            with mock.patch.dict(os.environ, {'POUTINE_REPO': fx.repo}), contextlib.redirect_stderr(err):
                stale = page.replace('status.html', 'status-done.html')
                os.makedirs(os.path.dirname(stale), exist_ok=True)
                with open(stale, 'w', encoding='utf-8') as fh: fh.write('old done page')
                self.assertTrue(runlib.rebuild_status_page(run))
                with open(page, encoding='utf-8') as f: before = f.read()
                self.assertFalse(os.path.exists(stale))
                fx.commit('fix: chat', item='13', done='13')
                self.assertTrue(runlib.rebuild_status_page(run))
                with open(page, encoding='utf-8') as f: after = f.read()
                self.assertIn('<tr data-status="not started"', before); self.assertIn('<tr data-status="done"', after)
                self.assertNotIn('<tr data-status="not started"', after)
                fx.units([('13', '13', '13', '', 'chat', '')])           # an empty description: the page refuses
                self.assertFalse(runlib.rebuild_status_page(run))
            self.assertEqual(len(err.getvalue().splitlines()), 1, err.getvalue())
            self.assertTrue(err.getvalue().startswith('status page not rebuilt: '))
            with open(page, encoding='utf-8') as f: self.assertEqual(f.read(), after)       # the last good page stays
