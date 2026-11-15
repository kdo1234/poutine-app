import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createExternalOpener, isOpenableDocument, openVaultFileExternally } from './externalOpen'

describe('external hand-offs (browser, System Settings, Finder)', () => {
  it('reach the OS when no log file is configured', async () => {
    const openExternal = vi.fn()
    const showItemInFolder = vi.fn()
    const appendLine = vi.fn()
    const opener = createExternalOpener({ openExternal, showItemInFolder, openPath: vi.fn(async () => ''), appendLine }, {})
    await opener.openExternal('https://example.com/')
    opener.showItemInFolder('/tmp/vault')
    expect(openExternal).toHaveBeenCalledWith('https://example.com/')
    expect(showItemInFolder).toHaveBeenCalledWith('/tmp/vault')
    expect(appendLine).not.toHaveBeenCalled()
  })

  it('are only recorded in automated runs (POUTINE_EXTERNAL_OPEN_LOG): nothing opens on the screen', async () => {
    const openExternal = vi.fn()
    const showItemInFolder = vi.fn()
    const lines: string[] = []
    const opener = createExternalOpener(
      { openExternal, showItemInFolder, openPath: vi.fn(async () => ''), appendLine: (_file, line) => lines.push(line) },
      { POUTINE_EXTERNAL_OPEN_LOG: '/tmp/run/external-opens.log' },
    )
    await opener.openExternal('https://example.invalid/')
    opener.showItemInFolder('/tmp/vault')
    expect(openExternal).not.toHaveBeenCalled()
    expect(showItemInFolder).not.toHaveBeenCalled()
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      { kind: 'open-external', target: 'https://example.invalid/' },
      { kind: 'show-item-in-folder', target: '/tmp/vault' },
    ])
  })

  it('opens a document in its default app and records it in automated runs', async () => {
    const openPath = vi.fn(async () => '')
    const lines: string[] = []
    const real = createExternalOpener({ openExternal: vi.fn(), showItemInFolder: vi.fn(), openPath, appendLine: vi.fn() }, {})
    await expect(real.openPath('/vault/attachment/report.pdf', 0o100644)).resolves.toEqual({ ok: true })
    expect(openPath).toHaveBeenCalledWith('/vault/attachment/report.pdf')
    openPath.mockResolvedValueOnce('No application knows how to open it')
    await expect(real.openPath('/vault/attachment/Notes.DOCX', 0o100600)).rejects.toThrow('No application knows how to open it')

    openPath.mockClear()
    const recording = createExternalOpener({ openExternal: vi.fn(), showItemInFolder: vi.fn(), openPath, appendLine: (_file, line) => lines.push(line) }, { POUTINE_EXTERNAL_OPEN_LOG: '/tmp/run/log' })
    await recording.openPath('/vault/attachment/photo.png', 0o100644)
    expect(openPath).not.toHaveBeenCalled()
    expect(lines.map((line) => JSON.parse(line))).toEqual([{ kind: 'open-path', target: '/vault/attachment/photo.png' }])
  })

  it('never launches what could run: only allowlisted document types without an execute bit open (SEC-2, SEC-3)', async () => {
    const openPath = vi.fn(async () => '')
    const real = createExternalOpener({ openExternal: vi.fn(), showItemInFolder: vi.fn(), openPath, appendLine: vi.fn() }, {})
    const refused = [
      '/v/a/Setup.EXE', 'C:\\v\\run.bat', '/v/a/tool.command', '/v/a/Thing.app', '/v/a/s.sh', '/v/a/link.webloc',
      // Not on any denylist, and still run or redirect: no extension (a script macOS opens in Terminal),
      // a .tool, a .fileloc shortcut, an unknown type, a web page or SVG whose scripts a browser runs.
      '/v/a/noextension', '/v/a/build.tool', '/v/a/Thing.fileloc', '/v/a/x.xyz', '/v/a/page.html', '/v/a/logo.svg', '/v/a/.pdf',
    ]
    for (const path of refused) {
      expect(isOpenableDocument(path, 0o100644)).toBe(false)
      await expect(real.openPath(path, 0o100644)).resolves.toEqual({ ok: false, reason: 'not-a-document' })
    }
    // A document type with an execute bit (a git import keeps 0755) is refused too.
    for (const mode of [0o100755, 0o100744, 0o100654, 0o100645]) {
      await expect(real.openPath('/v/a/report.pdf', mode)).resolves.toEqual({ ok: false, reason: 'not-a-document' })
    }
    expect(openPath).not.toHaveBeenCalled()
    for (const safe of ['/v/a/report.pdf', '/v/a/photo.JPEG', '/v/a/notes.docx', '/v/a/song.m4a', '/v/a/clip.mov']) expect(isOpenableDocument(safe, 0o100644)).toBe(true)
  })

  it('the stat mode of the real file reaches the document check (main wiring)', async () => {
    const openPath = vi.fn(async () => '')
    const real = createExternalOpener({ openExternal: vi.fn(), showItemInFolder: vi.fn(), openPath, appendLine: vi.fn() }, {})
    const statAs = (mode: number, dir = false) => async () => ({ mode, isDirectory: () => dir })
    await expect(openVaultFileExternally(real, '/v/a/report.pdf', statAs(0o100755))).resolves.toEqual({ ok: false, reason: 'not-a-document' })
    await expect(openVaultFileExternally(real, '/v/a/report.pdf', statAs(0o040755, true))).resolves.toEqual({ ok: false, reason: 'folder' })
    expect(openPath).not.toHaveBeenCalled()
    await expect(openVaultFileExternally(real, '/v/a/report.pdf', statAs(0o100644))).resolves.toEqual({ ok: true })
    expect(openPath).toHaveBeenCalledWith('/v/a/report.pdf')
  })

  it('electron/main.ts hands every URL/path to the OS through the opener, never through shell directly', () => {
    // The navigation-guard e2e (window.open to https) used to open the user's real browser.
    const main = readFileSync(join(__dirname, 'main.ts'), 'utf8')
    expect(main.match(/shell\.(openExternal|showItemInFolder|openPath)\(/gu) ?? []).toEqual([])
  })
})
