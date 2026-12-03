import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDockDropGatherer, dockDropCommands } from './dockFileDrop'
import { windowsFileIntake } from './platform/win32/fileIntake'

describe('files dropped on the Dock icon', () => {
  const dirs: string[] = []
  afterEach(async () => {
    vi.useRealTimers()
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('opens Quick Entry with the readable files and reports the others', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dock-drop-'))
    dirs.push(dir)
    await writeFile(join(dir, 'a.txt'), 'hello')
    const commands = await dockDropCommands([join(dir, 'a.txt'), join(dir, 'missing.txt')])
    expect(commands.map((command) => command.id)).toEqual(['quickEntry.open', 'share.failed'])
    expect(commands[0]).toMatchObject({ source: 'dock', files: [{ name: 'a.txt' }] })
    expect(commands[1]).toMatchObject({ text: expect.stringContaining('missing.txt could not be read') })
  })

  it('treats a Windows icon drop as a source', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'win-icon-drop-'))
    dirs.push(dir)
    const file = join(dir, 'note.txt')
    await writeFile(file, 'from the icon')
    const delivered: string[][] = []
    windowsFileIntake.secondLaunch(['Poutine.exe', file], (paths) => delivered.push(paths))
    const commands = await dockDropCommands(delivered[0] ?? [])
    expect(commands[0]).toMatchObject({ id: 'quickEntry.open', source: 'dock', files: [{ name: 'note.txt' }] })
  })

  it('sends nothing when no file is dropped', async () => {
    expect(await dockDropCommands([])).toEqual([])
  })

  it('gathers the open-file events of one drop into one call', () => {
    vi.useFakeTimers()
    const handle = vi.fn()
    const gather = createDockDropGatherer(handle, 100)
    gather('/a')
    gather('/b')
    expect(handle).not.toHaveBeenCalled()
    vi.advanceTimersByTime(100)
    expect(handle).toHaveBeenCalledWith(['/a', '/b'])
  })
})
