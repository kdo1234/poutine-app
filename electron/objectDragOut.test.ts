import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sourceRecord } from '../src/test/recordFixtures'
import { objectRelativePath } from '../src/domain/objectStorage'
import { serializeWorkspaceObject } from '../src/domain/objectYaml'
import {
  objectDragOutIcon,
  objectDragOutIconPng,
  objectDragOutReply,
  registerObjectDragOut,
  resolveObjectDragOutFile,
  type ObjectDragOutIcon,
} from './objectDragOut'
import { poutineElectronLogger } from './logger'

const roots: string[] = []

/** chmod 0o000 does not stop the owner reading on Windows. A read-data deny does, and delete still works. */
function denyOwnerRead(file: string): void {
  if (process.platform !== 'win32') {
    chmodSync(file, 0o000)
    return
  }
  const user = process.env.USERNAME ?? ''
  execFileSync('icacls', [file, '/inheritance:r'], { stdio: 'ignore' })
  execFileSync('icacls', [file, '/grant:r', `${user}:(D,DE,DC,WDAC,AD,REA,WEA)`], { stdio: 'ignore' })
  execFileSync('icacls', [file, '/deny', `${user}:(RD)`], { stdio: 'ignore' })
}

function allowOwnerRead(file: string): void {
  if (process.platform !== 'win32') {
    chmodSync(file, 0o644)
    return
  }
  execFileSync('icacls', [file, '/remove:d', process.env.USERNAME ?? ''], { stdio: 'ignore' })
  // Modify, not read alone: the test deletes the file next, and a folder outside the user folder need not let its owner delete a child.
  execFileSync('icacls', [file, '/grant:r', `${process.env.USERNAME ?? ''}:(M)`], { stdio: 'ignore' })
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempDir() {
  const root = mkdtempSync(join(tmpdir(), 'poutine-drag-out-'))
  roots.push(root)
  return root
}

function writeVaultFile(root: string, relativePath: string, text: string) {
  const absolute = join(root, relativePath)
  mkdirSync(join(absolute, '..'), { recursive: true })
  writeFileSync(absolute, text)
  return absolute
}

const icon: ObjectDragOutIcon = { isEmpty: () => false }

function drag(payload: unknown, mounted: readonly string[], platform = 'darwin') {
  const startDrag = vi.fn()
  const started = objectDragOutReply(payload, { platform, mountedRoots: mounted, icon, startDrag })
  return { started, startDrag }
}

describe('object drag-out (SM15)', () => {
  it('drags the file named by the object id, and ignores a renderer path', () => {
    const root = tempDir()
    const relative = objectRelativePath('note', 'note_a1')
    const written = writeVaultFile(root, relative, '# Hello\n')
    const payload = { root, kind: 'note', id: 'note_a1', file: '/etc/passwd' }
    expect(resolveObjectDragOutFile(payload, [root])).toBe(realpathSync(written))
    const { started, startDrag } = drag(payload, [root])
    expect(started).toBe(true)
    expect(startDrag).toHaveBeenCalledWith({ file: realpathSync(written), icon })
  })

  it('drags page 1 of an image source, which has no assetPath (CAM-1 item 8)', () => {
    const root = tempDir()
    const scan = sourceRecord({ id: 'source_scan12345', mediaType: 'image', assetPath: '', pages: [{ id: 'pg_aaaaaaaaaa', width: 1, height: 1, ocrStatus: 'done' }, { id: 'pg_bbbbbbbbbb', width: 1, height: 1, ocrStatus: 'done' }] })
    writeVaultFile(root, objectRelativePath('source', scan.id), serializeWorkspaceObject('source', scan, { preserveUnknownFrom: null }))
    writeVaultFile(root, 'assets/source_scan12345/pg_bbbbbbbbbb.jpg', 'two')
    const first = writeVaultFile(root, 'assets/source_scan12345/pg_aaaaaaaaaa.jpg', 'one')
    expect(resolveObjectDragOutFile({ root, kind: 'source', id: scan.id }, [root])).toBe(realpathSync(first))
  })

  it('drags a source file of any type from its assetPath, and nothing for a web clip (SRC-U7)', () => {
    const root = tempDir()
    const zip = sourceRecord({ id: 'source_zip12345', mediaType: 'other', originalFileName: 'photos.zip', assetPath: 'assets/source_zip12345/photos.zip' })
    writeVaultFile(root, objectRelativePath('source', zip.id), serializeWorkspaceObject('source', zip, { preserveUnknownFrom: null }))
    const asset = writeVaultFile(root, 'assets/source_zip12345/photos.zip', 'zip')
    expect(resolveObjectDragOutFile({ root, kind: 'source', id: zip.id }, [root])).toBe(realpathSync(asset))
    const web = sourceRecord({ id: 'source_web12345', mediaType: 'web', assetPath: '' })
    writeVaultFile(root, objectRelativePath('source', web.id), serializeWorkspaceObject('source', web, { preserveUnknownFrom: null }))
    expect(resolveObjectDragOutFile({ root, kind: 'source', id: web.id }, [root])).toBeNull()
  })

  it('refuses a vault this window has not mounted, another platform, an empty icon, and a missing file', () => {
    const root = tempDir()
    const other = tempDir()
    writeVaultFile(root, objectRelativePath('note', 'note_a1'), '# Hello\n')
    const payload = { root, kind: 'note', id: 'note_a1' }
    expect(resolveObjectDragOutFile(payload, [other])).toBeNull()
    expect(resolveObjectDragOutFile(payload, [])).toBeNull()
    expect(resolveObjectDragOutFile({ root, kind: 'note', id: '../note_a1' }, [root])).toBeNull()
    expect(resolveObjectDragOutFile({ root, kind: 'chat', id: 'chat_1' }, [root])).toBeNull()
    expect(drag(payload, [root], 'aix').started).toBe(false)
    expect(drag(payload, [root], 'linux').started).toBe(true)
    const startDrag = vi.fn()
    expect(objectDragOutReply(payload, { platform: 'darwin', mountedRoots: [root], icon: { isEmpty: () => true }, startDrag })).toBe(false)
    expect(startDrag).not.toHaveBeenCalled()
    expect(drag({ root, kind: 'note', id: 'note_a1' }, [root]).startDrag).toHaveBeenCalled()
    rmSync(join(root, objectRelativePath('note', 'note_a1')))
    expect(resolveObjectDragOutFile(payload, [root])).toBeNull()
  })

  it('drags on Windows with a normal non-empty icon and refuses an empty one', () => {
    const root = tempDir()
    const relative = objectRelativePath('note', 'note_a1')
    const written = writeVaultFile(root, relative, '# Hello\n')
    const payload = { root, kind: 'note', id: 'note_a1' }
    const { started, startDrag } = drag(payload, [root], 'win32')
    expect(started).toBe(true)
    expect(startDrag).toHaveBeenCalledWith({ file: realpathSync(written), icon })
    expect(icon.isEmpty()).toBe(false)
    const emptyDrag = vi.fn()
    expect(objectDragOutReply(payload, { platform: 'win32', mountedRoots: [root], icon: { isEmpty: () => true }, startDrag: emptyDrag })).toBe(false)
    expect(emptyDrag).not.toHaveBeenCalled()
  })

  it('refuses a file whose real path leaves the vault through a directory symlink', () => {
    const root = tempDir()
    const outside = tempDir()
    mkdirSync(join(outside, 'note'), { recursive: true })
    writeFileSync(join(outside, 'note', 'note_a1.md'), '# Outside\n')
    symlinkSync(join(outside, 'note'), join(root, 'note'))
    const { started, startDrag } = drag({ root, kind: 'note', id: 'note_a1' }, [root])
    expect(started).toBe(false)
    expect(startDrag).not.toHaveBeenCalled()
  })

  it('builds a non-empty icon from the PNG and answers the sync drag channel', () => {
    expect(objectDragOutIconPng.subarray(0, 4).toString('hex')).toBe('89504e47')
    expect(objectDragOutIcon(() => ({ isEmpty: () => true }))).toBeNull()
    expect(objectDragOutIcon((png) => ({ isEmpty: () => false, bytes: png.length }))?.bytes).toBe(objectDragOutIconPng.length)
    const root = tempDir()
    writeVaultFile(root, objectRelativePath('task', 'task_a1'), 'id = "task_a1"\n')
    type DragSender = { id: number; startDrag: (item: { file: string; icon: ObjectDragOutIcon }) => void }
    type DragEvent = { sender: DragSender; returnValue?: unknown }
    let listener: ((event: DragEvent, payload: unknown) => void) | undefined
    const ipc = {
      on(_channel: string, next: unknown) { listener = next as typeof listener },
    }
    registerObjectDragOut<ObjectDragOutIcon, DragSender>(ipc, {
      platform: 'darwin',
      mountedRoots: () => [root],
      createIcon: () => ({ isEmpty: () => false }),
      startDrag: (sender, item) => { sender.startDrag(item) },
    })
    if (!listener) throw new Error('drag-out channel was not registered')
    const startDrag = vi.fn()
    const event: DragEvent = { sender: { id: 4, startDrag }, returnValue: undefined }
    listener(event, { root, kind: 'task', id: 'task_a1' })
    expect(event.returnValue).toBe(true)
    expect(startDrag).toHaveBeenCalledWith(expect.objectContaining({ file: realpathSync(join(root, objectRelativePath('task', 'task_a1'))) }))
    const refused: DragEvent = { sender: { id: 4, startDrag: vi.fn() }, returnValue: undefined }
    listener(refused, { root: join(root, 'nope'), kind: 'task', id: 'task_a1' })
    expect(refused.returnValue).toBe(false)
    expect(refused.sender.startDrag).not.toHaveBeenCalled()
  })

  it('logs an unreadable source record or asset and still refuses the drag; a missing file does not log', () => {
    const logged = vi.spyOn(poutineElectronLogger, 'exception').mockImplementation(() => undefined)
    const root = tempDir()
    const record = sourceRecord({ id: 'source_abc12345', mediaType: 'other', originalFileName: 'Q3 Report.pdf', assetPath: 'assets/source_abc12345/Q3 Report.pdf' })
    const objectFile = writeVaultFile(root, objectRelativePath('source', record.id), ':::')
    try {
      expect(resolveObjectDragOutFile({ root, kind: 'source', id: record.id }, [root])).toBeNull()
      expect(logged.mock.calls.map((call) => call[0])).toContain('object_drag.record_unreadable')
      logged.mockClear()
      writeFileSync(objectFile, serializeWorkspaceObject('source', record, { preserveUnknownFrom: null }))
      denyOwnerRead(objectFile)
      expect(resolveObjectDragOutFile({ root, kind: 'source', id: record.id }, [root])).toBeNull()
      expect(logged.mock.calls.map((call) => call[0])).toContain('object_drag.asset_unreadable')
      logged.mockClear()
      allowOwnerRead(objectFile)
      rmSync(objectFile)
      expect(resolveObjectDragOutFile({ root, kind: 'source', id: record.id }, [root])).toBeNull()
      expect(logged.mock.calls.map((call) => call[0])).not.toContain('object_drag.asset_unreadable')
    } finally {
      if (existsSync(objectFile)) allowOwnerRead(objectFile)
      logged.mockRestore()
    }
  })
})
