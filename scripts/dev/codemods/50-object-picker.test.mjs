import { describe, expect, it } from 'vitest'
import { rewriteObjectPickerFile } from './50-object-picker.mjs'

describe('object-picker codemod (item 50)', () => {
  it('deletes a raw limit with its doc comment and reads the named size', () => {
    const source = [
      "import { a } from './a'",
      '',
      '/** At most this many people per picker answer. */',
      'export const clipPeopleSearchLimit = 20',
      'export const keep = 100',
      'if (people.length >= clipPeopleSearchLimit) stop()',
      '',
    ].join('\n')
    const next = rewriteObjectPickerFile('electron/browserClipPeople.ts', source)
    expect(next).not.toContain('clipPeopleSearchLimit')
    expect(next).not.toContain('At most this many')
    expect(next).toContain('export const keep = 100')
    expect(next).toContain('people.length >= objectPickerSizes.clipPeople')
    expect(next).toContain("import { objectPickerSizes } from '../src/domain/objectPickerSizes'")
  })

  it('turns the old hook into useObjectPickerSearch with a named size and drops unused imports', () => {
    const source = [
      "import { useDebouncedObjectReferenceSearch } from './markdownObjectLinkSearch'",
      "import { referencePickerOptionLimit, other } from '../app/referenceOptionSearch'",
      'const rows = useDebouncedObjectReferenceSearch(search, open ? value : null, referencePickerOptionLimit)',
      'const more = useDebouncedObjectReferenceSearch(',
      '  search,',
      '  query,',
      '  60,',
      ')',
      '',
    ].join('\n')
    const next = rewriteObjectPickerFile('src/components/Picker.tsx', source)
    expect(next).toContain("const rows = useObjectPickerSearch(search, open ? value : null, 'referencePicker').results")
    expect(next).toContain("useObjectPickerSearch(search, query, 'toolbarObjectLink').results")
    expect(next).toContain("import { useObjectPickerSearch } from './objectPicker'")
    expect(next).toContain("import { other } from '../app/referenceOptionSearch'")
    expect(next).not.toContain('objectPickerSizes')
    expect(next).not.toContain('useDebouncedObjectReferenceSearch')
  })

  it('refuses a literal size it has no name for', () => {
    expect(() => rewriteObjectPickerFile('src/x.tsx', 'useDebouncedObjectReferenceSearch(s, q, 7)\n')).toThrow(/no named size/)
  })
})
