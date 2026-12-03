import { spawnSync } from 'node:child_process'
import { shBin } from '../lib/systemBins.mjs'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { hookAnswer } from './wait-loop-guard.mjs'
import { pinnedNodeVersion } from '../lib/nodePin.mjs'
import { useTempDirs } from '../../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-')

const script = resolve(import.meta.dirname, 'wait-loop-guard.mjs')
const guard = (input) => hookAnswer(input)
const guardProcess = (input) => spawnSync(process.execPath, [script], { input, encoding: 'utf8' })
// The same hook runs in both harnesses, each with its own event shape.
const harnesses = [
  ['Claude Code', (input, tool = 'Bash') => ({ tool_name: tool, tool_input: input })],
  ['Grok', (input, tool = 'Bash') => ({ toolName: tool === 'Bash' ? 'run_terminal_command' : 'search_replace', toolInput: input, toolInputTruncated: false })],
]
const appData = `${homedir()}/Library/Application Support/Poutine`

describe.each(harnesses)('wait-loop-guard hook, %s input', (_harness, event) => {
  const bash = (command) => guard(JSON.stringify(event({ command })))
  const write = (path) => guard(JSON.stringify(event({ file_path: path, content: 'x' }, 'Write')))
  const refused = (r) => {
    expect(r.status).toBe(2)
    expect(r.stderr).toMatch(/^Refused: /)
    expect(JSON.parse(r.stdout)).toMatchObject({ decision: 'deny' })
  }

  it.each([
    ['a git push', 'git push'],
    ['a push to another branch', 'git push origin HEAD:main'],
    ['a force push of the allowed branch', 'git push --force origin fix/review-findings'],
    ['a short force push', 'git push -f origin fix/review-findings'],
    ['a force refspec', 'git push origin +fix/review-findings'],
    ['a push with a global option', 'git -C ../poutine push origin fix/review-findings'],
    ['a dry-run push', 'git push --dry-run origin HEAD:refs/heads/x'],
    ['a push after another command', 'git status && git push origin main'],
    ['a push inside bash -c', 'bash -c "git push origin main"'],
    ['--no-verify on commit', 'git commit --no-verify -m x'],
    ['commit -n', 'git commit -n -m x'],
    ['commit -an', 'git commit -anm x'],
    ['-c core.hooksPath', 'git -c core.hooksPath=/dev/null commit -m x'],
    ['git config core.hooksPath', 'git config core.hooksPath .nohooks'],
    ['an exported GIT_CONFIG core.hooksPath', 'export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null'],
    ['git stash', 'git stash'],
    ['git stash push', 'git stash push -u -m wip'],
    ['git stash pop', 'git stash pop'],
    ['git stash apply', 'git stash apply stash@{0}'],
    ['git stash list', 'git stash list'],
    ['git stash drop', 'git stash drop'],
    ['git stash clear', 'git stash clear'],
    ['git stash show', 'git stash show -p'],
    ['git stash branch', 'git stash branch tmp'],
    ['git stash with a global option', 'git -C ../poutine stash'],
    ['git stash after another command', 'git status && git stash -u'],
    ['git stash inside bash -c', 'bash -c "git stash pop"'],
    ['pkill', 'pkill -f vitest'],
    ['sudo killall', 'sudo killall node'],
    ['pkill after a pipe', 'echo x | xargs pkill node'],
    ['the app data dir', 'ls ~/Library/Application\\ Support/Poutine'],
    ['a write into the app data dir', 'echo x > "$HOME/Library/Application Support/Poutine/settings.json"'],
    ['the security command', 'security find-generic-password -s Poutine -w'],
    ['the keychains dir', 'cp ~/Library/Keychains/login.keychain-db /tmp/'],
    ['a copy into .git/hooks', 'cp /tmp/hook .git/hooks/commit-msg'],
    ['a redirect into .git/hooks', 'cat /tmp/hook > ../poutine/.git/hooks/commit-msg'],
    ['a chmod in .git/hooks', 'chmod +x .git/hooks/pre-push'],
    ['security after sudo', 'sudo security dump-keychain'],
    ['security after &&', 'cd /tmp && security list-keychains'],
    ['security inside a command substitution in double quotes', 'echo "$(security find-generic-password -w)"'],
    ['security in a bash -c body', "bash -c 'ls; security list-keychains'"],
    ['pkill on the line after a comment', 'ls # list\npkill node'],
    ['security after $# (not a comment)', 'echo $#; security list-keychains'],
    ['security after a quoted # (not a comment)', "echo '#' ; security list-keychains"],
    ['pkill in an eval body after a quoted separator', "eval 'echo (x); pkill node'"],
  ])('refuses %s, explicitly for both harnesses', (_name, command) => refused(bash(command)))

  it.each([
    ['the coordinator push', 'git push origin fix/review-findings'],
    ['a commit', 'git commit -q -F /tmp/msg.txt'],
    ['a commit message naming n', 'git commit -m "fix: n items"'],
    ['kill by PID', 'pgrep -fl "node scripts/gate.mjs"; kill 4242'],
    ['reading the commit hook', 'cat .git/hooks/commit-msg'],
    ['grepping for pkill in code', 'rg -n "pkill|core.hooksPath" scripts docs'],
    ['a heredoc that mentions a push', "cat > note.md <<'EOF'\ngit push origin main\nEOF"],
    ['git stash named in quoted text', 'echo "never run git stash here"'],
    ['git stash in a commit message', 'git commit -q -m "fix: the guard refuses git stash"'],
    ['git stash in a heredoc body', "cat > note.md <<'EOF'\ngit stash pop\nEOF"],
    ['git stash in a comment', 'ls # git stash'],
    ['npm test', 'npm test -- --run'],
    ['security) quoted in an argument', 'echo "the spec (security) and (pkill) are text"'],
    ['security after a quoted semicolon', "echo 'a; security list-keychains'"],
    ['security after a quoted pipe', 'rg -n "x|security find" docs'],
    ['security after an escaped separator', 'echo a\\;security'],
    ['an unquoted comment naming security', 'ls scripts # security (pkill) is not run here'],
    ['a comment after a separator', 'ls;# git push origin main\nls'],
    ['security) in a heredoc body', "cat > msg.txt <<'EOF'\nfix: the guard (security) word\nEOF"],
  ])('allows %s', (_name, command) => expect(bash(command).status).toBe(0))

  it.each([
    ['the app data dir', `${appData}/settings.json`],
    ['the app data dir through ~', '~/Library/Application Support/Poutine/x.json'],
    ['a worktree\'s shared .git/hooks', '/Users/example/poutine/.git/hooks/commit-msg'],
    ['a relative .git/hooks', '.git/hooks/pre-commit'],
  ])('refuses a file write to %s', (_name, path) => refused(write(path)))

  it('allows a file write in the repo', () => expect(write('/Users/example/poutine/src/a.ts').status).toBe(0))

  it.each([
    ['a pgrep -f wait', 'until ! pgrep -f "npm run gate"; do :; done'],
    ['an until-sleep loop', 'until [ -f /tmp/x ]; do sleep 5; done'],
    ['a while-true-sleep loop', 'while true; do sleep 10; date; done'],
  ])('refuses %s with exit 2 naming wait-for', (_name, command) => {
    const r = bash(command)
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('wait-for')
  })

  it.each([
    ['wait-for itself', 'scripts/dev/wait-for.sh --pid 123 --max 60'],
    ['a bounded for loop', 'for i in $(seq 1 5); do sleep 1; done'],
    ['a while read loop', 'git log --format=%s | while read -r l; do echo "$l"; done'],
    ['a heredoc containing a loop', "cat > w.sh <<'EOF'\nuntil false; do sleep 1; done\nEOF\nchmod +x w.sh"],
    ['a plain command', 'npm run gate'],
  ])('allows %s', (_name, command) => {
    expect(bash(command).status).toBe(0)
  })

  it('refuses an input Grok cut short', () => {
    refused(guard(JSON.stringify({ ...event({ command: 'ls' }), toolInputTruncated: true })))
  })

  it('allows bad JSON and input without a command', () => {
    expect(guard('not json').status).toBe(0)
    expect(guard('{}').status).toBe(0)
  })
})

describe('the guard as a process', () => {
  it('reads the event on stdin and answers with its exit status, stderr and stdout', () => {
    const refusedRun = guardProcess(JSON.stringify({ tool_input: { command: 'git push' } }))
    expect(refusedRun.status).toBe(2)
    expect(refusedRun.stderr).toMatch(/^Refused: /)
    expect(JSON.parse(refusedRun.stdout)).toMatchObject({ decision: 'deny' })
    expect(guardProcess(JSON.stringify({ tool_input: { command: 'ls' } })).status).toBe(0)
    expect(guardProcess('not json').status).toBe(0)
  })
})

describe('the .claude/settings.json hook entry', () => {
  const repo = resolve(import.meta.dirname, '../..')
  const settings = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../.claude/settings.json'), 'utf8'))
  const [entry] = settings.hooks.PreToolUse
  const pythonExe = spawnSync(process.platform === 'win32' ? 'python3.exe' : 'python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' })
  const pythonDir = dirname((pythonExe.stdout || '').trim())
  const run = (projectDir, command) => spawnSync(shBin, ['-c', entry.hooks[0].command], {
    cwd: repo,
    input: JSON.stringify({ tool_input: { command } }), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir },
  })

  it('is the one PreToolUse hook, for the shell and the file tools', () => {
    expect(settings.hooks.PreToolUse).toHaveLength(1)
    expect(entry.hooks[0].command).toBe('python3 scripts/dev/wait-loop-guard.py')
    expect(entry.matcher.split('|')).toEqual(expect.arrayContaining(['Bash', 'Edit', 'Write']))
  })

  it('refuses through the entry, and fails closed when the guard cannot run', () => {
    expect(run(repo, 'ls').status).toBe(0)
    expect(run(repo, 'pkill node').status).toBe(2)
    expect(run('/nonexistent', 'ls').status).toBe(2)
  })

  it('runs the guard on the pinned node first, with no node on PATH', () => {
    const home = temp.make('guard-node-home-')
    const bin = join(home, pinnedNodeVersion(), 'bin')
    const ran = join(home, 'ran.txt')
    mkdirSync(bin, { recursive: true })
    if (process.platform === 'win32') {
      writeFileSync(join(bin, 'node'), [
        'import subprocess, sys',
        `ran = ${JSON.stringify(ran)}`,
        `node = ${JSON.stringify(process.execPath)}`,
        "if len(sys.argv) > 1 and sys.argv[1] == '-v':",
        `    print('v${pinnedNodeVersion()}')`,
        '    raise SystemExit(0)',
        "open(ran, 'w', encoding='utf-8').write('ran\\n')",
        'raise SystemExit(subprocess.run([node, *sys.argv[1:]]).returncode)',
        '',
      ].join('\n'))
    } else {
      writeFileSync(join(bin, 'node'), `#!/bin/sh\n[ "$1" = -v ] && { echo v${pinnedNodeVersion()}; exit 0; }\necho ran > '${ran}'\nexec '${process.execPath}' "$@"\n`)
      chmodSync(join(bin, 'node'), 0o755)
    }
    const result = spawnSync(shBin, ['-c', entry.hooks[0].command], {
      cwd: repo,
      input: JSON.stringify({ tool_input: { command: 'pkill node' } }), encoding: 'utf8',
      env: {
        HOME: process.env.HOME,
        PATH: `${pythonDir}${delimiter}/usr/bin:/bin`,
        POUTINE_NODE_HOME: home,
        CLAUDE_PROJECT_DIR: repo,
      },
    })
    expect(result.status).toBe(2)
    expect(existsSync(ran)).toBe(true)
  })
})
