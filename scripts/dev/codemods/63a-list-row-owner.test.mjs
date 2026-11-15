import { splitLines } from '../../lib/splitLines.mjs'
import { describe, expect, it } from 'vitest'
import { ensureOwnerImport, rewriteListRows } from './63a-list-row-owner.mjs'

describe('63a list-row owner codemod', () => {
  it('turns a row literal into a listRowItem call, drops the meta twin and keeps generated blocks', () => {
    const source = [
      '  function rowItem(row: Row, overrides = {}) {',
      '    return {',
      '      id: row.id,',
      '      title: row.name,',
      '      meta: [',
      "        row.a ? 'A' : '',",
      "      ].filter(Boolean).join(' · '),",
      '      metaItems: rowMetaItems(row),',
      "      selected: row.id === (deps.selectedObjectIds.note ?? ''),",
      '      onClick: () => deps.openNotePanel(row.id),',
      '      onOpenWithMode: (mode) => deps.openNotePanel(row.id, mode),',
      '      ...overrides,',
      '    }',
      '  }',
      '  // ' + '<kind' + ':study:begin>',
      '  function studyItem(row: Row) {',
      '    return {',
      '      id: row.id,',
      '      title: row.title,',
      '      onClick: () => deps.openStudyPanel(row.id),',
      '      onOpenWithMode: (mode) => deps.openStudyPanel(row.id, mode),',
      '    }',
      '  }',
      '  // ' + '<kind' + ':study:end>',
    ].join('\n')
    const result = rewriteListRows(source)
    expect(result.rewritten).toBe(1)
    expect(result.skipped).toEqual([{ line: 15, reason: 'generated ' + '<kind' + ':NAME> block' }])
    expect(splitLines(result.source).slice(0, 9)).toEqual([
      '  function rowItem(row: Row, overrides = {}) {',
      '    return listRowItem({',
      '      id: row.id,',
      '      title: row.name,',
      '      metaItems: rowMetaItems(row),',
      '      selectedId: deps.selectedObjectIds.note,',
      '      open: deps.openNotePanel,',
      '    }, overrides)',
      '  }',
    ])
  })

  it('rewrites a mapped row and adds the owner import', () => {
    const source = [
      "import { x } from './y'",
      'const items = rows.map((row) => ({',
      '  id: row.id,',
      '  title: row.title,',
      '  onClick: () => open(row.id),',
      '  onOpenWithMode: (mode) => open(row.id, mode),',
      '}))',
    ].join('\n')
    const next = ensureOwnerImport(rewriteListRows(source).source, 'src/app/rows.ts')
    expect(splitLines(next)).toEqual([
      "import { x } from './y'",
      "import { listRowItem } from '../domain/dockItem'",
      'const items = rows.map((row) => listRowItem({',
      '  id: row.id,',
      '  title: row.title,',
      '  open: open,',
      '}))',
    ])
  })
})
