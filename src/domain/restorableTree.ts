import contract from '../../shared/contracts/restorable-tree/cases.json' with { type: 'json' }

/**
 * The one tree rule for a vault history that is checked out (SEC-1, SEC-6, RULE-1): a restored
 * backup's HEAD tree and a LAN-imported head tree both pass it before anything is replaced.
 * Swift's `RestorableTreeRule` is the same rule; both run shared/contracts/restorable-tree/cases.json.
 * A tree holds folders and regular files only: a link or a submodule checked out would let a later
 * save or delete write outside the vault.
 */

/** One line of a recursive tree listing: its octal mode and its vault path. */
export type RestorableTreeEntry = { readonly mode: string; readonly path: string }

type RestorableTreeReason = 'entries' | 'depth' | 'symlink' | 'gitlink' | 'mode'

export type RestorableTreeRefusal = { readonly reason: RestorableTreeReason; readonly path: string }

export type RestorableTreeLimits = { readonly maxDepth: number; readonly maxEntries: number }

/** The deepest path (in components) and the most entries a tree may have; the contract's numbers. */
export const restorableTreeLimits: RestorableTreeLimits = { maxDepth: contract.maxDepth, maxEntries: contract.maxEntries }

const typeMask = 0o170000
const folderType = 0o040000
const regularType = 0o100000
const linkType = 0o120000
const gitlinkType = 0o160000

/** The first refusal in `entries` (listing order), or null when the tree may be checked out. */
export function restorableTreeRefusal(entries: Iterable<RestorableTreeEntry>, limits: RestorableTreeLimits = restorableTreeLimits): RestorableTreeRefusal | null {
  let seen = 0
  for (const { mode, path } of entries) {
    seen += 1
    if (seen > limits.maxEntries) return { reason: 'entries', path }
    if (path.split('/').length > limits.maxDepth) return { reason: 'depth', path }
    const type = Number.parseInt(mode, 8) & typeMask
    if (type === linkType) return { reason: 'symlink', path }
    if (type === gitlinkType) return { reason: 'gitlink', path }
    if (type !== folderType && type !== regularType) return { reason: 'mode', path }
  }
  return null
}

/** What a restore tells the user when a backup's tree is refused. */
export function backupTreeRefusalMessage({ reason, path }: RestorableTreeRefusal): string {
  switch (reason) {
    case 'symlink': return `This backup contains a symbolic link (${path}) and can't be restored.`
    case 'gitlink': return `This backup contains a submodule (${path}) and can't be restored.`
    case 'mode': return `This backup contains an entry of a kind that can't be restored (${path}).`
    case 'depth': return `This backup tree is nested too deeply (${path}).`
    case 'entries': return `This backup tree has too many entries (${path}).`
  }
}
