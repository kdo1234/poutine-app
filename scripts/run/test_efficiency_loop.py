"""The 10-minute check prints SEAT, DROPPED, NUDGE and FLAKE, and stays quiet otherwise.
Run: python3 -m unittest discover -s scripts/run -p test_efficiency_loop.py"""
import os
import tempfile
import unittest
from unittest import mock

from testlib import load_script

loop = load_script('efficiency-loop.py')

ACTIVE = (
    '# id\tunit\tharness\tmodel\teffort\tworktree\tlog\tlaunched\treport\n'
    'aaa\t42\tgrok\tgrok-4.7\thigh\t/slot-c\t/log\t2026-10-28T18:00:00+00:00\t/report\n'
)
STYLE = 'body:has(#filter input[value="done"]:not(:checked)) tbody tr[data-status="done"]{display:none}\n'
NEXT = '<tr data-status="not started"><td class="nw">45</td><td class="nw"></td></tr>\n'
NUDGE = '42: running 3 steps\nfinished: 40 aaa done\nNUDGE 94 bbb: combine related searches into one command (11 single searches in 10 min)\n'


WIDE = '<tr data-status="not started"><td class="nw">89g</td><td class="nw">Tier 2.a<br>wide</td></tr>\n'


class Decide(unittest.TestCase):
    def test_a_wide_row_is_proposed(self):
        self.assertEqual(loop.next_not_started(STYLE + WIDE + NEXT), '89g')

    def test_fewer_than_two_task_agents_prints_seat(self):
        self.assertEqual(loop.decide(ACTIVE, STYLE + NEXT, ''), ['SEAT 1 START 45'])

    def test_a_free_seat_with_nothing_left_to_start_stays_quiet(self):
        self.assertEqual(loop.decide('', STYLE, ''), [])

    def test_six_task_agents_and_no_nudge_is_quiet(self):
        text = ''.join(f'{i}\t{i}\tgrok\tm\thigh\t/w\t/l\tt\t/r\n' for i in range(6))
        self.assertEqual(loop.decide(text, STYLE + NEXT, 'no active agents\n'), [])

    def test_five_task_agents_still_prints_a_seat(self):
        text = ''.join(f'{i}\t{i}\tgrok\tm\thigh\t/w\t/l\tt\t/r\n' for i in range(5))
        self.assertEqual(loop.decide(text, STYLE + NEXT, ''), ['SEAT 5 START 45'])

    def test_a_started_unit_with_no_agent_prints_continue(self):
        started = '<tr data-status="started, no agent running"><td class="nw">52</td><td class="nw">Tier 2.b</td></tr>\n'
        self.assertEqual(loop.decide('', STYLE + started + NEXT, ''), ['ACTION_REQUIRED SEAT 0 CONTINUE 52'])

    def test_continue_beats_start(self):
        started = '<tr data-status="started, no agent running"><td class="nw">52</td><td class="nw">Tier 2.b</td></tr>\n'
        self.assertEqual(loop.decide(ACTIVE, STYLE + NEXT + started, ''), ['ACTION_REQUIRED SEAT 1 CONTINUE 52'])

    def test_a_live_unit_is_not_continued(self):
        started = '<tr data-status="started, no agent running"><td class="nw">42</td><td class="nw">Tier 2</td></tr>\n'
        self.assertEqual(loop.decide(ACTIVE, STYLE + started + NEXT, ''), ['SEAT 1 START 45'])

    def test_a_paused_started_unit_is_not_continued(self):
        started = '<tr data-status="started, no agent running"><td class="nw">52</td><td class="nw">Tier 2.b</td></tr>\n'
        with mock.patch.object(loop, 'paused_ids', return_value={'52'}):
            self.assertEqual(loop.decide('', STYLE + started + NEXT, ''), ['SEAT 0 START 45'])

    def test_a_stranded_unit_prints_at_once_and_again_after_the_repeat(self):
        lines, last = loop.continue_alarms(['52'], 1000, {})
        self.assertEqual(lines, ['ACTION_REQUIRED CONTINUE 52'])
        quiet, last = loop.continue_alarms(['52'], 1000 + loop.CONTINUE_REPEAT - 1, last)
        self.assertEqual(quiet, [])
        again, last = loop.continue_alarms(['52'], 1000 + loop.CONTINUE_REPEAT, last)
        self.assertEqual(again, ['ACTION_REQUIRED CONTINUE 52'])
        done, last = loop.continue_alarms([], 2000, last)
        self.assertEqual((done, last), ([], {}))

    def test_nudge_lines_are_kept_and_the_status_line_is_not(self):
        self.assertEqual(loop.decide(ACTIVE, NEXT, NUDGE), [
            'SEAT 1 START 45',
            'NUDGE 94 bbb: combine related searches into one command (11 single searches in 10 min)',
        ])

    def test_header_and_blanks_are_skipped(self):
        self.assertEqual(loop.task_rows('# id\tunit\n\n\nu1\t42\n'), 1)

    def _grok_row(self, root, aid, unit, events):
        session = os.path.join(root, 'encoded', aid)
        os.makedirs(session, exist_ok=True)
        with open(os.path.join(session, 'events.jsonl'), 'w', encoding='utf-8') as fh:
            fh.write(events)
        notes = os.path.join(root, aid + '.log')
        with open(os.path.join(notes), 'w', encoding='utf-8') as fh:
            fh.write('notes\n')
        return (
            f'{aid}\t{unit}\tgrok\tgrok-4.7\thigh\t/slot\t{notes}\t'
            '2026-11-07T23:08:20+00:00\t/report\n'
        )

    def _with_sessions(self, root, check):
        old = os.environ.get('POUTINE_GROK_SESSIONS')
        os.environ['POUTINE_GROK_SESSIONS'] = root
        try:
            check()
        finally:
            if old is None:
                os.environ.pop('POUTINE_GROK_SESSIONS', None)
            else:
                os.environ['POUTINE_GROK_SESSIONS'] = old

    def test_a_finished_grok_session_is_continued_while_its_row_remains(self):
        """a notes-file log used to keep the row live, so CONTINUE never printed."""
        ended = '01a1b844-aa6c-71c1-9d24-1f96e5277765'
        header = '# id\tunit\tharness\tmodel\teffort\tworktree\tlog\tlaunched\treport\n'
        started = '<tr data-status="started, no agent running"><td class="nw">52</td><td class="nw">Tier 2.b</td></tr>\n'
        with tempfile.TemporaryDirectory() as root:
            active = header + self._grok_row(
                root, ended, '52',
                '{"type":"turn_started","model_id":"grok-4.7"}\n{"type":"turn_ended"}\n')

            def check():
                self.assertEqual(loop.task_rows(active), 0)
                self.assertEqual(
                    loop.decide(active, STYLE + started + NEXT, ''),
                    ['ACTION_REQUIRED SEAT 0 CONTINUE 52'])

            self._with_sessions(root, check)

    def test_a_grok_session_that_has_not_ended_blocks_continue(self):
        live = '01a1b979-2784-71b3-b43a-a8cc12e26018'
        header = '# id\tunit\tharness\tmodel\teffort\tworktree\tlog\tlaunched\treport\n'
        started = '<tr data-status="started, no agent running"><td class="nw">52</td><td class="nw">Tier 2.b</td></tr>\n'
        with tempfile.TemporaryDirectory() as root:
            active = header + self._grok_row(root, live, '52', '{"type":"turn_started","model_id":"grok-4.7"}\n')

            def check():
                self.assertEqual(loop.task_rows(active), 1)
                self.assertEqual(loop.decide(active, STYLE + started + NEXT, ''), ['SEAT 1 START 45'])

            self._with_sessions(root, check)

    def test_one_live_row_keeps_the_unit_when_another_session_has_ended(self):
        ended, live = '01a1b844-aa6c-71c1-9d24-1f96e5277765', '01a1b979-2784-71b3-b43a-a8cc12e26018'
        header = '# id\tunit\tharness\tmodel\teffort\tworktree\tlog\tlaunched\treport\n'
        started = '<tr data-status="started, no agent running"><td class="nw">52</td><td class="nw">Tier 2.b</td></tr>\n'
        with tempfile.TemporaryDirectory() as root:
            active = header + self._grok_row(
                root, ended, '52',
                '{"type":"turn_started","model_id":"grok-4.7"}\n{"type":"turn_ended"}\n')
            active += self._grok_row(root, live, '52', '{"type":"turn_started","model_id":"grok-4.7"}\n')

            def check():
                self.assertEqual(loop.task_rows(active), 1)
                self.assertIn('52', loop.live_units(active))
                self.assertEqual(loop.decide(active, STYLE + started + NEXT, ''), ['SEAT 1 START 45'])

            self._with_sessions(root, check)

    def test_finished_sessions_do_not_fill_the_seat_cap(self):
        header = '# id\tunit\tharness\tmodel\teffort\tworktree\tlog\tlaunched\treport\n'
        with tempfile.TemporaryDirectory() as root:
            rows = ''
            for i in range(6):
                aid = f'01a1b844-aa6c-71c1-9d24-1f96e52777{i:02d}'
                rows += self._grok_row(
                    root, aid, str(i),
                    '{"type":"turn_started","model_id":"grok-4.7"}\n{"type":"turn_ended"}\n')
            active = header + rows

            def check():
                self.assertEqual(loop.task_rows(active), 0)
                self.assertEqual(loop.decide(active, STYLE + NEXT, ''), ['SEAT 0 START 45'])

            self._with_sessions(root, check)


class FlakeMail(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.mail = os.path.join(self.tmp.name, 'mail')
        self.seen = os.path.join(self.tmp.name, 'state', 'flake-seen.txt')
        os.makedirs(self.mail)
        os.makedirs(os.path.dirname(self.seen))

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, name, text):
        with open(os.path.join(self.mail, name), 'w', encoding='utf-8') as fh:
            fh.write(text)

    def test_the_first_read_records_existing_mail_and_stays_quiet(self):
        self.write('52-flake-1.md', 'Rerun passed with no code change.\n- src/tests/chat.ui.test.tsx\n')
        self.assertEqual(loop.new_flake_lines(self.mail, self.seen, ''), [])
        with open(self.seen, encoding='utf-8') as fh:
            self.assertEqual(fh.read(), '52-flake-1.md\n')
        self.assertEqual(loop.new_flake_lines(self.mail, self.seen, ''), [])

    def test_a_new_agent_flake_reprints_until_the_unit_names_the_path(self):
        open(self.seen, 'w', encoding='utf-8').close()
        self.write('tip-old.md', 'a real failure, not a flake\n')
        self.write('AR-flake-1.md', 'Rerun of those two tests alone passed with no code change.\n- src/tests/chat.ui.test.tsx\n- src/tests/object-workflows-2.test.tsx\n')
        want = [
            'FLAKE AR-flake-1.md src/tests/chat.ui.test.tsx',
            'FLAKE AR-flake-1.md src/tests/object-workflows-2.test.tsx',
        ]
        self.assertEqual(loop.new_flake_lines(self.mail, self.seen, ''), want)
        self.assertEqual(loop.new_flake_lines(self.mail, self.seen, ''), want)
        units = 'the unit covers src/tests/chat.ui.test.tsx only\n'
        self.assertEqual(loop.new_flake_lines(self.mail, self.seen, units), [
            'FLAKE AR-flake-1.md src/tests/object-workflows-2.test.tsx',
        ])
        units += 'src/tests/object-workflows-2.test.tsx\n'
        self.assertEqual(loop.new_flake_lines(self.mail, self.seen, units), [])
        with open(self.seen, encoding='utf-8') as fh:
            recorded = fh.read()
        self.assertIn('AR-flake-1.md', recorded)
        self.assertIn('tip-old.md', recorded)

    def test_an_after_all_unit_waits_for_every_other_row(self):
        running = '<tr data-status="in progress"><td class="nw">52</td><td class="nw">Tier 2.b</td></tr>\n'
        waiting = '<tr data-status="not started"><td class="nw">102a</td><td class="nw">Tier 3</td></tr>\n'
        linux = '<tr data-status="not started"><td class="nw">LINUX</td><td class="nw">Workflow</td></tr>\n'
        with mock.patch.object(loop, 'after_all_ids', return_value={'LINUX'}):
            self.assertIsNone(loop.next_not_started(running + linux))
        with mock.patch.object(loop, 'after_all_ids', return_value={'LINUX'}), \
             mock.patch.object(loop, 'paused_ids', return_value={'102a'}):
            self.assertIsNone(loop.next_not_started(waiting + linux))

    def test_an_after_all_unit_starts_when_every_other_row_is_done_or_dropped(self):
        page = (
            '<tr data-status="done"><td class="nw">21</td><td class="nw">Tier 4</td></tr>\n'
            '<tr data-status="dropped"><td class="nw">52-scope</td><td class="nw">Tier 2.b</td></tr>\n'
            '<tr data-status="not started"><td class="nw">LINUX</td><td class="nw">Workflow</td></tr>\n'
        )
        with mock.patch.object(loop, 'after_all_ids', return_value={'LINUX'}):
            self.assertEqual(loop.next_not_started(page), 'LINUX')

    def test_a_tip_gate_candidate_prints_and_a_real_failure_does_not(self):
        open(self.seen, 'w', encoding='utf-8').close()
        self.write('tip-abc-failure.md', 'Run alone twice on the same tip: both passed (a flake candidate: declare its FLAKE fix unit)\n- src/tests/object-workflows-links.test.tsx\n')
        self.write('tip-def-failure.md', 'Run alone twice on the same tip: it failed again (a real failure)\n- src/tests/object-workflows-links.test.tsx\n')
        self.assertEqual(loop.new_flake_lines(self.mail, self.seen, ''), [
            'FLAKE tip-abc-failure.md src/tests/object-workflows-links.test.tsx',
        ])


class SessionView(unittest.TestCase):
    def test_a_live_port_is_left_alone(self):
        def popen(*_args, **_kwargs):
            raise AssertionError('started')

        self.assertIsNone(loop.ensure_session_view(popen=popen, up=lambda: True))

    def test_a_closed_port_starts_serve(self):
        with tempfile.TemporaryDirectory() as directory:
            serve = os.path.join(directory, 'serve.py')
            open(serve, 'w', encoding='utf-8').close()
            seen = []

            def popen(argv, **kwargs):
                seen.append((argv, kwargs))
                return 'child'

            with mock.patch.object(loop, 'VIEWER_DIR', directory):
                result = loop.ensure_session_view(popen=popen, up=lambda: False)
            self.assertEqual(result, 'child')
            self.assertEqual(seen[0][0][1:], ['-u', serve])
            self.assertEqual(seen[0][1]['cwd'], directory)
            self.assertIs(seen[0][1]['start_new_session'], True)
            self.assertTrue(os.path.exists(os.path.join(directory, 'serve.log')))

    def test_a_missing_serve_does_not_start(self):
        with tempfile.TemporaryDirectory() as directory:
            def popen(*_args, **_kwargs):
                raise AssertionError('started')

            with mock.patch.object(loop, 'VIEWER_DIR', directory):
                self.assertIsNone(loop.ensure_session_view(popen=popen, up=lambda: False))


if __name__ == '__main__':
    unittest.main()
