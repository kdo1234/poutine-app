import { splitLines } from '../../lib/splitLines.mjs'
import { describe, expect, it } from 'vitest'
import { toAppErrorNotice, toShowAppErrorType, withSupersedes } from './58-app-error-notice.mjs'

describe('app error notice codemod', () => {
  it('unwraps a one-entry list call, a mock assertion and a setter type', () => {
    const source = [
      'type Ctx = {',
      '  setVaultErrors: (errors: { path: string; message: string }[]) => void',
      '  other?: (errors: Array<{ path: string; message: string }>) => void',
      '}',
      "ctx.setVaultErrors([vaultWriteErrorEntry(path, error, 'Unable to save, sorry.')])",
      'deps.setVaultErrors([{',
      "  path: 'a/b.md',",
      '  message: `x ${[1, 2].join(",")}`,',
      '}])',
      "expect(setVaultErrors).toHaveBeenCalledWith([{ path: 'p', message: expect.stringMatching(/^a \\(EACCES\\)$/su) }])",
    ].join('\n')
    const { text, undecided } = toAppErrorNotice(source)
    expect(undecided).toEqual([])
    expect(text).toContain('  showAppError: (entry: { path: string; message: string }) => void')
    expect(text).toContain("ctx.showAppError(vaultWriteErrorEntry(path, error, 'Unable to save, sorry.'))")
    expect(text).toContain("deps.showAppError({\n  path: 'a/b.md',\n  message: `x ${[1, 2].join(\",\")}`,\n})")
    expect(text).toContain("expect(showAppError).toHaveBeenCalledWith({ path: 'p', message: expect.stringMatching(/^a \\(EACCES\\)$/su) })")
  })

  it('leaves an updater, a two-entry list and a mock call list for a hand edit', () => {
    const source = [
      "setVaultErrors((current) => [...current, { path: 'note', message }])",
      "setVaultErrors([{ path: 'a', message: 'x' }, { path: 'b', message: 'y' }])",
      'const calls = vi.mocked(ctx.setVaultErrors).mock.calls',
    ].join('\n')
    const { text, undecided } = toAppErrorNotice(source)
    expect(undecided).toEqual([1, 2, 3])
    expect(text).toContain("showAppError([{ path: 'a', message: 'x' }, { path: 'b', message: 'y' }])")
  })

  it('types each showAppError dependency as ShowAppError and imports it once', () => {
    const typed = toShowAppErrorType([
      "import { appErrorEntry } from '../../services/vaultFileErrorMessage'",
      'type Ctx = {',
      '  showAppError: (entry: { path: string; message: string }) => void',
      '  other?: (entry: AppErrorEntry) => void',
      '}',
    ].join('\n'), 'src/app/orchestrators/x.ts').text
    expect(typed).toContain("import { appErrorEntry, type ShowAppError } from '../../services/vaultFileErrorMessage'")
    expect(typed).toContain('  showAppError: ShowAppError')
    expect(typed).toContain('  other?: (entry: AppErrorEntry) => void')
    const added = toShowAppErrorType("import { a } from './a'\nlet showAppError?: (entry: AppErrorEntry) => void\n", 'src/components/y.ts').text
    expect(added).toBe("import { a } from './a'\nimport type { ShowAppError } from '../services/vaultFileErrorMessage'\nlet showAppError?: ShowAppError\n")
  })

  it('passes the operation to each one-argument call that matches, a multi-line one included', () => {
    const source = [
      "ctx.showAppError(vaultWriteErrorEntry(path, error, 'Unable to save note.'))",
      "showAppError({ path, message: 'Unable to merge notes.' })",
      'deps.showAppError({',
      "  path: 'Speech recognition',",
      '  message: `Unable to save ${name}`,',
      '})',
      "showAppError(entry, { supersedes: 'save' })",
    ].join('\n')
    const { text } = withSupersedes(source, 'save', /Unable to save/u)
    expect(splitLines(text)).toEqual([
      "ctx.showAppError(vaultWriteErrorEntry(path, error, 'Unable to save note.'), { supersedes: 'save' })",
      "showAppError({ path, message: 'Unable to merge notes.' })",
      'deps.showAppError({',
      "  path: 'Speech recognition',",
      '  message: `Unable to save ${name}`,',
      "}, { supersedes: 'save' })",
      "showAppError(entry, { supersedes: 'save' })",
    ])
  })
})
