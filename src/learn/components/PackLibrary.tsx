import type { ReactNode } from 'react'
import { Package } from 'lucide-react'
import { TextButton } from '../../components/TextButton'
import { EmptyState } from '../../components/FormAtoms'
import type { PackManifest } from '../domain/packTypes.ts'
import { packSupport, type AppPackCapabilities } from '../domain/packContract.ts'

export interface PackLibraryProps {
  catalog: readonly PackManifest[]
  installed: ReadonlySet<string>
  capabilities: AppPackCapabilities
  /** False without an open vault: installing needs somewhere to record it. */
  canInstall: boolean
  onInstall: (manifest: PackManifest) => void
  onUninstall: (packId: string) => void
}

/**
 * The Learn library (docs/learn/pack-contract.md §6): every pack this app ships, installed or not.
 * Install records the pack in the vault (so it syncs); Uninstall hides it and keeps all progress.
 * A pack this app can't run says what it needs instead of offering Install.
 */
export function PackLibrary({ catalog, installed, capabilities, canInstall, onInstall, onUninstall }: PackLibraryProps): ReactNode {
  if (catalog.length === 0) return <EmptyState>No Learn packs are available.</EmptyState>
  return (
    <section className="learn-pack-library screen-content" aria-label="Learn library">
      <h2 className="learn-pack-library-title">Library</h2>
      <p className="learn-pack-library-intro">Install a pack to add its courses to Learn. Your progress stays in your vault, even if you uninstall.</p>
      <ul className="learn-pack-library-list">
        {catalog.map((manifest) => {
          const isInstalled = installed.has(manifest.id)
          const support = packSupport(manifest, capabilities)
          const { courses, pages, cards } = manifest.stats
          return (
            <li key={manifest.id} className="learn-pack-card" data-installed={isInstalled ? 'true' : 'false'}>
              <div className="learn-pack-card-head">
                <Package size={18} aria-hidden="true" />
                <h3 className="learn-pack-card-title">{manifest.title}</h3>
                {isInstalled ? <span className="learn-badge learn-pack-installed-badge">installed</span> : null}
              </div>
              <p className="learn-pack-card-description">{manifest.description}</p>
              <p className="learn-pack-card-meta">
                {`${courses} course${courses === 1 ? '' : 's'} · ${pages} pages · ${cards} cards · version ${manifest.version}`}
              </p>
              {!support.ok ? (
                <p className="learn-pack-card-problem" role="note">{`Needs a newer Poutine: ${support.problems.join('; ')}.`}</p>
              ) : isInstalled ? (
                <TextButton onClick={() => onUninstall(manifest.id)}>Uninstall</TextButton>
              ) : (
                <TextButton disabled={!canInstall} onClick={() => onInstall(manifest)}>Install</TextButton>
              )}
              {!canInstall && !isInstalled && support.ok ? <p className="learn-pack-card-meta">Open a vault to install packs.</p> : null}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
