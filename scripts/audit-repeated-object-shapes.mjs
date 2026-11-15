#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs'
import { relative } from 'node:path'
import { Project, SyntaxKind } from 'ts-morph'

const repoRoot = process.cwd()
const minKeys = Number(process.env.POUTINE_SHAPE_MIN_KEYS ?? 4)
const minOccurrences = Number(process.env.POUTINE_SHAPE_MIN_OCCURRENCES ?? 3)
const includeTests = process.env.POUTINE_SHAPE_INCLUDE_TESTS === '1'
const outputPath = 'duplication-reports/object-shapes.md'

const ignoredPathParts = [
  '/node_modules/',
  '/dist/',
  '/dist-electron/',
  '/out/',
  '/coverage/',
  '/.git/',
  '/.codex/',
  '/.claude/',
  '/.codegraphcontext/',
  '/.build/',
  '/DerivedData/',
  '/ios/App/App/App/public/',
  '/playwright-report/',
  '/test-results/',
  '/security-reports/',
  '/duplication-reports/',
]

function relativePosix(path) {
  return relative(repoRoot, path).split('\\').join('/')
}

function shouldSkipFile(filePath) {
  const normalized = `/${relativePosix(filePath)}`
  return ignoredPathParts.some((part) => normalized.includes(part))
    || normalized.endsWith('.d.ts')
    || normalized.includes('.generated.')
    || (!includeTests && (
      normalized.includes('/tests/')
      || normalized.endsWith('.test.ts')
      || normalized.endsWith('.test.tsx')
      || normalized.endsWith('.spec.ts')
      || normalized.endsWith('.spec.tsx')
    ))
}

function propertyKeyName(property) {
  if (
    property.getKind() === SyntaxKind.PropertyAssignment
    || property.getKind() === SyntaxKind.MethodDeclaration
    || property.getKind() === SyntaxKind.GetAccessor
    || property.getKind() === SyntaxKind.SetAccessor
  ) {
    const nameNode = property.getNameNode()
    if (!nameNode) return ''
    if (nameNode.getKind() === SyntaxKind.ComputedPropertyName) return ''
    return property.getName()
  }
  if (property.getKind() === SyntaxKind.ShorthandPropertyAssignment) return property.getName()
  return ''
}

function objectContext(node) {
  const parent = node.getParent()
  if (!parent) return 'object literal'
  if (parent.getKind() === SyntaxKind.ArrayLiteralExpression) {
    const grandparent = parent.getParent()
    if (!grandparent) return 'array item'
    if (grandparent.getKind() === SyntaxKind.VariableDeclaration) return `array ${grandparent.getName()}`
    if (grandparent.getKind() === SyntaxKind.PropertyAssignment) return `array property ${grandparent.getName()}`
    return 'array item'
  }
  if (parent.getKind() === SyntaxKind.VariableDeclaration) return `const ${parent.getName()}`
  if (parent.getKind() === SyntaxKind.PropertyAssignment) return `property ${parent.getName()}`
  if (parent.getKind() === SyntaxKind.CallExpression) return `call ${parent.getExpression().getText().slice(0, 80)}`
  if (parent.getKind() === SyntaxKind.ReturnStatement) return 'return value'
  return parent.getKindName()
}

function objectShape(node) {
  const properties = node.getProperties()
  if (properties.some((property) => property.getKind() === SyntaxKind.SpreadAssignment)) return null
  const keys = properties.map(propertyKeyName).filter(Boolean)
  const uniqueKeys = [...new Set(keys)].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
  if (uniqueKeys.length < minKeys) return null
  return uniqueKeys
}

const project = new Project({
  tsConfigFilePath: 'tsconfig.json',
  skipAddingFilesFromTsConfig: true,
})

project.addSourceFilesAtPaths([
  'src/**/*.{ts,tsx}',
  'electron/**/*.ts',
  'scripts/**/*.mjs',
  'tests/**/*.{ts,tsx}',
])

const groups = new Map()

for (const sourceFile of project.getSourceFiles()) {
  const filePath = sourceFile.getFilePath()
  if (shouldSkipFile(filePath)) continue
  const rel = relativePosix(filePath)
  for (const node of sourceFile.getDescendantsOfKind(SyntaxKind.ObjectLiteralExpression)) {
    const keys = objectShape(node)
    if (!keys) continue
    const signature = keys.join('|')
    const start = node.getStartLineNumber()
    const context = objectContext(node)
    const item = { file: rel, line: start, context }
    const group = groups.get(signature) ?? { keys, items: [] }
    group.items.push(item)
    groups.set(signature, group)
  }
}

const repeated = [...groups.values()]
  .filter((group) => group.items.length >= minOccurrences)
  .sort((a, b) => (b.items.length * b.keys.length) - (a.items.length * a.keys.length))

mkdirSync('duplication-reports', { recursive: true })

const lines = [
  '# Repeated Object Shapes',
  '',
  `Minimum keys: ${minKeys}`,
  `Minimum occurrences: ${minOccurrences}`,
  `Includes tests: ${includeTests ? 'yes' : 'no'}`,
  '',
]

if (repeated.length === 0) {
  lines.push('No repeated object literal shapes found.')
} else {
  for (const group of repeated.slice(0, 50)) {
    lines.push(`## ${group.items.length} objects with keys: \`${group.keys.join('`, `')}\``)
    lines.push('')
    for (const item of group.items.slice(0, 12)) {
      lines.push(`- \`${item.file}:${item.line}\` (${item.context})`)
    }
    if (group.items.length > 12) lines.push(`- ... ${group.items.length - 12} more`)
    lines.push('')
  }
}

writeFileSync(outputPath, `${lines.join('\n')}\n`)

console.log(`Repeated object shape groups: ${repeated.length}`)
console.log(`Report: ${outputPath}`)
for (const group of repeated.slice(0, 10)) {
  console.log(`- ${group.items.length}x [${group.keys.join(', ')}]`)
  for (const item of group.items.slice(0, 3)) {
    console.log(`  ${item.file}:${item.line} ${item.context}`)
  }
}
