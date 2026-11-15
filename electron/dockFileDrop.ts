import { basename } from 'node:path'
import type { PoutineAppCommand } from '../src/platform/appCommandTypes'
import { appCommandFromMacSharePayload, readIntakeFile } from './macShareQueue'
import type { InboxImportFile } from '../src/domain/inboxImport'

/** How long `open-file` events for one drop are gathered: macOS sends one event per dropped file. */
const dockDropGatherMs = 150

/**
 * Files dropped on the Dock icon (macOS `open-file`) enter through the capture intake (F1): the
 * same size and type checks as a share (`readIntakeFile`), then Quick Entry opens with the files
 * so the text can be an optional note. The saved objects are sources (`source: 'dock'`).
 * Returns the Quick Entry command (null when nothing could be kept) and a notice for the files
 * that could not be, sent as a `share.failed` command.
 */
export async function dockDropCommands(paths: readonly string[]): Promise<PoutineAppCommand[]> {
  const files: InboxImportFile[] = []
  const failures: string[] = []
  for (const path of paths) {
    const read = await readIntakeFile(path, basename(path))
    if ('failure' in read) failures.push(read.failure)
    else files.push(read.file)
  }
  const commands: PoutineAppCommand[] = []
  const quickEntry = appCommandFromMacSharePayload({}, files)
  if (quickEntry && quickEntry.id === 'quickEntry.open') commands.push({ ...quickEntry, source: 'dock' })
  if (failures.length > 0) commands.push({ id: 'share.failed', shareId: 'dock-drop', text: `Part of a drop wasn't saved: ${failures.join(' ')}` })
  return commands
}

/** Gathers the paths of one drop, then hands them over once. */
export function createDockDropGatherer(handle: (paths: string[]) => void, delayMs = dockDropGatherMs) {
  let pending: string[] = []
  let timer: ReturnType<typeof setTimeout> | null = null
  return (path: string) => {
    pending.push(path)
    if (timer) return
    timer = setTimeout(() => {
      const paths = pending
      pending = []
      timer = null
      handle(paths)
    }, delayMs)
  }
}
