import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { grantOpenDialogFile, ReadOnlyImportRoots } from './readOnlyImportRoots'

describe('ReadOnlyImportRoots: a file picked in an open dialog is readable, never writable', () => {
  it('a file picked in an open dialog is readable but never writable; only a save-dialog pick is (SEC-1)', async () => {
    const roots = new ReadOnlyImportRoots()
    roots.grantFile('/Users/me/Desktop/attachment.pdf')
    roots.grantFile(null)
    roots.grantFile('  ')
    await expect(roots.grantedReadPath('/Users/me/Desktop/attachment.pdf')).resolves.toBe(resolve('/Users/me/Desktop/attachment.pdf'))
    await expect(roots.grantedReadPath('/Users/me/Desktop/other.pdf')).resolves.toBeNull()
    await expect(roots.grantedReadPath(42)).resolves.toBeNull()
  })

  it('an open-file dialog grants the first path, and a cancel grants nothing', async () => {
    const roots = new ReadOnlyImportRoots()
    const shown: { properties?: readonly string[] }[] = []
    const show = async (options: { properties?: readonly string[] }) => {
      shown.push(options)
      return { canceled: false, filePaths: ['/Users/me/Desktop/picked.txt', '/Users/me/Desktop/other.txt'] }
    }
    await expect(grantOpenDialogFile(roots, show, { title: 'Open' })).resolves.toBe('/Users/me/Desktop/picked.txt')
    expect(shown[0]?.properties).toEqual(['openFile', 'dontAddToRecent'])
    await expect(roots.grantedReadPath('/Users/me/Desktop/picked.txt')).resolves.toBe(resolve('/Users/me/Desktop/picked.txt'))
    await expect(roots.grantedReadPath('/Users/me/Desktop/other.txt')).resolves.toBeNull()
    await expect(grantOpenDialogFile(roots, async () => ({ canceled: true, filePaths: ['/Users/me/Desktop/nope.txt'] }), { title: 'Open' })).resolves.toBeNull()
    await expect(roots.grantedReadPath('/Users/me/Desktop/nope.txt')).resolves.toBeNull()
  })

  it('open dialogs grant read-only files; only the save dialog grants a writable one', () => {
    const main = readFileSync('electron/main.ts', 'utf8')
    const app = readFileSync('electron/appIpc.ts', 'utf8')
    const vault = readFileSync('electron/vaultIpc.ts', 'utf8')
    const handler = (source: string, channel: string) => {
      const start = source.indexOf(`'${channel}'`)
      expect(start, channel).toBeGreaterThan(0)
      const columnEnd = source.indexOf('\n})\n', start)
      const indentedEnd = source.indexOf('\n  })\n', start)
      const ends = [columnEnd, indentedEnd].filter((end) => end > start)
      const end = ends.length === 0 ? -1 : Math.min(...ends)
      return source.slice(start, end > start ? end : undefined)
    }
    for (const channel of ['app:chooseSourceFile', 'app:chooseEvalConfigFile']) {
      expect(handler(app, channel), channel).toContain('grantOpenDialogFile(deps.importReadRoots,')
      expect(handler(app, channel), channel).not.toContain('grantWritableStandaloneFile')
    }
    expect(handler(vault, 'vault:chooseEvalFile')).toContain('grantOpenDialogFile(deps.importReadRoots,')
    expect(handler(vault, 'vault:chooseEvalFile')).not.toContain('grantWritableStandaloneFile')
    const rootsSource = readFileSync('electron/readOnlyImportRoots.ts', 'utf8')
    expect(rootsSource).toContain('importReadRoots.grantFile(filePath)')
    expect(rootsSource).not.toContain('grantWritableStandaloneFile')
    expect(handler(app, 'app:chooseEvalConfigSaveFile')).toContain('grantWritableStandaloneFile(filePath)')
    expect(main.match(/grantWritableStandaloneFile\(/gu)?.length).toBe(1) // definition stays in main
    expect(app.match(/grantWritableStandaloneFile\(/gu)?.length).toBe(1) // the save dialog
  })

  it('vault read handlers accept a granted file; write handlers do not', () => {
    const vault = readFileSync('electron/vaultIpc.ts', 'utf8')
    for (const readChannel of ['vault:readFile', 'vault:readFileIfPresent', 'vault:readFileTail', 'vault:readBinaryFile', 'vault:fileExists']) {
      const line = vault.split('\n').find((text) => text.includes(`ipc.handle('${readChannel}'`)) ?? ''
      expect(line, readChannel).not.toBe('')
      const body = vault.slice(vault.indexOf(line), vault.indexOf(line) + 400)
      expect(body, readChannel).toMatch(/importReadRoots\.grantedReadPath\(|assertSenderReadableFilePath\(/)
    }
    for (const writeChannel of ['vault:writeFile', 'vault:writeFileIfUnchanged', 'vault:queueTextWrite', 'vault:writeBinaryFile', 'vault:deleteFile', 'vault:moveFile', 'vault:moveFileIfPresent']) {
      const start = vault.indexOf(`ipc.handle('${writeChannel}'`)
      expect(start, writeChannel).toBeGreaterThan(-1)
      expect(vault.slice(start, start + 500), writeChannel).not.toContain('importReadRoots')
    }
  })
})
