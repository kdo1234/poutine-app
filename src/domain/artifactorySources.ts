/**
 * "Fill from Artifactory…" in Settings -> Components -> Download sources: one
 * Artifactory base URL plus a repository key per ecosystem gives every source URL
 * (JFrog's remote repository layouts). Empty keys leave that source as it is.
 */
import { trimTrailingUrlSlash } from './baseUrl'
import type { ComponentSourceEcosystem } from './componentInstallState'

export type ArtifactoryKeys = Partial<Record<'npm' | 'pypi' | 'huggingface' | 'generic', string>>

export type ArtifactoryFill = { ecosystem: ComponentSourceEcosystem; url: string }

const keyPattern = /^[A-Za-z0-9][\w.-]*$/u

/** https://acme.jfrog.io/artifactory (a trailing slash or /ui/... is dropped); throws on anything else. */
export function artifactoryBase(raw: string): URL {
  const url = new URL(raw.trim())
  if (url.protocol !== 'https:') throw new Error('The Artifactory URL must use https.')
  const path = trimTrailingUrlSlash(url.pathname)
  url.pathname = /\/artifactory$/u.test(path) ? path : `${path}/artifactory`.replace(/^\/\//u, '/')
  url.search = ''
  url.hash = ''
  return url
}

/** The source URLs for the keys given: api/npm/<key>, api/pypi/<key>/simple, api/huggingfaceml/<key> and <key>. */
export function artifactorySources(base: string, keys: ArtifactoryKeys): ArtifactoryFill[] {
  const root = artifactoryBase(base)
  const prefix = `${root.origin}${root.pathname}`
  const key = (name: keyof ArtifactoryKeys) => {
    const value = keys[name]?.trim() ?? ''
    if (value && !keyPattern.test(value)) throw new Error(`"${value}" is not an Artifactory repository key.`)
    return value
  }
  const fills: ArtifactoryFill[] = []
  if (key('npm')) fills.push({ ecosystem: 'npm', url: `${prefix}/api/npm/${key('npm')}` })
  if (key('pypi')) fills.push({ ecosystem: 'pypi', url: `${prefix}/api/pypi/${key('pypi')}/simple` })
  if (key('huggingface')) fills.push({ ecosystem: 'huggingface', url: `${prefix}/api/huggingfaceml/${key('huggingface')}` })
  if (key('generic')) fills.push({ ecosystem: 'generic', url: `${prefix}/${key('generic')}` })
  return fills
}
