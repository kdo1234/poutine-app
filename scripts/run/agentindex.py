"""agentindex.py - the index of the agents that ran before the cutover (logs/agents/index.tsv).

Before the cutover nothing recorded an agent's unit, worktree or model at launch: the old status page found the unit
in the launch description (or the prompt's "You are X"), the worktree in the prompt, and the effort in the
transcript's .meta.json. This reads them that way once, for each Claude Code transcript (<id>.output, a link to the
JSON-lines file, with <id>.meta.json beside it), and writes registry rows (runlib.AGENT_COLUMNS) that plan-status.py
and agent-efficiency.py then read like any row launch.py writes."""
import json
import os
import re

import runlib

ID = r'S\d+[a-z]?|H\d+|\d+(?:\.\d+)?[a-z]?'
DESC = [r'^Merge agent\b()',                                         # Merge agent: batch 22 and later
        rf'^Side (?:batch|fixes) ({ID})\b',                           # Side batch S14b: ..., Side fixes S2a: ...
        rf'^Item ({ID})\b',                                           # Item 32b: ...
        rf'^(?:(?:Tier|Wave) \d+: )?[Pp]lan items? ((?:{ID})(?:\+(?:{ID}))*)\b',  # Tier 1: plan item 19, Wave 2: plan items 12.1+12.2
        rf'^({ID}):']                                                 # S24c: fix racy ownership test


def units_from_description(desc, prompt):
    """the unit ids an agent works on, from its launch description, else its prompt's "You are X"; MERGE for a merge agent"""
    for rx in DESC:
        m = re.search(rx, desc or '')
        if m: return m.group(1).split('+') if m.group(1) else ['MERGE']
    m = re.match(rf'You are ({ID})\b', prompt or '')
    if m: return [m.group(1)]
    if re.match(r'You are the merge agent', prompt or ''): return ['MERGE']
    return []


def prompt_text(rec):
    c = ((rec or {}).get('message') or {}).get('content') or ''
    if isinstance(c, list): c = ' '.join(x.get('text', '') for x in c if isinstance(x, dict))
    return c


def worktree_of(prompt, worktrees, repo, extra=''):
    """the slot worktree a prompt names (`in /path`, else the longest worktree path it mentions)"""
    m = re.search(r'\bin `?(/[^\s`,()]+)', prompt)
    if m and os.path.realpath(m.group(1).rstrip('.')) in worktrees: return os.path.realpath(m.group(1).rstrip('.'))
    hay = prompt + extra
    for w in sorted(worktrees, key=len, reverse=True):
        if w != os.path.realpath(repo) and re.search(re.escape(w) + r'(?![\w.-])', hay): return w
    return ''


def worktrees(repo):
    out = set()
    for line in runlib.split_lines((runlib.git(repo, 'worktree', 'list', '--porcelain') or '')):
        if line.startswith('worktree '): out.add(os.path.realpath(line[9:]))
    return out


def index_rows(transcript_dirs, repo, overrides=None, merge_brief=''):
    """[(transcript path, meta path or None, rows)] for every <id>.output in the dirs; overrides: {agent id: unit}
    from the old active-agents.txt, used when the description names no unit"""
    overrides = overrides or {}
    wts = worktrees(repo)
    out = []
    for d in transcript_dirs:
        for name in sorted(os.listdir(d)) if os.path.isdir(d) else []:
            if not name.endswith('.output'): continue
            aid, path = name[:-7], os.path.join(d, name)
            log = runlib.read_claude(path)
            if log is None or not isinstance(log.first, dict) or 'agentId' not in log.first: continue
            real = os.path.realpath(path)
            meta_path = re.sub(r'\.(jsonl|output)$', '.meta.json', real)
            try:
                with open(meta_path, encoding='utf-8') as f: meta = json.load(f) or {}
            except (OSError, ValueError): meta, meta_path = {}, None
            prompt = prompt_text(log.first)
            units = units_from_description(meta.get('description', ''), prompt) or ([overrides[aid]] if aid in overrides else ['-'])
            wt = worktree_of(prompt, wts, repo, '\n' + merge_brief if 'MERGE' in units else '')
            rows = [{'id': aid, 'unit': u, 'harness': 'claude', 'model': log.model, 'effort': meta.get('effort') or log.effort,
                     'worktree': wt, 'log': '', 'launched': log.first.get('timestamp', ''), 'report': ''} for u in units]
            out.append((real, meta_path, rows))
    return out
