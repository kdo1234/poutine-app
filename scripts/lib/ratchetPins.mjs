import { splitLines } from './splitLines.mjs'
// scripts/lib/ratchetPins.mjs: the two classes of ratchet pins, and the guard that a commit never raises a
// strict one.
//
// size   lines per file, source-line counts, duplicated-line counts and other size or style counts. A rise
//        only warns; `npm run ratchets:measure` (the merge agent, once per batch) sets each pin to its
//        measured value, up or down.
// strict counts of principle violations. A rise fails the gate; ratchets:measure only lowers a pin that fell.
//
// Which pins are size: the names in `size` in config/ratchet-policy.json (config/principle-ratchets.json),
// every per-file pin in config/duplication-baseline.json, and the concerns in `warnOnRise` in
// config/concern-owner-policy.json (config/concern-owner-allowlist.json). Everything else is strict:
// every other principle ratchet and every other concern.
//
// `strictPinRaises` compares the pin files at the base revision (HEAD, or HEAD^ in the hook's snapshot, `pinBaseRev`) with the files on disk (the staged snapshot in the commit
// gate) and names every strict pin that rose or appeared, and every strict name moved into `size` (or a
// concern moved into `warnOnRise`) without a new reason in that diff. scripts/check-principles.mjs fails
// on them. The reason is `sizeMoveReasons` or `warnMoveReasons` in the policy file, new in this diff.
import { execFileSync } from 'node:child_process'
import { gitBin } from './gitBin.mjs'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const pinFiles = {
  principle: 'config/principle-ratchets.json',
  policy: 'config/ratchet-policy.json',
  concerns: 'config/concern-owner-allowlist.json',
  concernPolicy: 'config/concern-owner-policy.json',
  duplication: 'config/duplication-baseline.json',
}

const numberEntries = (object) => Object.entries(object ?? {}).filter(([, v]) => typeof v === 'number')

/**
 * Every strict pin that is higher in `after` than in `before` (a pin new in `after` counts as a rise from 0,
 * except a new principle ratchet, which is a new gap with its own Known gap line). Each entry of `before` and
 * `after` is a parsed pin file keyed like `pinFiles`; a file missing from `before` is skipped.
 * `redefined(pinFileKey, name)` says whether that ratchet's measure changed in the same diff: such a rise is
 * allowed and listed in `allowed` instead (the new measure counts what the old one did not see).
 */
export function classifyPinRaises(before, after, redefined = () => false) {
  const raises = [], allowed = []
  const rose = (kind, name, key, was, now) => {
    const file = pinFiles[kind]
    if (redefined(kind, name)) allowed.push(`${file} ${key}: raised from ${was} to ${now}, allowed: the ratchet's definition changed in the same diff (${definitionFiles[kind]}).`)
    else raises.push(`${file} ${key}: strict pin raised from ${was} to ${now}. Fix the code instead: a strict pin never rises, unless the same commit changes the ratchet's definition in ${definitionFiles[kind]} (scripts/lib/ratchetPins.mjs; npm run ratchets:measure only lowers it).`)
  }
  const size = new Set(after.policy?.size ?? [])
  if (before.principle && after.principle) {
    const was = Object.fromEntries(numberEntries(before.principle))
    for (const [name, now] of numberEntries(after.principle)) {
      if (!size.has(name) && name in was && now > was[name]) rose('principle', name, name, was[name], now)
    }
  }
  if (before.concerns && after.concerns) {
    const warnOnRise = new Set(after.concernPolicy?.warnOnRise ?? [])
    for (const [id, files] of Object.entries(after.concerns.checks ?? {})) {
      if (warnOnRise.has(id) || !(id in (before.concerns.checks ?? {}))) continue
      const pinned = before.concerns.checks[id] ?? {}
      for (const [file, now] of numberEntries(files)) {
        const was = typeof pinned[file] === 'number' ? pinned[file] : 0
        if (now > was) rose('concerns', id, `${id} ${file}`, was, now)
      }
    }
  }
  raises.push(...classDemotions(before, after))
  return { raises, allowed }
}

/** A strict name moved into the warn-only class without a new reason written in this diff. */
export function classDemotions(before, after) {
  const problems = []
  const text = (value) => (typeof value === 'string' ? value.trim() : '')
  if (before.principle && before.policy && after.policy) {
    const wasSize = new Set(before.policy.size ?? [])
    const nowSize = new Set(after.policy.size ?? [])
    const why = after.policy.sizeMoveReasons ?? {}
    const prior = before.policy.sizeMoveReasons ?? {}
    for (const name of [...nowSize].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))) {
      if (wasSize.has(name) || typeof before.principle[name] !== 'number') continue
      if (text(why[name]) && text(why[name]) !== text(prior[name])) continue
      problems.push(`config/ratchet-policy.json ${name}: moved from strict to size without a new sizeMoveReasons.${name} saying why. A class change is reviewed in the same diff (scripts/lib/ratchetPins.mjs).`)
    }
  }
  if (before.concerns && before.concernPolicy && after.concernPolicy) {
    const wasWarn = new Set(before.concernPolicy.warnOnRise ?? [])
    const nowWarn = new Set(after.concernPolicy.warnOnRise ?? [])
    const why = after.concernPolicy.warnMoveReasons ?? {}
    const prior = before.concernPolicy.warnMoveReasons ?? {}
    for (const id of [...nowWarn].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))) {
      if (wasWarn.has(id) || !(id in (before.concerns.checks ?? {}))) continue
      if (text(why[id]) && text(why[id]) !== text(prior[id])) continue
      problems.push(`config/concern-owner-policy.json ${id}: moved from strict to warnOnRise without a new warnMoveReasons.${id} saying why. A class change is reviewed in the same diff (scripts/lib/ratchetPins.mjs).`)
    }
  }
  return problems
}

export const strictPinRaises = (before, after, redefined) => classifyPinRaises(before, after, redefined).raises

/** Where each pin file's measures are written. */
const definitionFiles = {
  principle: 'src/tests/principleRatchets.test.ts',
  concerns: 'scripts/check-concern-owners.mjs',
}

/** The lines that define one ratchet's measure in `source`, so two versions compare equal when the measure is unchanged. */
function definitionLines(kind, name, source) {
  const lines = splitLines(source)
  let block
  if (kind === 'principle') block = lines.filter((line) => line.trimStart().startsWith(`'${name}':`))
  else {
    const start = lines.findIndex((line) => line.trim() === `id: '${name}',`)
    if (start < 0) return []
    const end = lines.findIndex((line, i) => i > start && /^\s*id: '/u.test(line))
    block = lines.slice(start, end < 0 ? undefined : end)
  }
  // a pattern named in the block (`const vaultFsRaw = ...`) is part of the measure too
  const names = new Set(block.join(' ').match(/[A-Za-z_]\w+/gu))
  return [...block, ...lines.filter((line) => { const m = /^(?:export )?const (\w+) =/u.exec(line); return m && names.has(m[1]) })]
}

/**
 * The `redefined` callback for `classifyPinRaises`: whether a ratchet's measure differs between `baseRev` and the
 * files on disk.
 */
export function pinRedefined(root, baseRev) {
  return (kind, name) => {
    const file = definitionFiles[kind]
    if (!file || !existsSync(join(root, file))) return false
    let base
    try {
      base = execFileSync(gitBin, ['show', `${baseRev}:${file}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    } catch {
      // best-effort: a base file git cannot show is not a redefined measure
      return false
    }
    return definitionLines(kind, name, base).join('\n') !== definitionLines(kind, name, readFileSync(join(root, file), 'utf8')).join('\n')
  }
}

/** Subject of the commit the commit hook makes from the staged files; its parent is the branch tip. */
export const snapshotSubject = 'staged snapshot for the commit gate'

/**
 * The revision to compare pins with: HEAD in an ordinary checkout, but HEAD^ (the branch tip the hook records) in the
 * commit hook's gate worktree, where HEAD is the staged snapshot itself and compares equal to the pins on disk.
 */
export function pinBaseRev(root) {
  try {
    const subject = execFileSync(gitBin, ['log', '-1', '--format=%s'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    return subject.startsWith(snapshotSubject) ? 'HEAD^' : 'HEAD'
  } catch {
    // best-effort: a git log that fails compares pins with HEAD
    return 'HEAD'
  }
}

/** One line per pin that differs between two parsed JSON pin files (nested keys joined with " "). */
export function pinChanges(file, before, after) {
  const flat = (object, prefix = '', out = new Map()) => {
    for (const [key, value] of Object.entries(object ?? {})) {
      if (key === '$comment') continue
      const name = prefix ? `${prefix} ${key}` : key
      if (typeof value === 'number') out.set(name, value)
      else if (value && typeof value === 'object' && !Array.isArray(value)) flat(value, name, out)
    }
    return out
  }
  const was = flat(before), now = flat(after)
  const lines = []
  for (const key of [...new Set([...was.keys(), ...now.keys()])].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))) {
    if (was.get(key) !== now.get(key)) lines.push(`${file} ${key}: ${was.get(key) ?? '(none)'} -> ${now.get(key) ?? '(none)'}`)
  }
  return lines
}

/** The pin files as they are on disk under `root`. */
export function readPinFiles(root) {
  const out = {}
  for (const [key, file] of Object.entries(pinFiles)) {
    const path = join(root, file)
    if (existsSync(path)) out[key] = JSON.parse(readFileSync(path, 'utf8'))
  }
  return out
}

/** The pin files as committed at `rev` (default HEAD); a file absent there is left out. */
export function readPinFilesAt(root, rev = 'HEAD') {
  const out = {}
  for (const [key, file] of Object.entries(pinFiles)) {
    try {
      out[key] = JSON.parse(execFileSync(gitBin, ['show', `${rev}:${file}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))
    } catch {
      // best-effort: a pin file not committed at that rev is left out
    }
  }
  return out
}
