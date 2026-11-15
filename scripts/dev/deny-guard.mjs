// scripts/dev/deny-guard.mjs - the deny rules of the one PreToolUse hook (scripts/dev/wait-loop-guard.mjs,
// wired in .claude/settings.json and run by Claude Code and by Grok). Grok runs with always-approve and its
// hooks fail open, so these rules are what stops the commands below there (proposal v3.3, "The deny list"):
//
// - every `git push` except exactly `git push origin fix/review-findings` (no options, no force, no refspec);
// - `--no-verify` anywhere, and `git commit -n`, except a `git commit` that carries the maintainer's
//   `--trailer "Gate-Bypass: ..."` (AGENTS.md "Gate bypass");
// - core.hooksPath in a git command or a GIT_CONFIG_* variable (`git -c core.hooksPath=...`, `git config`);
// - `git stash` in every form (the run's rules: never touch stashes);
// - `pkill` and `killall` (kill exact PIDs only);
// - any path under ~/Library/Application Support/Poutine (never touched), and the Keychain: the `security`
//   command and ~/Library/Keychains;
// - `vitest run` with no file argument (an empty test list once ran the whole suite): the gate rule says to run
//   `npx vitest run <files>` for the files you changed (AGENTS.md "Working Rules For Agents");
// - writes to .git/hooks: a shell command naming it that is not a read-only command, and Edit/Write tools on it.
//
// Shell parsing is deliberately simple: quotes are dropped, the command is cut into segments at ; & | ( ) `
// $( and newlines (not inside quotes: a quoted `(security)` is text), an unquoted `# comment` is dropped to the end of its line, and `bash -c`/`sh -c`/`eval` bodies are checked as commands of their own. Heredoc bodies are
// text written to a file, not run, and are skipped.
import { homedir } from 'node:os'
import { stripHeredocs } from './heredocScan.mjs'

const home = homedir()
const appSupport = /(?:~|\$\{?HOME\}?|\/Users\/[^/\s]+)\/Library\/Application Support\/Poutine(?![\w-])/
const keychains = /(?:~|\$\{?HOME\}?|\/Users\/[^/\s]+)\/Library\/Keychains\b/
const gitHooks = /\.git\/hooks(?:\/|\s|$)/
const readOnly = new Set(['cat', 'ls', 'head', 'tail', 'less', 'more', 'grep', 'rg', 'stat', 'file', 'wc', 'diff', 'shasum', 'md5', 'readlink', 'realpath', 'test', '['])
const prefixes = new Set(['sudo', 'env', 'command', 'exec', 'nohup', 'time', 'xargs', 'nice'])
const shells = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh'])

// Separators inside quotes, or escaped, are text, not command boundaries: they are swapped for these private
// characters while the command is cut into segments and swapped back where a body is parsed again.
const MASK = { ';': '\u0001', '&': '\u0002', '|': '\u0003', '(': '\u0004', ')': '\u0005', '\n': '\u0006', '`': '\u0007' }
const UNMASK = Object.fromEntries(Object.entries(MASK).map(([k, v]) => [v, k]))
const unmask = (text) => text.replace(/[\u0001-\u0007]/g, (c) => UNMASK[c])


/** A short `git commit` flag cluster that contains `n` (`-n`, `-an`), which is --no-verify. */
function commitSkipsHook(arg) {
  if (arg.length < 2 || arg[0] !== '-' || arg[1] === '-') return false
  let skips = false
  for (let i = 1; i < arg.length; i++) {
    const code = arg.charCodeAt(i)
    const letter = (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
    if (!letter) return false
    if (code === 110) skips = true
  }
  return skips
}

/**
 * The command with heredoc bodies dropped and quotes and backslashes removed. A separator inside quotes or after a
 * backslash is masked, except `$(` and a backtick inside double quotes, which still run a command.
 */
function normalize(cmd) {
  const src = stripHeredocs(cmd)
  let out = ''
  let quote = ''
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (c === '\\' && quote !== "'" && i + 1 < src.length) {
      const next = src[++i]
      out += MASK[next] ?? next
    } else if (!quote && c === '#' && (i === 0 || /[\s;&|()]/.test(src[i - 1]))) {
      // an unquoted # at the start of a word is a comment to the end of the line: text, not a command
      while (i + 1 < src.length && src[i + 1] !== '\n') i++
    } else if (quote ? c === quote : c === '"' || c === "'") {
      quote = quote ? '' : c
      out += ' '
    } else if (quote && MASK[c] && !(quote === '"' && (c === '`' || (c === '(' && src[i - 1] === '$')))) {
      out += MASK[c]
    } else out += c
  }
  return out
}

/** Shell segments, each as words, with leading VAR=value assignments and prefix commands removed. */
function segments(cmd) {
  const out = []
  for (const part of normalize(cmd).split(/\$\(|[;&|()`\n]/)) {
    const words = part.trim().split(/\s+/).filter(Boolean)
    const env = []
    while (words.length && (/^[A-Za-z_]\w*=/.test(words[0]) || prefixes.has(words[0]))) env.push(words.shift())
    if (shells.has(words[0]) && words[1] === '-c') out.push(...segments(unmask(words.slice(2).join(' '))))
    else if (words[0] === 'eval') out.push(...segments(unmask(words.slice(1).join(' '))))
    else if (words.length || env.length) out.push({ words, env, text: unmask(part) })
  }
  return out
}

// vitest options that take a value as the next word, so that word is not a test file.
const vitestValueFlags = new Set(['--reporter', '--config', '-c', '--root', '-r', '--outputFile', '--project', '--testTimeout', '--shard', '--pool', '--environment', '--dir', '-t', '--testNamePattern', '--maxWorkers', '--retry', '--mode'])

/** True when the segment runs vitest to run tests (`vitest`, `vitest run`) with no file filter, which runs the whole suite. */
function vitestWithoutFiles(words) {
  const at = words.findIndex((word) => /(^|\/)vitest(\.mjs)?$/.test(word))
  if (at < 0 || !['npx', 'node', 'pnpm', 'yarn', 'bunx'].includes(words[0]) && at !== 0) return false
  const rest = words.slice(at + 1)
  if (rest[0] && rest[0] !== 'run') return false
  if (rest.some((word) => /^--(changed|related|list|help|version)\b/.test(word) || word === '-h' || word === '-v')) return false
  const files = rest.slice(rest[0] === 'run' ? 1 : 0).filter((word, i, all) => !word.startsWith('-') && !/^\d*[<>]/.test(word) && !vitestValueFlags.has(all[i - 1]))
  // A word that is only a shell expansion may expand to nothing (`npx vitest run $T` with $T empty runs the whole suite).
  return files.filter((word) => !/^["']?(\$|`)/.test(word)).length === 0
}

/** git's global options and subcommand: { globals, sub, args }. */
function gitParts(words) {
  const globals = []
  let i = 1
  while (i < words.length && words[i].startsWith('-')) {
    globals.push(words[i])
    if (['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env'].includes(words[i])) globals.push(words[++i])
    i++
  }
  return { globals, sub: words[i], args: words.slice(i + 1) }
}

/**
 * The one allowed bypass (AGENTS.md "Gate bypass"): `git commit --no-verify` that records the maintainer's go-ahead as a
 * `--trailer "Gate-Bypass: <the maintainer's words>"`. Any other --no-verify, and `git commit -n`, stays refused.
 */
function maintainerGateBypass(words) {
  if (words[0] !== 'git') return false
  const { sub, args } = gitParts(words)
  if (sub !== 'commit') return false
  // Quotes are dropped by the parser, so the trailer's words follow it: it needs a reason after the colon, not a flag.
  const reason = (i) => {
    const rest = args[i + 1].slice('Gate-Bypass:'.length)
    return rest.length > 0 || (args[i + 2] !== undefined && !args[i + 2].startsWith('-'))
  }
  return args.some((word, i) => word === '--trailer' && /^Gate-Bypass:/.test(args[i + 1] ?? '') && reason(i))
}

/** Why a shell command must not run, or null. */
export function shellDenyReason(cmd) {
  for (const { words, text } of segments(cmd)) {
    const [first] = words
    if (words.includes('--no-verify') && !maintainerGateBypass(words)) {
      return '--no-verify skips the commit hook gate; never bypass a hook (the one exception is AGENTS.md "Gate bypass": `git commit --no-verify --trailer "Gate-Bypass: <the maintainer\'s words>"`, only when the maintainer said so for that change)'
    }
    if (/core\.hookspath/i.test(text) && (first === 'git' || /\bGIT_CONFIG/.test(text))) return 'core.hooksPath moves the commit hook gate; never bypass a hook'
    if (first === 'git') {
      const { globals, sub, args } = gitParts(words)
      if (sub === 'push' && !(globals.length === 0 && args.length === 2 && args[0] === 'origin' && args[1] === 'fix/review-findings')) {
        return 'the only push is the coordinator\'s exact `git push origin fix/review-findings`; agents never push'
      }
      if (sub === 'stash') return 'never touch stashes: commit or discard on your own branch instead'
      if (sub === 'commit' && args.some(commitSkipsHook)) return '`git commit -n` is --no-verify; never bypass a hook'
    }
    if (vitestWithoutFiles(words)) return 'a vitest run with no file arguments runs the whole suite; the gate rule is `npx vitest run <the test files you changed>` (AGENTS.md "Working Rules For Agents"); file arguments that are only shell expansions (`$VAR`, `$(...)`, backticks) count as none, because they may be empty: name the test files literally'
    if (first === 'pkill' || first === 'killall') return 'pkill and killall kill by pattern; find the exact PIDs (pgrep -fl, check the list) and kill only those'
    if (appSupport.test(text)) return "~/Library/Application Support/Poutine is the installed app data; never touch it"
    if (first === 'security' || keychains.test(text)) return 'the Keychain is never touched'
    if (gitHooks.test(text) && !readOnly.has(first)) return 'writes to .git/hooks change the commit hook; only a hand edit of the installed hook does that'
    if (gitHooks.test(text) && /(^|[^<>])>{1,2}/.test(text)) return 'writes to .git/hooks change the commit hook; only a hand edit of the installed hook does that'
  }
  return null
}

/** Why a file tool must not write this path, or null. */
export function pathDenyReason(path) {
  const p = path.replace(/^~(?=\/)/, home)
  if (p.startsWith(`${home}/Library/Application Support/Poutine`)) return "~/Library/Application Support/Poutine is the installed app data; never touch it"
  if (p.startsWith(`${home}/Library/Keychains`)) return 'the Keychain is never touched'
  if (/\/\.git\/hooks(\/|$)/.test(p) || /^\.git\/hooks(\/|$)/.test(p)) return 'writes to .git/hooks change the commit hook; only a hand edit of the installed hook does that'
  return null
}

/**
 * Why a PreToolUse event from either harness must be denied, or null. A shell command is checked as shell; any
 * other tool by its path fields (Claude's file_path/notebook_path, Grok's path fields). An input Grok cut short
 * is denied, since its end cannot be checked.
 */
export function denyReason(event) {
  const input = event?.tool_input ?? event?.toolInput
  if (!input || typeof input !== 'object') return null
  if (event.toolInputTruncated === true) return 'the tool input was cut short, so the guard cannot check it; send a shorter call'
  if (typeof input.command === 'string') return shellDenyReason(input.command)
  for (const [key, value] of Object.entries(input)) {
    if (/path/i.test(key) && typeof value === 'string') {
      const reason = pathDenyReason(value)
      if (reason) return reason
    }
  }
  return null
}
