// Hand-offs from the app to the OS (system browser, System Settings, Finder).
//
// Automated runs (the Electron e2e harness, agent-driven temp-profile runs) set
// POUTINE_EXTERNAL_OPEN_LOG to a file: every hand-off is then appended there as one JSON
// line instead of reaching the OS, so a test that exercises "open in browser" / "Open
// Settings" / "Reveal in Finder" never opens a window on the user's screen or makes a
// real network request, and can assert what would have been opened.
import { appendBytesSync } from './atomicWrite'
import { launchSeam } from './devOnlyEnv'

type ExternalOpenKind = 'open-external' | 'show-item-in-folder' | 'open-path'

export type ExternalOpenDeps = {
  openExternal: (url: string) => Promise<void> | void
  showItemInFolder: (path: string) => void
  /** Electron's `shell.openPath`: the file in its default app; resolves to an error message, '' on success. */
  openPath: (path: string) => Promise<string>
  appendLine?: (file: string, line: string) => void
}

export type ExternalOpener = {
  openExternal: (url: string) => Promise<void>
  showItemInFolder: (path: string) => void
  /** The file (`stat` mode `mode`) in the system's default app, when it is a document (`isOpenableDocument`). */
  openPath: (path: string, mode: number) => Promise<{ ok: true } | { ok: false; reason: 'not-a-document' }>
}

/**
 * The file types "Open externally" hands to their default app: documents, pictures, audio and video,
 * which the OS shows rather than runs (SEC-2, SEC-3). An attachment is data the user, an import or a
 * sync peer put in the vault, so anything else is refused, Show File reveals it instead: programs,
 * scripts, bundles, shortcuts (.fileloc, .webloc), .tool and a file with no extension, which macOS
 * runs in Terminal when it has the execute bit. Web pages and SVG are left out too: a browser runs
 * their scripts.
 */
const documentExtensions = new Set([
  'pdf', 'txt', 'md', 'markdown', 'rtf', 'csv', 'tsv', 'json', 'yaml', 'yml', 'toml', 'log', 'epub',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'pages', 'numbers', 'key',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'tif', 'tiff', 'bmp', 'avif',
  'mp3', 'm4a', 'aac', 'wav', 'aif', 'aiff', 'flac', 'ogg', 'opus', 'mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi',
])

/** Any of the owner, group or other execute bits of a `stat` mode. */
const executeBits = 0o111

/** Whether a file at `path` with `stat` mode `mode` opens as a document: an allowlisted extension and no execute bit. */
export function isOpenableDocument(path: string, mode: number): boolean {
  if ((mode & executeBits) !== 0) return false
  const name = path.split(/[\\/]/u).pop() ?? ''
  const dot = name.lastIndexOf('.')
  return dot > 0 && documentExtensions.has(name.slice(dot + 1).toLowerCase())
}

export function createExternalOpener(deps: ExternalOpenDeps, env: NodeJS.ProcessEnv = process.env): ExternalOpener {
  const logFile = launchSeam(env, 'POUTINE_EXTERNAL_OPEN_LOG')?.trim()
  const append = deps.appendLine ?? appendBytesSync
  const record = (kind: ExternalOpenKind, target: string) => {
    append(logFile!, `${JSON.stringify({ kind, target })}\n`)
  }
  return {
    async openExternal(url) {
      if (logFile) return record('open-external', url)
      await deps.openExternal(url)
    },
    showItemInFolder(path) {
      if (logFile) return record('show-item-in-folder', path)
      deps.showItemInFolder(path)
    },
    async openPath(path, mode) {
      if (!isOpenableDocument(path, mode)) return { ok: false, reason: 'not-a-document' }
      if (logFile) {
        record('open-path', path)
        return { ok: true }
      }
      const failure = await deps.openPath(path)
      if (failure) throw new Error(failure)
      return { ok: true }
    },
  }
}

/** An attachment's Open externally: the file's real `stat` mode reaches `isOpenableDocument`; a folder is refused. */
export async function openVaultFileExternally(
  opener: Pick<ExternalOpener, 'openPath'>,
  file: string,
  statFile: (path: string) => Promise<{ mode: number; isDirectory: () => boolean }>,
): Promise<{ ok: true } | { ok: false; reason: 'folder' | 'not-a-document' }> {
  const info = await statFile(file)
  if (info.isDirectory()) return { ok: false, reason: 'folder' }
  return await opener.openPath(file, info.mode)
}
