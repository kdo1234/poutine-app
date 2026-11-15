import { describe, expect, it } from 'vitest'
import { ESLint, Linter } from 'eslint'
import tsParser from '@typescript-eslint/parser'
import { actionIconImportsConfig, actionIconMessage, actionIconOwnerFile } from './actionIcons.mjs'

// R7b E5 (UI-1): the lucide edit, share and refresh glyphs are imported only by the owner.

const linter = new Linter({ configType: 'flat' })

function lint(code) {
  return linter.verify(code, [{
    files: ['**/*.tsx'],
    languageOptions: { parser: tsParser, ecmaVersion: 2022, sourceType: 'module', parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: actionIconImportsConfig.rules,
  }], 'fixture.tsx')
}

describe('action icon owner (no-restricted-imports)', () => {
  it('flags every lucide edit, share and refresh spelling and names the owner', () => {
    for (const name of ['Edit3', 'Pencil', 'Share', 'Share2', 'RefreshCw', 'RotateCw', 'Edit3Icon', 'LucideShare2']) {
      const messages = lint(`import { X, ${name} } from 'lucide-react'`)
      expect(messages, name).toHaveLength(1)
      expect(messages[0].message).toContain(actionIconMessage)
    }
    expect(lint("import { RefreshCw as Reload } from 'lucide-react'")).toHaveLength(1)
  })

  it('allows the owner exports, restore and compose glyphs', () => {
    expect(lint("import { RotateCcw, SquarePen, X } from 'lucide-react'")).toEqual([])
    expect(lint("import { EditActionIcon, RefreshActionIcon, ShareActionIcon } from './ActionIcons'")).toEqual([])
  })

  it('is wired into eslint.config.js for app files and exempts only the owner', async () => {
    const eslint = new ESLint()
    const rule = async (file) => (await eslint.calculateConfigForFile(file)).rules?.['no-restricted-imports']
    expect(await rule('src/components/SyncPanel.tsx')).toEqual(actionIconImportsConfig.rules['no-restricted-imports'].map((entry) => (entry === 'error' ? 2 : entry)))
    expect(await rule(actionIconOwnerFile)).toBeUndefined()
  })
})
