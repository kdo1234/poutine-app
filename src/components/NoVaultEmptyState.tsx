import { useEffect, useState, type ReactNode } from 'react'
import { FolderOpen, FolderPlus, FolderSearch } from 'lucide-react'
import type { PoutineAppCommand, PoutineAppCommandId } from '../platform/appCommandTypes'
import { canCreateVault } from '../app/platformPolicy'
import { defaultNewVaultLocation } from '../app/vaultCreation'
import { newVaultLocationWhy, type NewVaultLocation } from '../domain/newVaultLocation'
import type { UnavailableVaultFolder } from '../app/useVaultBoot'
import { vaultUnavailableCopy } from '../domain/vaultWatch'
import { TextButton } from './TextButton'
import { reportUiPromiseFailure } from '../app/appNoticeStore'

export type NoVaultEmptyStateProps = {
  runAppCommand: (command: PoutineAppCommandId | PoutineAppCommand) => unknown
  /** The open vault's folder could not be opened (SE2, SE3): the reason's copy, with its action, Remove from list and Try again. */
  unavailableFolder?: UnavailableVaultFolder | null
}

/** The no-vault pane's copy, in one table (the shape the string catalog takes). */
const copy = {
  welcome: {
    region: 'No vault open',
    title: 'Welcome to Poutine',
    body: 'A vault is a folder of plain-text files on this computer where Poutine keeps your notes, tasks, projects and people.',
    create: 'Create Vault',
    chooseLocation: 'Choose Location…',
    newLocation: 'New vault location:',
    openExisting: 'Open Existing Vault…',
  },
  unavailable: {
    lastLocation: 'Last location:',
    locate: 'Locate…',
    regrant: 'Choose Folder Again…',
    forget: 'Remove from List',
    retry: 'Try Again',
  },
}

/**
 * First-run main pane when no vault is open: explains what a vault is and
 * offers Create (desktop, default Documents/Poutine) and Open existing.
 * With `unavailableFolder`, the main pane for a vault whose folder could not be
 * opened, with the reason's copy and action (SE3): the vault is not opened and
 * its folder is never re-created (SE2).
 * Actions go through the app command runner, the same path as the palette.
 */
export function NoVaultEmptyState({ runAppCommand, unavailableFolder }: NoVaultEmptyStateProps): ReactNode {
  return unavailableFolder
    ? <VaultFolderUnavailable runAppCommand={runAppCommand} unavailableFolder={unavailableFolder} />
    : <WelcomeEmptyState runAppCommand={runAppCommand} />
}

function VaultFolderUnavailable({ runAppCommand, unavailableFolder }: NoVaultEmptyStateProps & { unavailableFolder: UnavailableVaultFolder }): ReactNode {
  const text = copy.unavailable
  const reason = vaultUnavailableCopy[unavailableFolder.reason]
  // Locate… and Choose Folder Again… both pick the folder: a pick also grants access to it.
  const choose = () => { void runAppCommand('file.chooseVault') }
  const forget = () => { void unavailableFolder.forget() }
  const retryFirst = reason.action === 'retry'
  return (
    <section className="no-vault-empty-state" aria-label={reason.title}>
      <h1 className="no-vault-empty-state-title">{reason.title}</h1>
      <p className="no-vault-empty-state-body">{reason.body}</p>
      <p className="no-vault-empty-state-meta">{text.lastLocation} <span className="no-vault-empty-state-path">{unavailableFolder.path}</span></p>
      <div className="no-vault-empty-state-actions">
        {retryFirst ? <TextButton onClick={unavailableFolder.retry}>{text.retry}</TextButton> : null}
        <TextButton variant={retryFirst ? 'subtle' : 'default'} onClick={choose} icon={<FolderSearch />}>{reason.action === 'regrant' ? text.regrant : text.locate}</TextButton>
        <TextButton variant="subtle" onClick={forget}>{text.forget}</TextButton>
        {retryFirst ? null : <TextButton variant="subtle" onClick={unavailableFolder.retry}>{text.retry}</TextButton>}
      </div>
    </section>
  )
}

function WelcomeEmptyState({ runAppCommand }: NoVaultEmptyStateProps): ReactNode {
  const creatable = canCreateVault()
  const [defaultLocation, setDefaultLocation] = useState<NewVaultLocation | null>(null)
  const text = copy.welcome
  const create = () => { void runAppCommand({ id: 'file.createVault', location: 'default' }) }
  const chooseLocation = () => { void runAppCommand({ id: 'file.createVault', location: 'choose' }) }
  const openExisting = () => { void runAppCommand('file.chooseVault') }

  useEffect(() => {
    if (!creatable) return
    let disposed = false
    void (async () => {
      try {
        const location = await defaultNewVaultLocation()
        if (!disposed) setDefaultLocation(location)
      } catch (error: unknown) {
        return reportUiPromiseFailure(error)
      }
    })()
    return () => { disposed = true }
  }, [creatable])

  return (
    <section className="no-vault-empty-state" aria-label={text.region}>
      <h1 className="no-vault-empty-state-title">{text.title}</h1>
      <p className="no-vault-empty-state-body">{text.body}</p>
      {creatable ? (
        <>
          <div className="no-vault-empty-state-actions">
            <TextButton onClick={create} icon={<FolderPlus />}>{text.create}</TextButton>
            <TextButton variant="subtle" onClick={chooseLocation}>{text.chooseLocation}</TextButton>
          </div>
          {defaultLocation ? (
            <p className="no-vault-empty-state-meta">{text.newLocation} <span className="no-vault-empty-state-path">{defaultLocation.path}</span></p>
          ) : null}
          {defaultLocation?.why ? <p className="no-vault-empty-state-meta">{newVaultLocationWhy[defaultLocation.why]}</p> : null}
        </>
      ) : null}
      <TextButton variant={creatable ? 'subtle' : 'default'} onClick={openExisting} icon={<FolderOpen />}>{text.openExisting}</TextButton>
    </section>
  )
}
