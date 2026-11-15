// Behaviour test for scripts/git-hooks/commit-msg: pick_mode in a temp repo with a fake npm.
import { describe, it, expect, afterAll } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { bashBin } from '../lib/systemBins.mjs';
import { gitBin } from '../lib/gitBin.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync, existsSync, statSync, openSync, readSync, readdirSync, copyFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const HOOK_SRC = path.resolve(import.meta.dirname, 'commit-msg');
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
  writeFileSync(path.join(bin, 'npm'), '#!/bin/bash\necho "$@" >> "$FAKE_NPM_LOG"\nexit 0\n');
  chmodSync(path.join(bin, 'npm'), 0o755);
  const version = process.version.slice(1);
  writeFileSync(path.join(repo, '.node-version'), `${version}\n`);
  symlinkSync(path.resolve(import.meta.dirname, '..', 'dev', 'node-pin.sh'), path.join(repo, 'scripts', 'dev', 'node-pin.sh'));
  const nodeHome = path.join(root, 'node-home');
  if (pinned) { mkdirSync(path.join(nodeHome, version, 'bin'), { recursive: true }); symlinkSync(process.execPath, path.join(nodeHome, version, 'bin', 'node')); }
  const env = { ...process.env, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, POUTINE_NODE_HOME: nodeHome, POUTINE_RUN_DIR: path.join(root, 'run'),
    FAKE_NPM_LOG: path.join(root, 'npm.log'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const git = (...a) => execFileSync(gitBin, a, { cwd: repo, env, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ scripts: { 'gate:quick': 'x', gate: 'x' } }));
  writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n');
  git('add', '-A'); git('commit', '-q', '-m', 'init');
  return { root, repo, env, git };
}

// Runs the hook for a staged change on `branch` with `message`; returns the mode logged.
function runHook({ branch, message, inRebase = false, pinned = true }) {
  const { root, repo, env, git } = setup({ pinned });
  git('checkout', '-q', '-b', branch);
  writeFileSync(path.join(repo, 'a.txt'), 'x');
  git('add', 'a.txt');
  if (inRebase) mkdirSync(path.join(repo, '.git', 'rebase-merge'));
  // The hook puts /opt/homebrew/bin first on PATH, which would hide the fake npm: run a copy that keeps PATH.
  const HOOK = path.join(root, 'commit-msg');
  writeFileSync(HOOK, readFileSync(HOOK_SRC, 'utf8').replace(/^export PATH=.*$/m, ':'));
  const msgFile = path.join(root, 'msg');
  writeFileSync(msgFile, message);
  const r = spawnSync(bashBin, [HOOK, msgFile], { cwd: repo, env, encoding: 'utf8' });
  if (process.env.HOOK_DEBUG) console.error(r.stderr);
  const log = readFileSync(path.join(repo, '.git', 'gate-mode.log'), 'utf8');
  const mode = /mode=(quick|full) kind=/.exec(log)?.[1];
  const npm = existsSync(env.FAKE_NPM_LOG) ? readFileSync(env.FAKE_NPM_LOG, 'utf8').trim() : '';
  return { rc: r.status, mode, npm, log, stderr: r.stderr };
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
    expect(r.rc).toBe(0);
    expect(r.mode).toBe(mode);
    expect(r.npm.startsWith(mode === 'quick' ? 'run gate:quick' : 'run gate')).toBe(true);
    if (mode === 'full') expect(r.npm).not.toContain('gate:quick');
  });

  it('without the pinned node the commit stops before any gate and names the install command', () => {
    const r = runHook({ branch: 'item/12a', message: item('12a'), pinned: false });
    expect(r.rc).toBe(1);
    expect(r.npm).toBe('');
    expect(r.log).toContain('BLOCKED no-pinned-node');
    expect(r.stderr).toContain('install it with scripts/dev/node-pin.sh');
  });

  it('a rebase in progress is full', () => {
    const r = runHook({ branch: 'item/12a', message: item('12a'), inRebase: true });
    expect(r.mode).toBe('full');
  });
});

describe('install-commit-hook.sh', () => {
  it('replaces the hook atomically in a temp repo: new inode, an open reader keeps the old content, no temp left', () => {
    const { root, repo, env, git } = setup();
    mkdirSync(path.join(repo, 'scripts', 'git-hooks'), { recursive: true });
    mkdirSync(path.join(repo, 'scripts', 'dev'), { recursive: true });
    const script = path.join(repo, 'scripts', 'dev', 'install-commit-hook.sh');
    copyFileSync(path.resolve(import.meta.dirname, '..', 'dev', 'install-commit-hook.sh'), script);
    writeFileSync(path.join(repo, 'scripts', 'git-hooks', 'commit-msg'), '#!/bin/bash\necho new\n');
    const hooks = path.join(repo, '.git', 'hooks');
    mkdirSync(hooks, { recursive: true });
    const dst = path.join(hooks, 'commit-msg');
    writeFileSync(dst, '#!/bin/bash\necho old\n');
    const before = statSync(dst).ino;
    const reader = openSync(dst, 'r');
    const r = spawnSync(bashBin, [script, '--yes'], { cwd: repo, env, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(statSync(dst).ino).not.toBe(before);
    expect(readFileSync(dst, 'utf8')).toContain('echo new');
    expect(statSync(dst).mode & 0o111).not.toBe(0);
    const buf = Buffer.alloc(64);
    const n = readSync(reader, buf, 0, 64, 0);
    expect(buf.toString('utf8', 0, n)).toContain('echo old');
    expect(readdirSync(hooks).filter((f) => f.startsWith('.commit-msg.'))).toEqual([]);
    expect(root).toBeTruthy(); void git;
  });
});
