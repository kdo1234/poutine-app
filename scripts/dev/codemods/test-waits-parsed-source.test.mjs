import { describe, expect, it } from 'vitest'
import { rewrite } from './test-waits-parsed-source.mjs'

describe('test-waits-parsed-source codemod', () => {
  it('rewrites a five-argument parse, a kind with its own call and a multi-line one, and leaves other parses', () => {
    const source = [
      "import ts from 'typescript'",
      "const a = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)",
      'const b = ts.createSourceFile(',
      "  kind === 'tsx' ? 'f.tsx' : 'f.ts',",
      '  source,',
      '  ts.ScriptTarget.Latest,',
      '  true,',
      '  ts.ScriptKind.TS,',
      ')',
      'const c = ts.createSourceFile(rel, text, ts.ScriptTarget.ES2020)',
      '',
    ].join('\n')
    const { text, count } = rewrite(source, './parsedSource.mjs')
    expect(count).toBe(2)
    expect(text).toBe([
      "import ts from 'typescript'",
      "import { parsedSource } from './parsedSource.mjs'",
      "const a = parsedSource(rel, text, rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)",
      "const b = parsedSource(kind === 'tsx' ? 'f.tsx' : 'f.ts', source, ts.ScriptKind.TS)",
      'const c = ts.createSourceFile(rel, text, ts.ScriptTarget.ES2020)',
      '',
    ].join('\n'))
  })
})
