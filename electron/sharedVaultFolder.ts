import { trimTrailingUrlSlash } from '../src/domain/baseUrl'
import { joinUnderPath } from '../src/domain/vaultPathIdentity'

/** `value` without its query or fragment: from the first `?` or `#` after the last line break, as `/[?#].*$/u` matched. */
function withoutQueryOrFragment(value: string): string {
  const lastBreak = Math.max(value.lastIndexOf('\n'), value.lastIndexOf('\r'), value.lastIndexOf('\u2028'), value.lastIndexOf('\u2029'))
  const tail = value.slice(lastBreak + 1)
  const cut = tail.search(/[?#]/u)
  return cut < 0 ? value : value.slice(0, lastBreak + 1 + cut)
}

/** The folder name an opened shared vault gets: the repository's name from its address
 *  (`https://host/group/team.git` → `team`), else `Shared vault`. */
export function sharedVaultFolderName(remoteUrl: string): string {
  const path = trimTrailingUrlSlash(withoutQueryOrFragment(remoteUrl.trim()))
  const last = path.slice(path.lastIndexOf('/') + 1).replace(/\.git$/u, '')
  const safe = last.replace(/[^A-Za-z0-9 ._-]/gu, '').trim()
  return safe && safe !== '.' && safe !== '..' ? safe : 'Shared vault'
}

/** The first of `name`, `name 2`, `name 3`… under `parent` that doesn't exist yet. */
export function freeSharedVaultTarget(parent: string, name: string, exists: (path: string) => boolean): string {
  for (let index = 1; index < 1000; index += 1) {
    const candidate = joinUnderPath(parent, index === 1 ? name : `${name} ${index}`)
    if (!exists(candidate)) return candidate
  }
  throw new Error(`There are too many folders named ${name} in ${parent}. Choose another folder for the shared vault.`)
}
