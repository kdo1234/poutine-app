/**
 * The one redaction owner (PV1, SEC-7). Every persisted or exported log goes through it: main.log
 * (electron/logger.ts), the vault logs (electron/persistedLog.ts), runtime diagnostics and their
 * export (src/services/runtimeDiagnostics.ts) and the diagnostic bundle (electron/diagnosticBundle.ts).
 * Logs are always redacted; no setting turns it off.
 *
 * It is an allow-list: only a known-safe key keeps its value, and only when that value is
 * token-shaped (no spaces, at most 160 characters). Every other string becomes
 * `[redacted:string,<length>]`. A path-like key keeps only an extension and a hash
 * (`[path:<hash>.<ext>]`). Numbers and booleans are kept. Strings that keep their value are still
 * scrubbed of secrets, emails, URLs, paths and phone numbers. An error keeps only its class, its
 * code and the file:line of each stack frame inside the app bundle: messages and stacks quote
 * note text and paths.
 */
import { fnv1a32Hex } from '../domain/fnv1a'
import policy from '../../shared/contracts/log-redaction/policy.json' with { type: 'json' }
import { stripLineTail } from '../domain/trailingTrim'

// The policy is shared/contracts/log-redaction/policy.json, the one source the Swift formatter
// (swift/PoutineSyncCore/Sources/PoutineLogging/PoutineLogRedaction.swift) is generated from;
// shared/contracts/log-redaction/cases.json is the vector both languages run.
const maxDepth = 6
const maxObjectEntries = 80
const maxFrames = 12
const { maxArrayItems, maxStringLength, maxSafeValueLength } = policy

// nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- the shared policy's constant sources.
const policyPattern = (source: string, flags = 'u') => new RegExp(source, flags)
/** Keys whose token-shaped value is known not to carry user content. */
const safeKeys = new Set(policy.safeKeys)
/** camelCase suffixes of known-safe keys (`objectId`, `durationMs`, `fileCount`, `updatedAt`, ...). */
const safeKeySuffix = policyPattern(`[a-z0-9](?:${policy.safeKeySuffixes.join('|')})$`)
/** Keys whose value may hold spaces and is still not user content. */
const safeTextKeys = new Set(policy.safeTextKeys)
/** Keys whose value is a file path or URL: kept as an extension plus a hash. */
const pathKeys = new Set(policy.pathKeys)
const pathKeySuffix = policyPattern(`[a-z0-9](?:${policy.pathKeySuffixes.join('|')})$`)
const sensitiveKeyPattern = policyPattern(policy.sensitiveKey, 'iu')
/** Token counts (`inputTokens`) are numbers, not secrets. */
const tokenCountKey = policyPattern(policy.tokenCountKey, 'iu')
const tokenShaped = /^\S*$/u
/** A value this module already produced; redacting it again leaves it unchanged. */
const redactionMarker = policyPattern(policy.redactionMarker)
/** A V8 (`at fn (file:1:2)`) or JavaScriptCore (`fn@file:1:2`) stack frame, not a message line. */
const atFrameLine = /^\s*at\s/u

const isDigit = (ch: string | undefined) => ch !== undefined && ch >= '0' && ch <= '9'

/**
 * Where `:line` or `:line:column` ends a text (before an optional `)` when `allowParen`): the colon
 * that starts it and the line digits, the shorter file part first, as the lazy
 * `([^\s()@]+?):(\d+)(?::\d+)?\)?$` tries them.
 */
function frameLocationTails(text: string, allowParen: boolean): Array<{ colon: number; line: string }> {
  const end = allowParen && text.endsWith(')') ? text.length - 1 : text.length
  const digitsStart = (to: number) => {
    let from = to
    while (from > 0 && isDigit(text[from - 1])) from -= 1
    return from
  }
  const columnStart = digitsStart(end)
  if (columnStart === end || text[columnStart - 1] !== ':') return []
  const tails: Array<{ colon: number; line: string }> = []
  const lineStart = digitsStart(columnStart - 1)
  if (lineStart < columnStart - 1 && text[lineStart - 1] === ':') tails.push({ colon: lineStart - 1, line: text.slice(lineStart, columnStart - 1) })
  tails.push({ colon: columnStart - 1, line: text.slice(columnStart, end) })
  return tails
}

/** `/@\S+:\d+(?::\d+)?$/u.test(text)`. */
function endsWithAtLocation(text: string): boolean {
  return frameLocationTails(text, false).some(({ colon }) => {
    let start = colon
    while (start > 0 && !/\s/u.test(text[start - 1] ?? '')) start -= 1
    const at = text.indexOf('@', start)
    return at >= 0 && at + 1 < colon
  })
}

export function isStackFrameLine(line: string): boolean {
  return atFrameLine.test(line) || endsWithAtLocation(line)
}
const frameShape = policyPattern(policy.frameShape)

/** The scrubbing patterns in order; the leading `secret` ones are `redactSecrets`. */
type PolicyStringPattern = { pattern: string; ignoreCase?: boolean; secret?: boolean; replacement?: string; token?: 'path' | 'fileUrlPath' }
const stringPatterns = (policy.stringPatterns as PolicyStringPattern[]).map((entry) => {
  const pattern = policyPattern(entry.pattern, entry.ignoreCase ? 'giu' : 'gu')
  const replace = entry.token === 'path'
    ? (match: string) => redactedPathToken(match)
    : entry.token === 'fileUrlPath'
      ? (match: string) => redactedPathToken(match.replace(/^file:\/\//iu, ''))
      : () => entry.replacement ?? ''
  return { secret: entry.secret === true, pattern, replace }
})
const secretPatterns = stringPatterns.filter((entry) => entry.secret)
const pathTokenStrip = policy.pathToken.strip.map((source) => policyPattern(source))
const pathTokenSeparator = policyPattern(policy.pathToken.separator)
const pathTokenExtension = policyPattern(policy.pathToken.extension)

function isSafeKey(key: string): boolean {
  return safeKeys.has(key) || safeKeySuffix.test(key) || safeTextKeys.has(key)
}

function isPathKey(key: string): boolean {
  return pathKeys.has(key) || pathKeySuffix.test(key)
}

/** A path or URL as `[path:<hash>.<ext>]`: the same path always gives the same token. */
export function redactedPathToken(value: string): string {
  const bare = pathTokenStrip.reduce((text, pattern) => text.replace(pattern, ''), value)
  const name = bare.split(pathTokenSeparator).at(-1) ?? ''
  const extension = pathTokenExtension.exec(name)?.[1]
  return `[path:${fnv1a32Hex(bare)}${extension ? `.${extension}` : ''}]`
}

/** A string that does not keep its value: only its length survives. */
export function redactedTextToken(value: string): string {
  return `[redacted:string,${value.length}]`
}

/** Allow-list redaction of structured log details (see the module comment). */
export function redactLogDetails(value: unknown): unknown {
  return redactValue(value, '', 0)
}

function redactedType(value: unknown, size?: number): string {
  const type = Array.isArray(value) ? 'array' : typeof value
  return size === undefined ? `[redacted:${type}]` : `[redacted:${type},${size}]`
}

function redactValue(value: unknown, key: string, depth: number): unknown {
  if (value == null || typeof value === 'boolean') return value
  if (typeof value === 'string' && redactionMarker.test(value)) return value
  if (sensitiveKeyPattern.test(key) && !(typeof value === 'number' && tokenCountKey.test(key))) return '[redacted:secret]'
  if (typeof value === 'number') return value
  if (typeof value === 'bigint') return Number.isSafeInteger(Number(value)) ? Number(value) : redactedType(value)
  if (typeof value === 'string') return redactKeyedString(value, key)
  if (Array.isArray(value)) {
    if (depth >= maxDepth) return redactedType(value, value.length)
    return value.slice(0, maxArrayItems).map((item) => redactValue(item, key, depth + 1))
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value)
    if (depth >= maxDepth) return redactedType(value, entries.length)
    const result: Record<string, unknown> = {}
    for (const [entryKey, item] of entries.slice(0, maxObjectEntries)) {
      result[entryKey] = redactValue(item, entryKey, depth + 1)
    }
    return result
  }
  return redactedType(value)
}

function redactKeyedString(value: string, key: string): string {
  if (!value) return value
  if (isPathKey(key)) return redactedPathToken(value)
  if (key === 'frames') return frameShape.test(value) ? value : redactedTextToken(value)
  const fits = value.length <= maxSafeValueLength && (safeTextKeys.has(key) || tokenShaped.test(value))
  if (!isSafeKey(key) || !fits) return redactedTextToken(value)
  return redactString(value)
}

/**
 * Scrubs credentials (bearer headers, API keys, access tokens, long key-shaped runs) and nothing
 * else, for text the user reads back and that must keep its meaning: the agent-run store
 * (`.poutine/agent-runs.jsonl`, PV7). Logs use `redactString`, which also scrubs the rest.
 */
export function redactSecrets(value: string): string {
  return secretPatterns.reduce((output, entry) => output.replace(entry.pattern, entry.replace), value)
}

/** Scrubs secrets, emails, URLs, paths and phone numbers from a string that keeps its value. */
export function redactString(value: string): string {
  const capped = value.length > maxStringLength ? `${value.slice(0, maxStringLength)}…` : value
  return stringPatterns.reduce((output, entry) => output.replace(entry.pattern, entry.replace), capped)
}

export type RedactedError = {
  errorClass: string
  code?: string | number
  status?: number
  frames?: string[]
}

function errorField(error: unknown, field: string): unknown {
  return error && typeof error === 'object' && field in error ? (error as Record<string, unknown>)[field] : undefined
}

/** `/([^\s()@]+?):(\d+)(?::\d+)?\)?$/u.exec(text)` as `[file, line]`. */
export function frameLocation(text: string): [string, string] | null {
  for (const { colon, line } of frameLocationTails(text, true)) {
    let start = colon
    while (start > 0 && !/[\s()@]/u.test(text[start - 1] ?? '')) start -= 1
    if (start < colon) return [text.slice(start, colon), line]
  }
  return null
}

/** A stack frame's location relative to the app bundle (`out/main/index.js:12`), or null outside it. */
function bundleFrame(line: string): string | null {
  const location = frameLocation(line.trim())
  if (!location) return null
  const file = stripLineTail(location[0], '?#')
  if (file.includes('/node_modules/')) return null
  const relative = /^.*\/((?:out|src|electron|assets|dist|shared)\/[\w./-]+)$/u.exec(file)?.[1]
  return relative ? `${relative}:${location[1]}` : null
}

/** An error reduced to its class, its code or HTTP status, and the app-bundle frames of its stack. */
export function redactError(error: unknown): RedactedError {
  const name = errorField(error, 'name')
  const fallbackClass = error instanceof Error ? 'Error' : Array.isArray(error) ? 'array' : typeof error
  const errorClass = typeof name === 'string' && /^[A-Za-z_$][\w$]{0,63}$/u.test(name) ? name : fallbackClass
  const code = errorField(error, 'code')
  const status = errorField(error, 'status')
  const stack = errorField(error, 'stack')
  const frames = typeof stack === 'string'
    ? stack.split(/\r?\n/u).filter(isStackFrameLine).map(bundleFrame).filter((frame): frame is string => frame !== null).slice(0, maxFrames)
    : []
  return {
    errorClass,
    ...(typeof code === 'number' || (typeof code === 'string' && /^[A-Za-z][\w.-]{0,40}$/u.test(code)) ? { code } : {}),
    ...(typeof status === 'number' && Number.isFinite(status) ? { status } : {}),
    ...(frames.length > 0 ? { frames } : {}),
  }
}


/** Re-redacts a JSON-lines log for an export: each line through `redactLogDetails`; a line that is not JSON keeps only its length. */
export function redactJsonLines(text: string): string {
  return text.split(/\r?\n/u).filter((line) => line.trim()).map((line) => {
    try {
      return JSON.stringify(redactLogDetails(JSON.parse(line) as unknown))
    } catch {
      return JSON.stringify({ unparsedLine: redactedTextToken(line) })
    }
  }).map((line) => `${line}\n`).join('')
}
