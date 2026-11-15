import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const root = process.cwd()
const scannedRoots = ['src/app', 'src/components', 'src/domain', 'src/services', 'electron']
const patterns = [
  'upsertWorkspaceObject',
  'persistWorkspaceObject',
  'deleteWorkspaceObject',
  'removeWorkspaceObjectFromState',
  'markWorkspaceObjectPersisted',
  'objectRepository.cacheObject',
  'objectRepository.invalidate',
]

const migrationBaseline = {
  'needs-migration': 21,
  'temporary-adapter': 55,
}

const finalBaseline = {
  'needs-migration': 0,
  'temporary-adapter': 0,
}

const classifications = [
  { pattern: /^src\/app\/objectMutationCoordinator(\.test)?\.ts$/, kind: 'coordinator-owned' },
  { pattern: /^src\/app\/workspaceObjectMutations\.ts$/, kind: 'coordinator-owned' },
  { pattern: /^src\/app\/workspaceObjectMutationCoordinatorSetup\.ts$/, kind: 'coordinator-owned' },
  { pattern: /\.test\.[tj]sx?$/, kind: 'test-only' },
  { pattern: /^electron\//, kind: 'external-writer' },
  { pattern: /^src\/services\/vault(WriteCoordinator)?\.ts$/, kind: 'non-object-write' },
]

function walk(dir) {
  const files = []
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    const stat = statSync(path)
    if (stat.isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist' || entry === 'out') continue
      files.push(...walk(path))
    } else if (/\.[cm]?[tj]sx?$/.test(entry)) {
      files.push(path)
    }
  }
  return files
}

function classify(path) {
  const normalized = path.replaceAll('\\', '/')
  return classifications.find(({ pattern }) => pattern.test(normalized))?.kind ?? 'needs-migration'
}

const findings = []
for (const scanRoot of scannedRoots) {
  for (const file of walk(join(root, scanRoot))) {
    const rel = relative(root, file).replaceAll('\\', '/')
    const content = readFileSync(file, 'utf8')
    const lines = content.split(/\r?\n/u)
    lines.forEach((line, index) => {
      for (const token of patterns) {
        if (!line.includes(token)) continue
        findings.push({
          file: rel,
          line: index + 1,
          token,
          classification: classify(rel),
          text: line.trim(),
        })
      }
    })
  }
}

const grouped = findings.reduce((acc, finding) => {
  acc[finding.classification] = (acc[finding.classification] ?? 0) + 1
  return acc
}, {})

const result = { total: findings.length, grouped, findings }

if (process.argv.includes('--check') || process.argv.includes('--check-final')) {
  const final = process.argv.includes('--check-final')
  const baseline = final ? finalBaseline : migrationBaseline
  const failures = Object.entries(baseline)
    .filter(([classification, max]) => (grouped[classification] ?? 0) > max)
    .map(([classification, max]) => `${classification}: ${(grouped[classification] ?? 0)} > ${max}`)
  if (failures.length > 0) {
    console.error(`${final ? 'Final object mutation boundary is incomplete' : 'Object mutation surface grew'}:\n${failures.join('\n')}`)
    process.exit(1)
  }
  console.log(final
    ? 'Object mutation surface has no legacy migration/adaptor uses.'
    : 'Object mutation surface is within the temporary migration baseline.')
} else {
  console.log(JSON.stringify(result, null, 2))
}
