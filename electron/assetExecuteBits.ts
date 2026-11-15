/**
 * A restore or a sync never leaves a stored file executable (SEC-2, SEC-3): an object's asset
 * files live under an `assets` folder (`assets/<id>/<file>` for a source, `<kind folder>/assets`
 * for the others), and a peer or a backup can deliver one at mode 0755. "Open externally" refuses an
 * execute bit; this drops it where the files are written.
 */

/** The vault-relative paths of `git ls-tree -r -z` output that are executable files under an `assets` folder. */
export function executableAssetPaths(listing: string): string[] {
  const paths: string[] = []
  for (const entry of listing.split('\0')) {
    const tab = entry.indexOf('\t')
    if (tab <= 0 || !entry.startsWith('100755 ')) continue
    const path = entry.slice(tab + 1)
    if (path.split('/').slice(0, -1).includes('assets')) paths.push(path)
  }
  return paths
}
