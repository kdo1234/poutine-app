// Print the lines that point every build download at an Artifactory cache.
//   POUTINE_ARTIFACTORY_URL=https://host/artifactory npm run artifactory:env -- --shell zsh
// --shell is zsh | bash | powershell (default: powershell on Windows, zsh elsewhere). Append the output to
// ~/.zshenv (or your PowerShell profile). It keeps a variable you have already set. --swift <git base>
// prints the `swift package config set-mirror` commands for a git mirror of the GitHub Swift packages.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { hostPlatform } from '../electron/platform/host.ts'
import { profileLines, swiftMirrorCommands } from './lib/artifactory.mjs'

const REPO_ROOT = join(import.meta.dirname, '..')
const SWIFT_PACKAGE_DIRS = ['swift', 'mac', 'ios']

/** The github.com package URLs the repository's Package.swift files depend on. */
export function githubPackageUrls(root = REPO_ROOT) {
  const urls = new Set()
  for (const group of SWIFT_PACKAGE_DIRS) {
    const groupDir = join(root, group)
    for (const entry of readdirSync(groupDir)) {
      const manifest = join(groupDir, entry, 'Package.swift')
      if (!existsSync(manifest)) continue
      for (const match of readFileSync(manifest, 'utf8').matchAll(/url:\s*"(https:\/\/github\.com\/[^"]+)"/g)) urls.add(match[1])
    }
  }
  return [...urls].sort()
}

export function main(argv, env = process.env, platform = hostPlatform()) {
  const flag = (name) => {
    const index = argv.indexOf(name)
    return index === -1 ? undefined : argv[index + 1]
  }
  const swiftBase = flag('--swift')
  if (swiftBase !== undefined) return swiftMirrorCommands(githubPackageUrls(), swiftBase)
  const shell = flag('--shell') ?? (platform === 'win32' ? 'powershell' : 'zsh')
  if (!['zsh', 'bash', 'powershell'].includes(shell)) throw new Error('--shell is zsh, bash or powershell')
  const lines = profileLines(shell, env)
  if (lines.length === 0) throw new Error('set POUTINE_ARTIFACTORY_URL (for example https://host/artifactory) first')
  return lines
}

const entry = process.argv[1]
if (entry && import.meta.url === pathToFileURL(entry).href) {
  try {
    console.log(main(process.argv.slice(2)).join('\n'))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
