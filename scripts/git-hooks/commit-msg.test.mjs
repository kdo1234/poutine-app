// Behaviour test for scripts/git-hooks/commit_msg.py, the one commit hook on macOS, Linux and Windows:
// temp repos with a fake npm. The same cases run on every OS.
import { describe, it, expect, afterAll } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { gitBin } from '../lib/gitBin.mjs';
import { directoryKeepsFileModes } from '../../electron/atomicWrite.ts';
import { hostPlatform } from '../../electron/platform/host.ts';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync, existsSync, statSync, openSync, readSync, readdirSync, copyFileSync, symlinkSync, readlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const windows = hostPlatform() === 'win32';
// The fixture replaces PATH, so the hook and the installer are started by absolute path. On Windows the
// installed hook's `#!/usr/bin/env python` line needs Python on that PATH too.
const pythonBin = spawnSync(windows ? 'python' : 'python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).stdout.trim();
if (!pythonBin) throw new Error('python was not found');

const HOOK = path.resolve(import.meta.dirname, 'commit_msg.py');
const INSTALLER = path.resolve(import.meta.dirname, '..', 'dev', 'install_commit_hook.py');
const roots = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

// A temp repo with a fake npm and the real scripts/dev/node-pin.sh. PATH holds no node: the hook's node is the
// pinned one (POUTINE_NODE_HOME/<.node-version>/bin/node, a link to this test's node) unless `pinned` is false.
function setup({ pinned = true } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'hook-test-'));
  roots.push(root);
  const repo = path.join(root, 'repo');
  const bin = path.join(root, 'bin');
  mkdirSync(repo); mkdirSync(bin); mkdirSync(path.join(repo, 'node_modules')); mkdirSync(path.join(repo, 'scripts', 'dev'), { recursive: true });
  if (windows) {
    writeFileSync(path.join(bin, 'npm'), "import glob, os, sys\nopen(os.environ['FAKE_NPM_LOG'], 'a', encoding='utf-8', newline='\\n').write(' '.join(sys.argv[1:]) + '\\n')\nopen(os.environ['FAKE_NPM_LOG'] + '.locks', 'w').write(str(len(glob.glob(os.path.join(os.environ.get('POUTINE_RUN_DIR', os.sep), 'gate-wt', '*.lock')))))\nsys.exit(int(os.environ.get('FAKE_NPM_EXIT', '0')))\n");
  } else {
    writeFileSync(path.join(bin, 'npm'), '#!/bin/bash\necho "$@" >> "$FAKE_NPM_LOG"\nshopt -s nullglob\nlocks=("$POUTINE_RUN_DIR"/gate-wt/*.lock)\necho "${#locks[@]}" > "$FAKE_NPM_LOG.locks"\nexit "${FAKE_NPM_EXIT:-0}"\n');
    chmodSync(path.join(bin, 'npm'), 0o755);
  }
  const version = process.version.slice(1);
  writeFileSync(path.join(repo, '.node-version'), `${version}\n`);
  symlinkSync(path.resolve(import.meta.dirname, '..', 'dev', 'node-pin.sh'), path.join(repo, 'scripts', 'dev', 'node-pin.sh'));
  symlinkSync(path.resolve(import.meta.dirname, '..', 'dev', 'node_pin.py'), path.join(repo, 'scripts', 'dev', 'node_pin.py'));
  const nodeHome = path.join(root, 'node-home');
  if (pinned) {
    mkdirSync(path.join(nodeHome, version, 'bin'), { recursive: true });
    symlinkSync(process.execPath, path.join(nodeHome, version, 'bin', windows ? 'node.exe' : 'node'));
  }
  const nullDevice = windows ? 'NUL' : '/dev/null';
  const pathValue = windows ? [bin, path.dirname(gitBin), path.dirname(pythonBin)].join(path.delimiter) : `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`;
  const env = { ...process.env, PATH: pathValue, POUTINE_NODE_HOME: nodeHome, POUTINE_RUN_DIR: path.join(root, 'run'),
    FAKE_NPM_LOG: path.join(root, 'npm.log'), GIT_CONFIG_GLOBAL: nullDevice, GIT_CONFIG_SYSTEM: nullDevice };
  const git = (...a) => execFileSync(gitBin, a, { cwd: repo, env, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ scripts: { 'gate:quick': 'x', gate: 'x' } }));
  writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n');
  git('add', '-A'); git('commit', '-q', '-m', 'init');
  return { root, repo, env, git };
}

// A repo on `branch` with a.txt staged and `message` in a file outside it.
function stage({ branch, message, pinned = true }) {
  const made = setup({ pinned });
  made.git('checkout', '-q', '-b', branch);
  writeFileSync(path.join(made.repo, 'a.txt'), 'x');
  made.git('add', 'a.txt');
  const msgFile = path.join(made.root, 'msg');
  writeFileSync(msgFile, message);
  return { ...made, msgFile };
}

const snapshotOf = ({ root, repo }) => {
  const gateWt = path.join(root, 'run', 'gate-wt');
  const name = readdirSync(gateWt).find((entry) => entry.startsWith(`${path.basename(repo)}-`) && !entry.endsWith('.lock'));
  return path.join(gateWt, name);
};

function run({ repo, env, msgFile }) {
  const r = spawnSync(pythonBin, ['-B', '-u', HOOK, msgFile], { cwd: repo, env, encoding: 'utf8' });
  if (process.env.HOOK_DEBUG) console.error(r.stderr);
  const logPath = path.join(repo, '.git', 'gate-mode.log');
  if (!existsSync(logPath)) {
    throw new Error(`no gate-mode.log status=${r.status} error=${r.error ?? ''} stderr=${r.stderr ?? ''} stdout=${r.stdout ?? ''}`);
  }
  const log = readFileSync(logPath, 'utf8');
  const mode = /mode=(quick|full) kind=/.exec(log)?.[1];
  const npm = existsSync(env.FAKE_NPM_LOG) ? readFileSync(env.FAKE_NPM_LOG, 'utf8').trim() : '';
  return { rc: r.status, mode, npm, log, stderr: r.stderr };
}

// Runs the hook for a staged change on `branch` with `message`; returns the mode logged.
function runHook({ inRebase = false, ...options }) {
  const made = stage(options);
  if (inRebase) mkdirSync(path.join(made.repo, '.git', 'rebase-merge'));
  return run(made);
}

const item = (id) => `fix: thing\n\nbody\n\nPlan-Item: ${id}\n`;
const done = (id) => `${item(id)}Plan-Item-Done: ${id}\n`;

describe('commit-msg pick_mode', () => {
  it.each([
    ['item/12a intermediate', 'item/12a', item('12a'), 'quick'],
    ['item/FLAKE-A intermediate', 'item/FLAKE-A', item('FLAKE-A'), 'quick'],
    ['side/38.1b intermediate', 'side/38.1b', item('38.1b'), 'quick'],
    ['fix/review-findings intermediate', 'fix/review-findings', item('7'), 'quick'],
    ['Done commit', 'item/12a', done('12a'), 'full'],
    ['batch branch intermediate', 'batch/m1', item('12a'), 'full'],
    ['manual commit', 'item/12a', 'fix: manual\n', 'full'],
  ])('%s -> %s', (_n, branch, message, mode) => {
    const r = runHook({ branch, message });
    expect(r.rc, r.stderr).toBe(0);
    expect(r.mode).toBe(mode);
    expect(r.log, 'the gate ran in the working tree: the snapshot export failed').toContain('where=snapshot ');
    expect(r.npm.startsWith(mode === 'quick' ? 'run gate:quick' : 'run gate')).toBe(true);
    if (mode === 'full') expect(r.npm).not.toContain('gate:quick');
  });

  it('without the pinned node the commit stops before any gate and names the install command', () => {
    const r = runHook({ branch: 'item/12a', message: item('12a'), pinned: false });
    expect(r.rc).toBe(1);
    expect(r.npm).toBe('');
    expect(r.log).toContain('BLOCKED no-pinned-node');
    expect(r.stderr).toContain(windows ? 'install it with scripts/dev/node_pin.py' : 'install it with scripts/dev/node-pin.sh');
  });

  it('a rebase in progress is full', () => {
    const r = runHook({ branch: 'item/12a', message: item('12a'), inRebase: true });
    expect(r.mode).toBe('full');
  });
});

describe('commit-msg snapshot', () => {
  it('runs the gate on a copy that keeps node_modules links, and holds the lock until the gate ends', () => {
    const made = stage({ branch: 'item/12a', message: item('12a') });
    mkdirSync(path.join(made.repo, 'node_modules', 'pkg'));
    writeFileSync(path.join(made.repo, 'node_modules', 'pkg', 'cli.js'), 'cli');
    symlinkSync(path.join('pkg', 'cli.js'), path.join(made.repo, 'node_modules', 'link.js'));
    const r = run(made);
    expect(r.rc, r.stderr).toBe(0);
    const snapshot = snapshotOf(made);
    expect(readlinkSync(path.join(snapshot, 'node_modules', 'link.js'))).toBe(path.join('pkg', 'cli.js'));
    expect(readFileSync(path.join(snapshot, 'a.txt'), 'utf8')).toBe('x');
    expect(readFileSync(`${made.env.FAKE_NPM_LOG}.locks`, 'utf8').trim()).toBe('1');
    expect(readdirSync(path.dirname(snapshot)).filter((entry) => entry.endsWith('.lock'))).toEqual([]);
  });

  it('without POUTINE_RUN_DIR puts the snapshot in the default run dir beside the checkout, never under .git', () => {
    // Vite refuses files under a .git folder: a snapshot there fails every jsdom test file's setup import.
    const made = stage({ branch: 'item/12a', message: item('12a') });
    const { POUTINE_RUN_DIR: _unset, ...env } = made.env;
    const r = run({ ...made, env });
    expect(r.rc, r.stderr).toBe(0);
    expect(r.log, 'the gate ran in the working tree: the snapshot export failed').toContain('where=snapshot ');
    const where = /where=snapshot (\S+)/u.exec(r.log)[1];
    expect(realpathSync(path.dirname(where))).toBe(realpathSync(path.join(`${made.repo}-run`, 'gate-wt')));
    expect(where.split(/[\\/]/u)).not.toContain('.git');
    expect(readFileSync(path.join(where, 'a.txt'), 'utf8')).toBe('x');
  });

  it('waits for a live holder of the lock instead of falling back to the working tree', async () => {
    const made = stage({ branch: 'item/12a', message: item('12a') });
    expect(run(made).rc).toBe(0);
    const lock = `${snapshotOf(made)}.lock`;
    mkdirSync(lock);
    writeFileSync(path.join(lock, 'pid'), String(process.pid));
    rmSync(made.env.FAKE_NPM_LOG);
    const child = spawn(pythonBin, ['-B', '-u', HOOK, made.msgFile], { cwd: made.repo, env: made.env, stdio: 'ignore' });
    const exited = new Promise((resolve) => child.on('exit', resolve));
    // Nothing is printed while the hook waits, so give it time in which a hook that does not wait would finish.
    const first = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve('waiting'), 2500))]);
    expect(first).toBe('waiting');
    expect(existsSync(made.env.FAKE_NPM_LOG)).toBe(false);
    rmSync(lock, { recursive: true });
    expect(await exited).toBe(0);
    expect(readFileSync(made.env.FAKE_NPM_LOG, 'utf8')).toContain('gate:quick');
  }, 30_000);
});

describe('install_commit_hook.py', () => {
  // The repo as a clone has it: the tracked hook and installer under scripts/.
  function withSources(made, hookText) {
    mkdirSync(path.join(made.repo, 'scripts', 'git-hooks'), { recursive: true });
    copyFileSync(INSTALLER, path.join(made.repo, 'scripts', 'dev', 'install_commit_hook.py'));
    writeFileSync(path.join(made.repo, 'scripts', 'git-hooks', 'commit_msg.py'), hookText);
  }
  const install = ({ repo, env }) => spawnSync(pythonBin, ['-B', '-u', path.join(repo, 'scripts', 'dev', 'install_commit_hook.py'), '--yes'], { cwd: repo, env, encoding: 'utf8' });

  it.each([
    ['LF', (text) => text],
    ['CRLF', (text) => text.replace(/\r?\n/gu, '\r\n')],
  ])('git runs the installed hook from .git/hooks on a real commit, and a failed gate blocks it (%s source)', (_name, endings) => {
    const made = setup();
    withSources(made, endings(readFileSync(HOOK, 'utf8')));
    made.git('add', '-A'); made.git('commit', '-q', '-m', 'sources');
    const installed = install(made);
    expect(installed.status, installed.stderr).toBe(0);
    made.git('checkout', '-q', '-b', 'item/12a');
    writeFileSync(path.join(made.repo, 'a.txt'), 'x');
    made.git('add', 'a.txt');
    const commit = (extra = {}) => spawnSync(gitBin, ['commit', '-q', '-m', item('12a')], { cwd: made.repo, env: { ...made.env, ...extra }, encoding: 'utf8' });
    const head = () => made.git('rev-parse', 'HEAD').trim();
    const before = head();
    const refused = commit({ FAKE_NPM_EXIT: '1' });
    expect(refused.status, refused.stderr).not.toBe(0);
    expect(refused.stderr).toContain('the quick gate FAILED');
    expect(head()).toBe(before);
    const accepted = commit();
    expect(accepted.status, accepted.stderr).toBe(0);
    expect(head()).not.toBe(before);
    expect(readFileSync(made.env.FAKE_NPM_LOG, 'utf8')).toContain('run gate:quick -- a.txt');
    expect(readFileSync(path.join(made.repo, '.git', 'gate-mode.log'), 'utf8')).toContain('where=snapshot ');
  });

  it('replaces the hook atomically and keeps the old one: new inode, an open reader keeps the old content, no temp left', () => {
    const made = setup();
    withSources(made, '#!/usr/bin/env python3\nprint("new")\n');
    const hooks = path.join(made.repo, '.git', 'hooks');
    mkdirSync(hooks, { recursive: true });
    const dst = path.join(hooks, 'commit-msg');
    writeFileSync(dst, '#!/bin/sh\necho old\n');
    const before = statSync(dst).ino;
    const reader = openSync(dst, 'r');
    const r = install(made);
    expect(r.status, r.stderr).toBe(0);
    expect(statSync(dst).ino).not.toBe(before);
    expect(readFileSync(dst, 'utf8')).toContain('print("new")');
    if (directoryKeepsFileModes(hooks)) expect(statSync(dst).mode & 0o111).not.toBe(0);
    const buf = Buffer.alloc(64);
    const n = readSync(reader, buf, 0, 64, 0);
    expect(buf.toString('utf8', 0, n)).toContain('echo old');
    expect(readdirSync(hooks).filter((f) => f.startsWith('.commit-msg.'))).toEqual([]);
    const backup = readdirSync(hooks).find((f) => f.startsWith('commit-msg.pre-'));
    expect(readFileSync(path.join(hooks, backup), 'utf8')).toContain('echo old');
  });
});
