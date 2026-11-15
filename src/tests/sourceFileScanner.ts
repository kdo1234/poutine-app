import { readdir, readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { scanExcludeDirNames } from '../../scripts/lib/scanExcludes.mjs'

export const repoRoot = process.cwd()

// GH8: the shared scan excludes (scripts/lib/scanExcludes.mjs) plus public/ assets.
const defaultIgnoredSegments = new Set([...scanExcludeDirNames, 'public'])

export function normalizeRepoPath(file: string) {
  return relative(repoRoot, file).split(sep).join('/')
}

export async function sourceFiles(root: string, options: {
  sourceExtensions: ReadonlySet<string>
  ignoredSegments?: ReadonlySet<string>
}): Promise<string[]> {
  const ignoredSegments = options.ignoredSegments ?? defaultIgnoredSegments
  const output: string[] = []
  async function visit(dir: string) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (ignoredSegments.has(entry.name)) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        await visit(path)
        continue
      }
      if (!entry.isFile()) continue
      const extension = entry.name.includes('.') ? `.${entry.name.split('.').pop() ?? ''}` : ''
      if (options.sourceExtensions.has(extension)) output.push(path)
    }
  }
  const rootDir = join(repoRoot, root)
  // A guard that scans nothing passes on anything: a missing or renamed root (or an
  // extension set that matches nothing under it) fails here instead of returning [].
  await readdir(rootDir).catch(() => {
    throw new Error(`source scan root ${root} does not exist under ${repoRoot}: point the guard at the current layout`)
  })
  await visit(rootDir)
  if (output.length === 0) throw new Error(`source scan root ${root} has no ${[...options.sourceExtensions].join('/')} files: the guard would check nothing`)
  return output
}

export async function readScannedFiles(roots: string[], options: {
  sourceExtensions: ReadonlySet<string>
  ignoredSegments?: ReadonlySet<string>
}) {
  const files = (await Promise.all(roots.map((root) => sourceFiles(root, options)))).flat()
  return Promise.all(files.map(async (path) => ({
    path,
    relativePath: normalizeRepoPath(path),
    text: await readFile(path, 'utf8'),
  })))
}
