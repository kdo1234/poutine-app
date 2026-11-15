#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
// Profanity check for tracked prose (docs, configs, data). Only alex's profanity rule
// (retext-profanities) runs: its wording rules (retext-equality) are not part of this check.
// The ignore lists below also cover every .alexignore entry.
import { execFileSync } from 'node:child_process'
import { gitBin } from './lib/gitBin.mjs'
import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { html, markdown } from 'alex'

const repoRoot = process.cwd()

const scannedExtensions = new Set([
  '.html',
  '.json',
  '.jsonc',
  '.md',
  '.toml',
  '.txt',
  '.yaml',
  '.yml',
])

const ignoredDirs = new Set([
  '.git',
  '.build',
  'build',
  'coverage',
  'dist',
  'dist-electron',
  'node_modules',
  'out',
  'playwright-report',
  'security-reports',
  'test-results',
])

const ignoredPathPrefixes = [
  'ios/App/App/App/public/',
  // Learn pack: real paper citations (author names read as pronouns, e.g. Kaiming "He")
  // and quoted Shakespeare training text/samples. See docs/learn-module-design.md §2.
  'packs/',
  // Learn planning/audit docs: real paper citations and ML vocabulary (slope, ball, pot,
  // laid, die) that alex's profanity heuristics flag as false positives.
  'docs/learn/',
]

const ignoredFiles = new Set([
  'package-lock.json',
  // Real historical/academic citations (author surnames, paper titles) trip alex's
  // pronoun-sensitivity heuristics as false positives — e.g. "He, Zhang, Ren, Sun 2015"
  // (Kaiming He) reads as a sentence starting with the pronoun "He". See
  // docs/learn-module-design.md §2 (curriculum.toml `origin` fields).
  'src/learn/pack/learnPack.generated.json',
  // The pack's text as spoken (Learn listening mode), so it carries the same citations.
  'src/learn/pack/learnSpoken.generated.json',
  // Listening audio metadata: hashes and millisecond offsets, no prose (and too deep for alex's
  // JSON-as-markdown parse, which overflows the stack).
  'src/learn/pack/learnAudio.manifest.json',
  // The narrator voice's VoiceDesign prompt, kept verbatim as the owner wrote it (it describes the
  // voice's gender, which alex's pronoun heuristics flag).
  'python/learn-audio/voice/narrator.json',
])

/**
 * Words the profanity list rates as profane that are ordinary English here. `loser`: the record a
 * merge discards (and "winner/loser" in conflict resolution).
 */
export const notProfane = new Set(['loser', 'losers'])

const alexConfig = JSON.parse(readFileSync(new URL('../.alexrc', import.meta.url), 'utf8'))

/** Profanity findings in one file's text: alex's profanity rule only, minus words in `notProfane`. */
export function profanityFindings(path, text, config = alexConfig) {
  const options = { allow: config.allow ?? [], profanitySureness: config.profanitySureness ?? 2 }
  const file = extname(path) === '.html' ? html(text, options) : markdown(text, options)
  return file.messages
    .filter((message) => message.source === 'retext-profanities' && !notProfane.has(String(message.ruleId)))
    .map((message) => ({ line: message.line, column: message.column, reason: message.reason, word: String(message.ruleId) }))
}

function main() {
  const files = splitLines(execFileSync(gitBin, ['ls-files'], { cwd: repoRoot, encoding: 'utf8' })
    )
    .map((file) => file.trim())
    .filter(Boolean)
    .filter((file) => scannedExtensions.has(extname(file)))
    .filter((file) => !ignoredFiles.has(file))
    .filter((file) => !ignoredPathPrefixes.some((prefix) => file.startsWith(prefix)))
    .filter((file) => !file.split('/').some((part) => ignoredDirs.has(part)))

  let count = 0
  for (const file of files) {
    let findings
    try {
      findings = profanityFindings(file, readFileSync(file, 'utf8'))
    } catch (error) {
      console.error(`${file}: the profanity check could not read it: ${error instanceof Error ? error.message : String(error)}`)
      count += 1
      continue
    }
    if (!findings.length) continue
    console.log(file)
    for (const finding of findings) console.log(`  ${finding.line}:${finding.column}  ${finding.reason}  ${finding.word}`)
    count += findings.length
  }
  if (count) {
    console.log(`\nprofanity findings: ${count} (${files.length} files checked)`)
    process.exit(1)
  }
  console.log(`prose: no profanity in ${files.length} files`)
}

if (import.meta.main) main()
