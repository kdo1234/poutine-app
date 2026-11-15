// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import ts from 'typescript'
import { sourceFilesUnder } from './referenceIdentityScan'

// APP-2, KIND-3, STORE-4: a draft is named after its field and keyed by its object's id
// (CFG-B1b-1). `project`, `task`, `participant`, `owner` and `suggestion` were draft names that
// differed from the field (`projectId`, `taskId`, `participants`/`members`, `ownerId`,
// `taskSuggestions`); none may come back. A transcript's own text is a field named `transcript`.
const oldNames = new Set(['project', 'task', 'transcript', 'participant', 'owner', 'suggestion'])
const draftCallees = new Set(['draftField', 'patchDraft', 'patchFieldDraft'])
const transcriptTextFiles = new Set([
  'src/app/transcriptPanelRecord.ts', 'src/domain/objectEditorState.ts', 'src/components/TranscriptObjectPanel.tsx', 'src/app/useTranscription.tsx',
])

function oldDraftNameHits(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const hits: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = ts.isIdentifier(node.expression) ? node.expression.text
        : ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : ''
      const arg = node.arguments[callee === 'patchFieldDraft' ? 0 : 1]
      if (draftCallees.has(callee) && arg && ts.isStringLiteral(arg) && oldNames.has(arg.text)
        && !(arg.text === 'transcript' && transcriptTextFiles.has(file))) {
        hits.push(`${file}:${source.getLineAndCharacterOfPosition(arg.getStart()).line + 1} '${arg.text}'`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return hits
}

describe('draft names', () => {
  it('no draft uses a name that isn\'t the kind\'s field', () => {
    const hits = sourceFilesUnder('src')
      .filter((file) => !/\.test\.tsx?$/.test(file) && /\.tsx?$/.test(file))
      .flatMap((file) => oldDraftNameHits(file, readFileSync(file, 'utf8')))
    expect(hits).toEqual([])
  })

  it('sees an old name in a draft call', () => {
    expect(oldDraftNameHits('src/app/x.ts', "draftField(id, 'project', '')")).toHaveLength(1)
    expect(oldDraftNameHits('src/app/x.ts', "ctx.patchDraft(id, 'projectId', '')")).toHaveLength(0)
  })
})
