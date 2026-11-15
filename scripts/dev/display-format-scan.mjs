import { splitLines } from '../lib/splitLines.mjs'
// Lists the hand-rolled display formats scripts/lib/displayFormats.mjs counts (L10N-13).
// Usage: node scripts/dev/display-format-scan.mjs [--list]
import { execFileSync } from 'node:child_process'
import { gitBin } from '../lib/gitBin.mjs'
import { readFileSync } from 'node:fs'
import { displayFormatLines } from '../lib/displayFormats.mjs'

const files = splitLines(execFileSync(gitBin, ['ls-files', 'src', 'electron'], { encoding: 'utf8' }))
  .filter((file) => /\.tsx?$/u.test(file) && !/\.(?:test|spec)\.[tj]sx?$/u.test(file) && !file.includes('/test/'))
const sites = {}
for (const file of files) {
  for (const [name, lines] of Object.entries(displayFormatLines(file, readFileSync(file, 'utf8')))) {
    sites[name] ??= []
    for (const line of lines) sites[name].push(`${file}:${line}`)
  }
}
for (const [name, list] of Object.entries(sites)) {
  console.log(`${name}: ${list.length}`)
  if (process.argv.includes('--list')) for (const site of list) console.log(`  ${site}`)
}
