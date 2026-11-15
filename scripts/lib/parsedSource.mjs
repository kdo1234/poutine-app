/**
 * The syntax tree of one source text, parsed once per script kind for the counters that read it
 * back to back (TEST-WAITS). The principle ratchets run eight tree counters on every production
 * file; each parsed the file again, and the parses were half of the RAT-1 test's time.
 *
 * Only the last text's trees are kept, so a pass that runs every counter on one file before the
 * next parses each file once and holds one file's trees at a time. The trees are read-only: a
 * counter that edits a file edits its text and parses the new text.
 */
import ts from 'typescript'

/** @type {{ source: string | null, trees: Map<ts.ScriptKind, ts.SourceFile> }} */
let last = { source: null, trees: new Map() }

/**
 * @param {string} fileName the name the tree reports; the tree of a text already parsed keeps the first name
 * @param {string} source
 * @param {ts.ScriptKind} kind
 * @returns {ts.SourceFile}
 */
export function parsedSource(fileName, source, kind) {
  if (last.source !== source) last = { source, trees: new Map() }
  let tree = last.trees.get(kind)
  if (!tree) {
    tree = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind)
    last.trees.set(kind, tree)
  }
  return tree
}

/**
 * The expression under any parentheses, `as`, `satisfies` and non-null wrappers.
 * @param {ts.Node} node
 */
export function unwrapExpression(node) {
  let current = node
  while (
    ts.isParenthesizedExpression(current)
    || ts.isAsExpression(current)
    || ts.isSatisfiesExpression(current)
    || ts.isNonNullExpression(current)
  ) current = current.expression
  return current
}
