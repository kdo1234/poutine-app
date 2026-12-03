// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// KIND-1: no tracked file still carries a generator marker or anchor. The forms are built by
// concatenation so this file does not contain one. Skipped: archive, audits, the strip script,
// the pairing script, this test, and binary files.

const marker = /<kind(?:-scaffold)?:[a-zA-Z0-9_:-]*>/u

function skipped(file: string): boolean {
  return file.startsWith('docs/archive/')
    || file.startsWith('docs/audits/')
    || file === 'scripts/dev/codemods/h2-strip-kind-markers.mjs'
    || file === 'scripts/dev/markers-pair-check.mjs'
    || file === 'src/tests/noKindMarkersGuard.test.ts'
    || /\.(?:png|jpg|jpeg|gif|pdf|ico|woff2?|sqlite|zip)$/u.test(file)
}

function markerLines(text: string): string[] {
  return text.split(/\n/u).flatMap((line, index) => (marker.test(line) ? [`${index + 1}: ${line.trim().slice(0, 120)}`] : []))
}

describe('KIND-1 generator markers', () => {
  it('no tracked file carries a generator marker or anchor', () => {
    const gitBin = process.platform === 'win32' ? 'git' : '/usr/bin/git'
    const files = execFileSync(gitBin, ['ls-files'], { encoding: 'utf8' }).split('\n').filter((file) => file && !skipped(file))
    const hits = files.flatMap((file) => markerLines(readFileSync(file, 'utf8')).map((line) => `${file}:${line}`))
    expect(hits).toEqual([])
  })

  it('the matcher finds each form', () => {
    const kind = '<kind'
    const anchor = '<kind' + '-scaffold'
    const snippet = [
      `// ${kind}:task:begin>`,
      `// ${kind}:task:end>`,
      `code // ${kind}:task>`,
      `# ${anchor}:panel>`,
    ].join('\n')
    expect(markerLines(snippet).map((line) => line.slice(0, 1))).toEqual(['1', '2', '3', '4'])
  })
})
