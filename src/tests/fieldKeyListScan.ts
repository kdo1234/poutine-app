import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { objectSchemas } from '../domain/objectSchemas'
import { sourceFilesUnder, repoRoot } from './kindBranchScan'

export type FieldKeyListSite = { file: string; line: number; kind: string; keys: string[] }

/** Field keys by kind, without the keys every kind has (the base fields). */
export function fieldKeysByKind(): Map<string, Set<string>> {
  const all = Object.entries(objectSchemas).map(([kind, schema]) => [kind, new Set(schema.fields.map((field) => field.key))] as const)
  const shared = new Set([...(all[0]?.[1] ?? [])].filter((key) => all.every(([, keys]) => keys.has(key))))
  return new Map(all.map(([kind, keys]) => [kind, new Set([...keys].filter((key) => !shared.has(key)))]))
}

/**
 * A catalog of field names: an array whose every element is a string literal, with `minKeys` or
 * more of one kind. `new Set(['dueDate', 'urgent', 'tags'])` is that array. An object literal that
 * sets field values is a write of a record, not a second descriptor, and is not counted.
 */
export function fieldKeyListSites(file: string, text: string, byKind: ReadonlyMap<string, ReadonlySet<string>>, minKeys = 3): FieldKeyListSite[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const sites: FieldKeyListSite[] = []
  const names = (node: ts.Node): string[] => {
    if (!ts.isArrayLiteralExpression(node)) return []
    const listed: string[] = []
    for (const element of node.elements) {
      if (!ts.isStringLiteralLike(element)) return []
      listed.push(element.text)
    }
    return listed
  }
  const visit = (node: ts.Node) => {
    const listed = names(node)
    if (listed.length >= minKeys) {
      for (const [kind, keys] of byKind) {
        const hits = [...new Set(listed.filter((name) => keys.has(name)))]
        if (hits.length >= minKeys) {
          sites.push({ file, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, kind, keys: hits.sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)) })
          break
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return sites
}

const skipped = (file: string) => /\.(?:test|spec)\./u.test(file) || file.includes('.generated.') || file.startsWith('src/app/kindHooks/') || file.startsWith('src/learn/') || file.startsWith('src/eval/') || file.startsWith('src/test/') || file.startsWith('src/tests/') || file === 'src/domain/objectSchemas.ts'

/** Every field-name catalog in production `src/`, except the schema module that owns the descriptor. */
export function scanRepoFieldKeyLists(minKeys = 3): FieldKeyListSite[] {
  const byKind = fieldKeysByKind()
  return sourceFilesUnder('src').filter((file) => !skipped(file)).flatMap((file) => fieldKeyListSites(file, readFileSync(join(repoRoot, file), 'utf8'), byKind, minKeys))
}
