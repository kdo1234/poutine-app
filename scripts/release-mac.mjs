// Local Mac and iOS release (RL10, D8). Notarization is the default and runs only in
// scripts/mac-after-sign.mjs, after the seal; --local leaves it off. This file never
// pushes, never uploads, and never edits package.json. The notary profile is created by hand.
// A missing profile stops the run before the gate, signing, or any Apple tool.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hostPlatform } from '../electron/platform/host.ts'
import { gitBin } from './lib/gitBin.mjs'
import { splitLines } from './lib/splitLines.mjs'
import { buildNumberFromCount, commitBuiltAtFromIso, marketingVersion } from './lib/versionSource.mjs'
import { builtAppProblems, releaseConfigProblems } from './mac-release-check.mjs'

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)))
const iosProject = 'ios/App/App/App.xcodeproj'
const releaseTagPattern = /^v\d+\.\d+\.\d+\+\d+$/u
const subjectGroup = /^(fix|feat|docs)(?:\([^)]*\))?:/u
const zipNamePattern = /^Poutine-(\d+\.\d+\.\d+)-(\d+)\.app\.zip$/u

/** Printed after a release. Never passed to git. */
export const pushCommand = 'git push origin main --follow-tags'

const archTriple = {
  arm64: 'aarch64-apple-darwin',
  x64: 'x86_64-apple-darwin',
}

function lines(text) {
  return splitLines(String(text ?? '')).map((line) => line.trimEnd()).filter((line) => line.length > 0)
}

function defaultRun(command, args, options = {}) {
  return execFileSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    encoding: 'utf8',
    stdio: options.stdio ?? ['ignore', 'pipe', 'pipe'],
    maxBuffer: 32 * 1024 * 1024,
  })
}

/**
 * `child` is every step except the Mac package. `pack` is `npm run package:mac`:
 * notarization is set there only, and only when this is not a --local build.
 */
export function releaseEnvironment(env, { local }) {
  const child = { ...env }
  delete child.POUTINE_NOTARIZE
  const pack = { ...child, POUTINE_RELEASE_BUILD: '1' }
  if (!local) pack.POUTINE_NOTARIZE = '1'
  return { child, pack }
}

function releaseTagName(version, buildNumber) {
  return `v${version}+${buildNumber}`
}

function releaseZipName(version, buildNumber) {
  return `Poutine-${version}-${buildNumber}.app.zip`
}

/**
 * Newest release tag (`v<version>+<build>`), else the newest tag whose name does not
 * start with `cfg-`. A `cfg-*` tag is not a release point, so it is skipped even when
 * it is newer than every other tag.
 */
export function changelogBaseline(tagsNewestFirst) {
  const release = tagsNewestFirst.find((tag) => releaseTagPattern.test(tag.name))
  if (release) return { since: release.name, firstRelease: false }
  const milestone = tagsNewestFirst.find((tag) => !tag.name.startsWith('cfg-'))
  return { since: milestone?.name ?? null, firstRelease: true }
}

export function groupChangeSubjects(subjects) {
  const groups = { 'fix:': [], 'feat:': [], 'docs:': [] }
  for (const subject of subjects) {
    const match = subjectGroup.exec(subject)
    if (match) groups[`${match[1]}:`].push(subject)
  }
  return groups
}

export function changelogSection({ version, buildNumber, date, baseline, groups }) {
  const linesOut = [`## ${version}+${buildNumber} (${date})`, '']
  if (baseline.firstRelease) {
    linesOut.push(baseline.since
      ? `No previous release tag (\`v<version>+<build>\`). Milestone tags are not releases. Commits since \`${baseline.since}\`.`
      : 'No previous release tag (`v<version>+<build>`).')
  } else {
    linesOut.push(`Changes since ${baseline.since}.`)
  }
  linesOut.push('')
  for (const heading of ['fix:', 'feat:', 'docs:']) {
    const items = groups[heading]
    if (!items?.length) continue
    linesOut.push(`### ${heading}`, '')
    for (const item of items) linesOut.push(`- ${item}`)
    linesOut.push('')
  }
  const joined = linesOut.join('\n')
  let end = joined.length
  while (end > 0 && joined[end - 1] === '\n') end--
  return `${joined.slice(0, end)}\n`
}

/** Zip names to delete so only the `keep` highest build numbers remain. */
export function zipNamesToDelete(names, keep = 3) {
  const parsed = names.flatMap((name) => {
    const match = zipNamePattern.exec(name)
    return match ? [{ name, build: Number(match[2]) }] : []
  })
  const keepNames = new Set(parsed.sort((a, b) => b.build - a.build).slice(0, keep).map((item) => item.name))
  return parsed.filter((item) => !keepNames.has(item.name)).map((item) => item.name)
}

function macAppCandidates(root, productName, arch) {
  const dist = join(root, 'dist')
  const dirs = arch === 'arm64'
    ? ['mac-arm64', 'mac', 'mac-universal']
    : ['mac', 'mac-x64', 'mac-universal', 'mac-arm64']
  return dirs.map((dir) => join(dist, dir, `${productName}.app`))
}

/** Unpacked Claude, Codex, and Copilot programs inside a signed Mac app (PROD-3). */
export function bundledCodingAgentRelPaths(platform, arch) {
  if (platform !== 'darwin') throw new Error(`release:mac signs a darwin app, got ${platform}`)
  const triple = archTriple[arch]
  if (!triple) throw new Error(`release:mac has no coding-agent path for darwin ${arch}`)
  const unpacked = 'Contents/Resources/app.asar.unpacked/node_modules'
  return [
    `${unpacked}/@openai/codex-${platform}-${arch}/vendor/${triple}/bin/codex`,
    `${unpacked}/@anthropic-ai/claude-agent-sdk-${platform}-${arch}/claude`,
    `${unpacked}/@github/copilot-sdk-${platform}-${arch}/prebuilds/${platform}-${arch}/copilot-runtime`,
  ]
}

function bundledProgramProblems(appPath, { platform, arch, exists }) {
  return bundledCodingAgentRelPaths(platform, arch)
    .filter((rel) => !exists(join(appPath, rel)))
    .map((rel) => `bundled program missing from the signed app: ${rel}`)
}

/** Export only. `destination` export is what stops xcodebuild from uploading. */
function iosExportOptionsPlist() {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>method</key>',
    '  <string>app-store-connect</string>',
    '  <key>signingStyle</key>',
    '  <string>automatic</string>',
    '  <key>destination</key>',
    '  <string>export</string>',
    '  <key>manageAppVersionAndBuildNumber</key>',
    '  <false/>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n')
}

function parseTags(text) {
  return lines(text).map((line) => ({ name: line.split('\t')[0] }))
}

function git(run, root, args, env) {
  return run(gitBin, args, { cwd: root, env })
}

/** The iOS half of a release: sync the mobile bundle, archive the App scheme and export it (never uploaded). */
function exportIosArchive({ root, run, child, writeText, releasesDir, version, buildNumber }) {
  const archivePath = join(releasesDir, `Poutine-${version}-${buildNumber}.xcarchive`)
  const exportDir = join(releasesDir, `Poutine-${version}-${buildNumber}-ios`)
  const exportPlist = join(releasesDir, 'ExportOptions.plist')
  writeText(exportPlist, iosExportOptionsPlist())
  run('npm', ['run', 'mobile:sync'], { cwd: root, env: child, stdio: 'inherit' })
  run('/usr/bin/xcodebuild', [
    '-project', iosProject,
    '-scheme', 'App',
    '-configuration', 'Release',
    '-destination', 'generic/platform=iOS',
    '-archivePath', archivePath,
    '-allowProvisioningUpdates',
    'archive',
  ], { cwd: root, env: child, stdio: 'inherit' })
  run('/usr/bin/xcodebuild', [
    '-exportArchive',
    '-archivePath', archivePath,
    '-exportPath', exportDir,
    '-exportOptionsPlist', exportPlist,
    '-allowProvisioningUpdates',
  ], { cwd: root, env: child, stdio: 'inherit' })
  return exportDir
}

export function runMacRelease(options = {}) {
  const root = options.root ?? repoRoot
  const env = options.env ?? process.env
  const argv = options.argv ?? process.argv.slice(2)
  const platform = options.platform ?? hostPlatform()
  const arch = options.arch ?? process.arch
  const run = options.run ?? defaultRun
  const log = options.log ?? console.log
  const readPackage = options.readPackage ?? (() => JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')))
  const exists = options.exists ?? existsSync
  const readText = options.readText ?? ((path) => readFileSync(path, 'utf8'))
  const readBytes = options.readBytes ?? ((path) => (existsSync(path) ? readFileSync(path) : null))
  const writeText = options.writeText ?? ((path, text) => writeFileSync(path, text))
  const mkdir = options.mkdir ?? ((path) => mkdirSync(path, { recursive: true }))
  const listDir = options.listDir ?? ((path) => readdirSync(path))
  const remove = options.remove ?? unlinkSync

  if (platform !== 'darwin') throw new Error('npm run release:mac is the Mac release')
  const unknown = argv.filter((arg) => arg !== '--local' && arg !== '--mac-only')
  if (unknown.length) throw new Error(`unknown argument ${unknown.join(' ')}`)
  const local = argv.includes('--local')
  // --mac-only: the Mac app only; no iOS sync, archive or export (and so no Apple team or iOS profile needed).
  const macOnly = argv.includes('--mac-only')

  const pkg = readPackage()
  const version = marketingVersion(pkg)
  const { child, pack } = releaseEnvironment(env, { local })
  const configProblems = releaseConfigProblems(pkg, pack)
  if (configProblems.length) throw new Error(configProblems.join('\n'))

  if (String(git(run, root, ['status', '--porcelain'], child) ?? '').trim()) {
    throw new Error('release needs a clean tree')
  }
  const buildNumber = buildNumberFromCount(git(run, root, ['rev-list', '--count', 'HEAD'], child))
  const tag = releaseTagName(version, buildNumber)
  if (lines(git(run, root, ['tag', '--list', tag], child)).includes(tag)) {
    throw new Error(`release tag ${tag} already exists`)
  }

  log(local ? 'Local release: notarization is off.' : 'Release: notarization is on for the Mac package step.')
  run(join(root, 'scripts/heavy-run.sh'), ['npm', 'run', 'gate', '--', '--all'], { cwd: root, env: child, stdio: 'inherit' })
  run('npm', ['run', 'package:mac'], { cwd: root, env: pack, stdio: 'inherit' })

  const productName = pkg.build?.productName ?? 'Poutine'
  const appPath = macAppCandidates(root, productName, arch).find((candidate) => exists(candidate))
  if (!appPath) throw new Error('signed app not found under dist/')
  const problems = [
    ...builtAppProblems(appPath, {
      exists,
      read: readText,
      readBytes,
      run: (command, args) => run(command, args, { cwd: root, env: child }),
    }),
    ...bundledProgramProblems(appPath, { platform, arch, exists }),
  ]
  if (problems.length) throw new Error(problems.join('\n'))

  const releasesDir = join(root, 'dist', 'releases')
  mkdir(releasesDir)
  const zipPath = join(releasesDir, releaseZipName(version, buildNumber))
  run('/usr/bin/ditto', ['-c', '-k', '--keepParent', appPath, zipPath], { cwd: root, env: child })
  for (const name of zipNamesToDelete(listDir(releasesDir))) remove(join(releasesDir, name))
  log(`Zipped ${zipPath}`)

  const exportDir = macOnly ? null : exportIosArchive({ root, run, child, writeText, releasesDir, version, buildNumber })
  log(macOnly ? 'Mac only: no iOS archive.' : `iOS archive exported to ${exportDir}. Not uploaded.`)

  const tags = parseTags(git(run, root, ['for-each-ref', '--sort=-creatordate', '--format=%(refname:short)%09%(creatordate:short)', 'refs/tags'], child))
  const baseline = changelogBaseline(tags)
  const range = baseline.since ? `${baseline.since}..HEAD` : 'HEAD'
  const subjects = lines(git(run, root, ['log', '--format=%s', range], child))
  const date = commitBuiltAtFromIso(git(run, root, ['log', '-1', '--format=%cI'], child)).slice(0, 10)
  const section = changelogSection({ version, buildNumber, date, baseline, groups: groupChangeSubjects(subjects) })
  const changelogPath = join(root, 'CHANGELOG.md')
  const previous = exists(changelogPath) ? readText(changelogPath) : ''
  writeText(changelogPath, previous ? `${section}\n${previous.replace(/^\n+/u, '')}` : section)

  git(run, root, ['tag', '-a', tag, '-m', `Poutine ${version}+${buildNumber}`, 'HEAD'], child)
  git(run, root, ['add', '--', 'CHANGELOG.md'], child)
  git(run, root, ['commit', '-m', `docs: changelog for ${version}+${buildNumber}`, '--', 'CHANGELOG.md'], child)
  log(`Created local tag ${tag} and committed the changelog. Not pushed.`)
  log(pushCommand)
  return { tag, zipPath, exportDir, appPath, local }
}

if (import.meta.main) {
  try {
    runMacRelease()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
