import { useEffect, useState } from 'react'
import { filePreviewBlob, filePreviewMessage, fileReadFailure, type FilePreviewKind, type FilePreviewState, type FilePreviewTarget } from '../domain/filePreview'
import { TextButton } from './TextButton'
import { platformApi, corePlatformApi } from '../platform/platformApi'
import { openExternallyFailedNotice, openExternallyRefusalText } from '../domain/appNotices'
import { errorMessageOr } from '../domain/errors'
import { publishAppNotice, reportUiPromiseFailure } from '../app/appNoticeStore'
import { joinVaultPath } from '../domain/vaultPathIdentity'

function useFilePreview(vaultPath: string, target: FilePreviewTarget): FilePreviewState {
  const { relativePath, mimeType, kind } = target
  const api = platformApi()
  const unsupported = !kind || !relativePath || !vaultPath ? 'type' : typeof api?.readBinaryFile === 'function' ? null : 'platform'
  const key = `${vaultPath}\u0000${relativePath}\u0000${kind ?? ''}\u0000${mimeType}`
  const [loaded, setLoaded] = useState<{ key: string; preview: FilePreviewState } | null>(null)
  useEffect(() => {
    const reader = platformApi()
    if (unsupported || !kind || !reader?.readBinaryFile) return
    let revoked = false
    let objectUrl = ''
    const pending = reader.readBinaryFile(joinVaultPath(vaultPath, relativePath))
    void (async () => {
      let bytes: Awaited<typeof pending>
      try {
        bytes = await pending
      } catch (error: unknown) {
        if (!revoked) setLoaded({ key, preview: fileReadFailure(error) })
        return
      }
      if (revoked) return
      const blob = filePreviewBlob(new Uint8Array(bytes), kind, mimeType)
      if (!blob) {
        setLoaded({ key, preview: { state: 'unreadable', invalid: kind } })
        return
      }
      objectUrl = URL.createObjectURL(blob)
      setLoaded({ key, preview: { state: 'ready', url: objectUrl } })
    })()
    return () => {
      revoked = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [key, kind, relativePath, mimeType, vaultPath, unsupported])
  if (unsupported) return { state: 'unsupported', reason: unsupported }
  return loaded?.key === key ? loaded.preview : { state: 'loading' }
}

/** Open externally: the platform opens the file in another app; a refusal (a folder, a program) or a failure (no app for it) says why. */
async function openFileExternally(vaultPath: string, relativePath: string) {
  try {
    const result = await corePlatformApi()?.openVaultFileExternally(vaultPath, relativePath)
    if (result && !result.ok) publishAppNotice(openExternallyFailedNotice(openExternallyRefusalText(result.reason)))
  } catch (error) {
    publishAppNotice(openExternallyFailedNotice(errorMessageOr(error, "Poutine couldn't open the file in another app.")))
  }
}

export function FilePreview({ vaultPath, target }: { vaultPath: string; target: FilePreviewTarget }) {
  const resolved = target
  const preview = useFilePreview(vaultPath, resolved ?? { relativePath: '', mimeType: '', fileName: '', title: '', kind: null })
  if (!resolved?.fileName) return null
  const kind: FilePreviewKind | null = resolved.kind
  if (preview.state !== 'ready') {
    const api = platformApi()
    // Show File and Open externally: the file is there but no preview shows it (a missing file has nothing to show).
    const fileThere = Boolean(vaultPath) && Boolean(resolved.relativePath) && (preview.state === 'unreadable' || preview.state === 'unsupported')
    const showFile = fileThere && typeof api?.revealVaultFile === 'function'
    const openExternally = fileThere && typeof api?.openVaultFileExternally === 'function'
    return (
      <div className="file-preview-note" role={preview.state === 'loading' ? 'status' : undefined}>
        <p>{filePreviewMessage(preview)}</p>
        {openExternally ? <TextButton variant="subtle" onClick={() => { void openFileExternally(vaultPath, resolved.relativePath) }}>Open Externally</TextButton> : null}
        {showFile ? <TextButton variant="subtle" onClick={() => { void api?.revealVaultFile?.(vaultPath, resolved.relativePath).catch((error: unknown) => { reportUiPromiseFailure(error) }) }}>Show File</TextButton> : null}
      </div>
    )
  }
  if (kind === 'image') return <img className="file-preview-image" src={preview.url} alt={resolved.title || resolved.fileName} />
  // The blob is always application/pdf with a %PDF- header (filePreviewBlob), so the frame
  // only ever hosts Chromium's PDF viewer. No `sandbox`: Chromium refuses to run the PDF viewer
  // in a sandboxed frame.
  if (kind === 'pdf') return <iframe className="file-preview-pdf" title={resolved.title || resolved.fileName} src={preview.url} />
  return null
}
