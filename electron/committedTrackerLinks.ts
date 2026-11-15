/**
 * Tracker relay hosts from committed `settings/tracker-mirror.json` only (SEC-1).
 * A working-tree save of that file must not add a relay host until it is committed.
 */
import { parseMirrorLinks, trackerMirrorLinksRelativePath } from '../src/domain/trackerMirror/mirrorLinks'

export type GitShow = (root: string, args: string[]) => Promise<{ code: number; stdout: string }>

export async function committedTrackerMirrorSites(roots: readonly string[], git: GitShow): Promise<string[]> {
  const texts = await Promise.all(roots.map(async (root) => {
    const shown = await git(root, ['show', `HEAD:${trackerMirrorLinksRelativePath}`])
    return shown.code === 0 ? shown.stdout : null
  }))
  return texts.flatMap((text) => parseMirrorLinks(text).map((link) => link.siteUrl))
}
