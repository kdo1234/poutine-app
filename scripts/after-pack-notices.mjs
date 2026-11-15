// electron-builder `afterPack` (Y9, DL4): proves the packed app is covered by THIRD_PARTY_NOTICES before it is
// signed. Every npm package inside the packed app.asar (and app.asar.unpacked) must be in the notices model
// (scripts/lib/thirdPartyNotices.mjs), the notices file must be in the packed renderer, and the Chromium
// licence file is copied into Contents/Resources (electron-builder leaves it out). A package packed but not noticed fails the build.
import { copyFileSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderNotices, noticeModel, shippedNpmPackages } from './lib/thirdPartyNotices.mjs'
import { macNotarizeConfigProblems } from './mac-sign.mjs'

export const nodeModuleDevExclude = '!**/node_modules/**/*.{map,ts,md}'

export function asarDevFileGap(files) {
  return Array.isArray(files) && files.includes(nodeModuleDevExclude) ? 0 : 1
}

export function payloadSourcePaths(build) {
  const entries = [...(build?.extraResources ?? []), ...(build?.extraFiles ?? [])]
  return entries.map((entry) => (typeof entry === 'string' ? entry : entry?.from)).filter((path) => typeof path === 'string' && path.length > 0)
}

/** `from` paths the pack would not notice. A checker that reads every entry returns none. */
export function ignoredPayloadSources(build, exists) {
  const sources = payloadSourcePaths(build)
  const reported = new Set(missingPayloadSources(build, exists))
  return sources.filter((path) => !exists(path) && !reported.has(path))
}

export function missingPayloadSources(build, exists) {
  return payloadSourcePaths(build).filter((path) => !exists(path))
}

export function payloadSourceProblem(build, exists) {
  const missing = missingPayloadSources(build, exists)
  return missing.length ? `afterPack: extraResources/extraFiles source missing: ${missing.join(', ')}` : ''
}

/** Checkout paths a pack names, other than `.build` products and the gitignored learn vendor tree. */
function producedOutsideCheckout(path) {
  return path.includes('/.build/') || path === 'public/learn' || path.startsWith('public/learn/')
}

export function sourcesMissingBeforePack(build, exists) {
  return missingPayloadSources(build, exists).filter((path) => !producedOutsideCheckout(path))
}

export const bundledProgramMarkers = [
  { notice: 'Claude Code CLI', binary: 'claude' },
  { notice: 'Codex CLI', binary: 'codex' },
  { notice: 'GitHub Copilot CLI', binary: 'copilot-runtime' },
]

export function missingBundledPrograms(paths, noticeText) {
  const missing = []
  for (const marker of bundledProgramMarkers) {
    const present = paths.some((path) => path.endsWith(`/${marker.binary}`) || path.endsWith(`/${marker.binary}.exe`) || path === marker.binary)
    if (!present) missing.push(marker.binary)
    if (!String(noticeText).includes(marker.notice)) missing.push(marker.notice)
  }
  return missing
}

function collectRelativeFiles(dir, prefix, readDir, exists) {
  if (!exists(dir)) return []
  const found = []
  for (const name of readDir(dir)) {
    const path = join(dir, name)
    const rel = prefix ? `${prefix}/${name}` : name
    let nested = []
    try {
      nested = collectRelativeFiles(path, rel, readDir, exists)
    } catch {
      nested = []
    }
    if (nested.length) found.push(...nested)
    else found.push(rel)
  }
  return found
}

const repo = dirname(dirname(fileURLToPath(import.meta.url)))
const require = createRequire(import.meta.url)

/** Dev-file exclude, missing pack sources, and sources a checker would skip. */
export function repoPackGaps(root = repo) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const exists = (rel) => existsSync(join(root, rel))
  return {
    devFiles: asarDevFileGap(pkg.build?.files),
    missing: sourcesMissingBeforePack(pkg.build, exists),
    ignored: ignoredPayloadSources(pkg.build, exists),
    notarize: macNotarizeConfigProblems(pkg.build?.mac, pkg.build?.afterSign).length,
  }
}

/** Package paths ("node_modules/a/node_modules/b") named by an asar file listing. */
export function packagePathsInListing(listing) {
  const found = new Set()
  for (const raw of listing) {
    const parts = raw.replace(/^[\\/]/u, '').split(/[\\/]/u)
    for (let index = 0; index < parts.length; index += 1) {
      if (parts[index] !== 'node_modules') continue
      // An asar listing names the scope folder itself ("/node_modules/@scope"); it is not a package.
      if (parts[index + 1]?.startsWith('@') && !parts[index + 2]) continue
      const name = parts[index + 1]?.startsWith('@') ? `${parts[index + 1]}/${parts[index + 2]}` : parts[index + 1]
      if (!name || name === '.bin' || name.endsWith('.json')) continue
      const end = index + (name.includes('/') ? 3 : 2)
      found.add(parts.slice(0, end).join('/'))
    }
  }
  return [...found].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
}

/** The package name a packed path ends in ("node_modules/a/node_modules/@s/b" is "@s/b"). */
export function packageNameOfPath(path) {
  return path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length)
}

/**
 * Packed packages with no notice entry, as "name@version". electron-builder hoists packages into its own
 * layout inside app.asar, so a packed path does not match the lockfile path; a package is noticed when its
 * name and version are (found by the first real packed-app run, ledger L1310). `versionOf` reads a packed
 * package's version from the asar.
 */
export function unnoticedPackages(listing, noticed, versionOf) {
  const have = new Set(noticed.map((entry) => `${entry.name}@${entry.version}`))
  return packagePathsInListing(listing)
    .map((path) => `${packageNameOfPath(path)}@${versionOf(path)}`)
    .filter((id) => !have.has(id))
}

/** electron-builder does not copy the Chromium licences out of the Electron distribution (ledger L1310): afterPack does (DL4). */
export function installChromiumLicences(electronDist, resources) {
  const source = join(electronDist, 'LICENSES.chromium.html')
  if (!existsSync(source)) throw new Error('afterPack: node_modules/electron/dist/LICENSES.chromium.html is missing (the Chromium licences, DL4)')
  copyFileSync(source, join(resources, 'LICENSES.chromium.html'))
}

export default async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return
  const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'))
  const sourceProblem = payloadSourceProblem(pkg.build, (rel) => existsSync(join(repo, rel)))
  if (sourceProblem) throw new Error(sourceProblem)
  const resources = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
  const asar = require('@electron/asar')
  const listing = asar.listPackage(join(resources, 'app.asar'), { isPack: false })
  const asarFile = join(resources, 'app.asar')
  const versionOf = (path) => JSON.parse(asar.extractFile(asarFile, `${path}/package.json`).toString('utf8')).version
  const missing = unnoticedPackages(listing, shippedNpmPackages(repo), versionOf)
  if (missing.length) throw new Error(`afterPack: packed packages with no THIRD_PARTY_NOTICES entry: ${missing.join(', ')}`)
  if (!listing.some((path) => /THIRD_PARTY_NOTICES\.txt$/u.test(path))) {
    throw new Error('afterPack: THIRD_PARTY_NOTICES.txt is not in the packed app (npm run notices:generate runs in npm run build)')
  }
  installChromiumLicences(join(repo, 'node_modules', 'electron', 'dist'), resources)
  const unpacked = collectRelativeFiles(join(resources, 'app.asar.unpacked'), '', readdirSync, existsSync)
  const noticeText = renderNotices(noticeModel(repo))
  const missingPrograms = missingBundledPrograms([...listing, ...unpacked], noticeText)
  if (missingPrograms.length) throw new Error(`afterPack: bundled coding-agent programs missing: ${missingPrograms.join(', ')}`)
}

