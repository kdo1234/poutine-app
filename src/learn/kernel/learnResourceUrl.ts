/**
 * One Learn file under a directory address (CH7). `base` is absolute
 * (`https://host/learn/`) or root-relative (`/learn/`). `pageHref` is this
 * worker's location and is used only when `base` has no scheme. `relPath` is
 * a manifest path under that directory.
 */
export function learnResourceUrl(base: string, relPath: string, pageHref: string): URL {
  return new URL(relPath, new URL(base, pageHref))
}
