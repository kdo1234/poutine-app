#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
/**
 * PULL-LOCK-2: `writeLock` has no default in LanTcpSyncTransport and CoreBluetoothSyncTransport,
 * so every call that dropped it, and the test fixtures that wrap one, name a lock. The call gets
 * `NoopRepoWriteLock()` in the argument's declared place. Dry run by default; pass --write to apply.
 *
 *   node scripts/dev/codemods/pull-lock-2-write-lock-arg.mjs
 *   node scripts/dev/codemods/pull-lock-2-write-lock-arg.mjs --write
 */
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { gitBin } from '../../lib/gitBin.mjs'

const SYNC_TESTS = 'swift/PoutineSyncCore/Tests/PoutineSyncCoreTests'
const MOBILE_TESTS = 'ios/PoutineMobileCore/Tests/PoutineMobileCoreTests/PoutineMobileCoreTests.swift'

/** Each callee, its lock's label, and the labels declared after it. */
const CALLEES = [
  {
    name: 'LanTcpSyncTransport',
    label: 'writeLock',
    after: ['passiveBundleHandler', 'unpairNoticeHandler', 'sessionSecurity', 'signingPrivateKeyProvider', 'keyAgreementPrivateKeyProvider', 'tagKeyGenerationProvider', 'rotationHintPeersProvider'],
  },
  {
    name: 'CoreBluetoothSyncTransport',
    label: 'writeLock',
    after: ['passiveBundleHandler', 'unpairNoticeHandler', 'outboundEnvelopeOverride', 'signingPrivateKeyProvider', 'keyAgreementPrivateKeyProvider', 'tagKeyGenerationProvider', 'rotationHintPeersProvider', 'timeoutScheduler'],
  },
  { name: 'makeEngine', label: 'writeLock', after: ['pairedPeers'], only: `${SYNC_TESTS}/LanSyncEngineTests.swift` },
  { name: 'makeLoopbackTransportPair', label: 'serverWriteLock', after: ['clientConfiguration', 'clientSigningKey', 'serverSigningKey'], only: `${SYNC_TESTS}/LanTransportBundleTests.swift` },
  { name: 'mobileIdleBundleReplyFixture', label: 'writeLock', after: [], only: MOBILE_TESTS },
]

/** The top-level arguments of the call whose `(` is at `open`: each start, label and end. */
function parseArguments(text, open) {
  const args = []
  let depth = 0
  let i = open
  let start = -1
  const pushArg = (end) => {
    if (start < 0) return
    const body = text.slice(start, end)
    const label = /^([A-Za-z_]\w*)\s*:/.exec(body)?.[1] ?? null
    args.push({ start, end: start + body.trimEnd().length, label })
    start = -1
  }
  for (let step = 1; i < text.length; i += step, step = 1) {
    const c = text[i]
    if (c === '/' && text[i + 1] === '/') {
      const newline = text.indexOf('\n', i)
      step += newline - i
      continue
    }
    if (c === '"') {
      let cursor = i + 1
      while (text[cursor] !== '"') {
        if (text[cursor] === '\\') cursor += 2
        else cursor += 1
      }
      if (depth >= 1 && start < 0 && !/\s/.test(c)) start = cursor
      step += cursor - i
      continue
    } else if ('([{'.includes(c)) {
      depth += 1
      if (depth === 1) continue
    } else if (')]}'.includes(c)) {
      depth -= 1
      if (depth === 0) { pushArg(i); return { args, close: i } }
    } else if (c === ',' && depth === 1) {
      pushArg(i)
      continue
    }
    if (depth >= 1 && start < 0 && !/\s/.test(c)) start = i
  }
  throw new Error(`unbalanced call at ${open}`)
}

function rewrite(text, callee) {
  const calls = [...text.matchAll(new RegExp(`\\b${callee.name}\\(`, 'g'))]
    .map((match) => match.index + match[0].length - 1)
    .filter((open) => {
      const lineStart = text.lastIndexOf('\n', open) + 1
      const before = text.slice(lineStart, open)
      return !before.includes('//') && !/\bfunc\s+\w+$/.test(before)
    })
  let out = text
  let count = 0
  for (const open of calls.reverse()) {
    const { args } = parseArguments(text, open)
    if (args.some((arg) => arg.label === callee.label)) continue
    const lock = `${callee.label}: NoopRepoWriteLock()`
    const next = args.find((arg) => callee.after.includes(arg.label))
    const last = args.at(-1)
    const lastSeparator = args.length > 1 ? text.slice(args.at(-2).end + 1, last.start) : text.slice(open + 1, last.start)
    if (next) {
      const index = args.indexOf(next)
      const separator = index > 0 ? text.slice(args[index - 1].end + 1, next.start) : text.slice(open + 1, next.start)
      out = `${out.slice(0, next.start)}${lock},${separator || ' '}${out.slice(next.start)}`
    } else {
      out = `${out.slice(0, last.end)},${lastSeparator || ' '}${lock}${out.slice(last.end)}`
    }
    count += 1
  }
  return { out, count }
}

const write = process.argv.includes('--write')
const files = splitLines(execFileSync(gitBin, ['ls-files', '*.swift'], { encoding: 'utf8' })).filter(Boolean)
let total = 0
for (const file of files) {
  if (!file.includes('/Tests/')) continue
  let text = fs.readFileSync(file, 'utf8')
  let changed = 0
  for (const callee of CALLEES) {
    if (callee.only && callee.only !== file) continue
    const { out, count } = rewrite(text, callee)
    text = out
    changed += count
  }
  if (changed === 0) continue
  total += changed
  console.log(`${file}: ${changed}`)
  if (write) fs.writeFileSync(file, text)
}
console.log(`${write ? 'rewrote' : 'would rewrite'} ${total} calls`)
