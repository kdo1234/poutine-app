// Unix mode bits are not the Windows file ACL. Keep the assertion off win32.
// Dry run prints the files. Pass --write to edit them.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { splitLines } from '../../lib/splitLines.mjs'

const platformRead = ['process', 'platform'].join('.')

const root = process.cwd()
const write = process.argv.includes('--write')
const lineRe = /^(\s*)expect\((.+)\.mode & 0o777\)\.toBe\((0o[0-7]+)\)(.*)$/

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === '.build') continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, out)
    else if (/\.(?:test|e2e)\.[cm]?[jt]sx?$/.test(name)) out.push(path)
  }
  return out
}

const changed = []
for (const file of walk(root)) {
  const source = readFileSync(file, 'utf8')
  const lines = splitLines(source)
  let hits = 0
  const next = lines.map((line) => {
    if (line.includes(`${platformRead} !== 'win32'`)) return line
    const match = lineRe.exec(line)
    if (!match) return line
    hits += 1
    return `${match[1]}if (${platformRead} !== 'win32') expect(${match[2]}.mode & 0o777).toBe(${match[3]})${match[4]}`
  }).join('\n')
  if (!hits) continue
  changed.push(`${relative(root, file).split('\\').join('/')} ${hits}`)
  if (write) writeFileSync(file, next)
}
console.log(`${write ? 'wrote' : 'would write'} ${changed.length}`)
for (const file of changed) console.log(file)
