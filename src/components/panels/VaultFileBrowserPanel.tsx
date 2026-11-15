import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { FileText, Folder } from 'lucide-react'
import { RefreshActionIcon } from '../ActionIcons'
import { buildVaultFileTree, listVaultFiles, type VaultFileEntry, type VaultFileTreeNode } from '../../services/vaultFileBrowser'
import { noVaultSelectedLabel } from '../../domain/vaultSelection'
import { PanelIconButton } from '../PanelIconButton'
import { ProgressIndicator } from '../FormAtoms'
import { DockLoadMoreButton } from '../DockListControls'
import { countLabelWithZero } from '../../domain/listCounts'
import { errorMessageOr } from '../../domain/errors.ts'

type LoadState =
  | { status: 'idle'; files: VaultFileEntry[]; error: string }
  | { status: 'loading'; files: VaultFileEntry[]; error: string }
  | { status: 'ready'; files: VaultFileEntry[]; error: string }
  | { status: 'error'; files: VaultFileEntry[]; error: string }

export function VaultFileBrowserPanel({
  vaultPath,
  onOpenFile,
}: {
  vaultPath: string
  onOpenFile: (file: VaultFileEntry) => void | Promise<void>
}): ReactNode {
  const [state, setState] = useState<LoadState>({ status: 'idle', files: [], error: '' })
  const canLoad = vaultPath.trim() !== '' && vaultPath !== noVaultSelectedLabel

  const refreshFiles = useCallback(async () => {
    if (!canLoad) {
      setState({ status: 'error', files: [], error: 'Choose a vault before browsing files.' })
      return
    }
    setState((current) => ({ ...current, status: 'loading', error: '' }))
    try {
      const files = await listVaultFiles(vaultPath)
      setState({ status: 'ready', files, error: '' })
    } catch (error) {
      setState((current) => ({
        status: 'error',
        files: current.files,
        error: errorMessageOr(error, 'Unable to list vault files.'),
      }))
    }
  }, [canLoad, vaultPath])

  useEffect(() => {
    void refreshFiles()
  }, [refreshFiles])

  const tree = useMemo(() => buildVaultFileTree(state.files), [state.files])

  return (
    <section className="vault-file-browser-panel" aria-label="Vault files">
      <header className="vault-file-browser-toolbar">
        <span className="vault-file-browser-count">{countLabelWithZero(state.files.length, 'file')}</span>
        <PanelIconButton
          label="Refresh vault files"
          title="Refresh"
          disabled={!canLoad || state.status === 'loading'}
          onClick={() => void refreshFiles()}
        >
          <RefreshActionIcon size={14} />
        </PanelIconButton>
      </header>
      {state.status === 'loading' && state.files.length === 0 ? (
        <ProgressIndicator label="Loading files…" />
      ) : state.error ? (
        <p className="vault-file-browser-error">{state.error}</p>
      ) : null}
      <div className="vault-file-tree" role="tree" aria-label="Vault file tree">
        <VaultFileTree node={tree} onOpenFile={onOpenFile} root />
      </div>
    </section>
  )
}

/** Entries a directory shows before "Load more". */
const fileTreePageSize = 200

function VaultFileTree({
  node,
  onOpenFile,
  root = false,
}: {
  node: VaultFileTreeNode
  onOpenFile: (file: VaultFileEntry) => void | Promise<void>
  root?: boolean
}): ReactNode {
  // PF15: a directory shows its entries a page at a time (a vault can hold tens of thousands of files).
  const [shown, setShown] = useState(fileTreePageSize)
  const total = node.directories.length + node.files.length
  const directories = node.directories.slice(0, shown)
  const files = node.files.slice(0, Math.max(0, shown - directories.length))
  const content = (
    <>
      {directories.map((directory) => (
        <details className="vault-file-directory" key={directory.path} open>
          <summary className="vault-file-directory-summary">
            <Folder size={14} />
            <span>{directory.name}</span>
          </summary>
          <VaultFileTree node={directory} onOpenFile={onOpenFile} />
        </details>
      ))}
      {files.map((file) => (
        <button
          className="vault-file-row"
          key={file.relativePath}
          type="button"
          role="treeitem"
          title={file.relativePath}
          onClick={() => void onOpenFile(file)}
        >
          <FileText size={14} />
          <span>{file.name}</span>
        </button>
      ))}
      {shown < total ? <DockLoadMoreButton shown={shown} total={total} onClick={() => setShown((count) => count + fileTreePageSize)} /> : null}
    </>
  )
  return root ? content : <div className="vault-file-directory-children">{content}</div>
}
