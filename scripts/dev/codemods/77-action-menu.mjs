#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
/**
 * Item 77 (M1): every `<AnchoredPopover role="menu">` becomes `<ActionMenu>`, the one menu owner
 * (src/components/ActionMenu.tsx). The role attribute goes (ActionMenu sets it), the closing tag
 * follows, the ActionMenu import is added and an AnchoredPopover import nothing uses any more is
 * dropped. Dry run by default; pass --write to apply.
 *
 *   node scripts/dev/codemods/77-action-menu.mjs
 *   node scripts/dev/codemods/77-action-menu.mjs --write
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const ownerFile = 'src/components/ActionMenu.tsx'

function roleIsMenu(attribute) {
  if (!ts.isJsxAttribute(attribute) || attribute.name.getText() !== 'role' || !attribute.initializer) return false
  const init = attribute.initializer
  if (ts.isStringLiteral(init)) return init.text === 'menu'
  return ts.isJsxExpression(init) && init.expression !== undefined && ts.isStringLiteralLike(init.expression) && init.expression.text === 'menu'
}

/** Start of the attribute with the whitespace before it, so `<X\n  role="menu"\n>` loses the whole line. */
function attributeRemovalStart(text, start) {
  let index = start
  while (index > 0 && /[ \t]/u.test(text[index - 1])) index -= 1
  if (index > 0 && text[index - 1] === '\n') index -= 1
  return index
}

/**
 * @param {string} text the source of a .tsx file
 * @param {string} rel its repo-relative path
 * @returns {{ text: string, count: number }}
 */
export function rewriteMenuPopovers(text, rel) {
  const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  /** @type {{ start: number, end: number, insert: string }[]} */
  const edits = []
  let count = 0
  function visit(node) {
    const opening = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null
    if (opening && opening.tagName.getText(source) === 'AnchoredPopover') {
      const role = opening.attributes.properties.find(roleIsMenu)
      if (role) {
        count += 1
        edits.push({ start: opening.tagName.getStart(source), end: opening.tagName.getEnd(), insert: 'ActionMenu' })
        edits.push({ start: attributeRemovalStart(text, role.getStart(source)), end: role.getEnd(), insert: '' })
        if (ts.isJsxElement(node)) edits.push({ start: node.closingElement.tagName.getStart(source), end: node.closingElement.tagName.getEnd(), insert: 'ActionMenu' })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  if (count === 0) return { text, count }
  let next = text
  for (const edit of edits.sort((a, b) => b.start - a.start)) next = next.slice(0, edit.start) + edit.insert + next.slice(edit.end)
  return { text: withImports(next, rel), count }
}

function withImports(text, rel) {
  let next = text
  const stillUsesPopover = /<AnchoredPopover\b/u.test(next) || /\bAnchoredPopover\s*[.,)]/u.test(next.replace(/^import .*$/gmu, ''))
  if (!stillUsesPopover) {
    next = next.replace(/^import \{ AnchoredPopover \} from '[^']+'\n/mu, '')
    next = next.replace(/^(import \{[^}]*?)\bAnchoredPopover,\s*/mu, '$1').replace(/^(import \{[^}]*?),\s*AnchoredPopover\b/mu, '$1')
  }
  if (!/\bimport \{[^}]*\bActionMenu\b[^}]*\} from/u.test(next)) {
    let spec = path.posix.relative(path.posix.dirname(rel), ownerFile.replace(/\.tsx$/u, ''))
    if (!spec.startsWith('.')) spec = `./${spec}`
    const lines = splitLines(next)
    let last = -1
    for (let index = 0, step = 1; index < lines.length; index += step, step = 1) {
      if (/^import\b/u.test(lines[index])) {
        let end = index
        while (!/from '[^']+'|^import '[^']+'/u.test(lines[end]) && end < lines.length - 1) end += 1
        last = end
        step += end - index
      } else if (last >= 0 && lines[index].trim() !== '') break
    }
    lines.splice(last + 1, 0, `import { ActionMenu } from '${spec}'`)
    next = lines.join('\n')
  }
  return next
}

function sourceFiles(dir) {
  const out = []
  for (const entry of fs.readdirSync(path.join(repoRoot, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...sourceFiles(rel))
    else if (/\.tsx$/u.test(entry.name) && !/\.test\.tsx$/u.test(entry.name) && rel !== ownerFile && !rel.startsWith('src/test/')) out.push(rel)
  }
  return out
}

function main() {
  const write = process.argv.includes('--write')
  let total = 0
  for (const rel of sourceFiles('src')) {
    const file = path.join(repoRoot, rel)
    const text = fs.readFileSync(file, 'utf8')
    const result = rewriteMenuPopovers(text, rel)
    if (result.count === 0) continue
    total += result.count
    console.log(`${rel}: ${result.count}`)
    if (write) fs.writeFileSync(file, result.text)
  }
  console.log(`${write ? 'rewrote' : 'would rewrite'} ${total} menu popover(s)`)
}

if (import.meta.main) main()
