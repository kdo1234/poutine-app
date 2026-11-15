import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import ts from 'typescript'
import { scalarText } from '../domain/scalarText'

/**
 * KIND-2 per-kind branch scanner (docs/technical-guide.md#architecture-principles).
 *
 * No markers, no anchors, no `[handWritten]`. A per-kind branch is, syntactically:
 *  - `compare`: a kind-or-type valued expression (`kind`, `panel.type`, `row.kind`, …)
 *    compared with an object-kind literal (`=== 'task'`, `!== 'note'`);
 *  - `case`: a `case 'task':` in a switch over such an expression;
 *  - `keyed`: an object-literal entry keyed by an object kind, in an object with two or
 *    more kind keys (each entry counts);
 *  - `list`: an array literal of two or more object-kind literals.
 *
 * Not counted: tests, `*.generated.*` files, the kind-owned modules descriptors declare
 * under `[code] modules`, and, with the type checker, values that are not object kinds
 * (below).
 *
 * Not an object kind (with the type checker, `scanRepoKindBranches`):
 *  - a compared or switched value whose declared type has a string literal that is not an
 *    object kind (or `chat`) and lacks some object kind: a job type, a clip mode, a Learn
 *    concept kind;
 *  - a value, property or constant whose declaration (or the interface or type alias that
 *    declares the property) carries a `@notObjectKind <reason>` JSDoc tag: a tracker
 *    assignee's `person | team`, a chat-context payload's `task` field, slash-command verbs.
 */

type KindBranchShape = 'compare' | 'case' | 'keyed' | 'list'

export interface KindBranchHit {
  file: string
  line: number
  shape: KindBranchShape
  text: string
}

export const repoRoot = process.cwd()

function kindDescriptors(): Array<{ kind: string; modules: string[] }> {
  const dir = join(repoRoot, 'kinds')
  return readdirSync(dir)
    .filter((name) => name.endsWith('.kind.toml'))
    .map((name) => {
      const raw = parseToml(readFileSync(join(dir, name), 'utf8')) as { kind?: unknown; code?: { modules?: unknown } }
      const modules = Array.isArray(raw.code?.modules) ? raw.code.modules.map(String) : []
      return { kind: scalarText(raw.kind ?? ''), modules }
    })
}

/** Every object kind, from the descriptors. */
export function objectKindNames(): ReadonlySet<string> {
  return new Set(kindDescriptors().map((descriptor) => descriptor.kind).filter(Boolean))
}

/** Repo paths of the kind-owned modules declared under `[code] modules`, with their kind. */
function declaredKindModules(): ReadonlyMap<string, string> {
  const modules = new Map<string, string>()
  for (const descriptor of kindDescriptors()) {
    for (const module of descriptor.modules) modules.set(module, descriptor.kind)
  }
  return modules
}

const kindValuedText = /(?:^|[.\s(])(?:\w*[kK]ind|\w*[tT]ype)\)?$/u

function isKindValued(node: ts.Expression, source: ts.SourceFile) {
  const text = node.getText(source).replace(/\s+/gu, '')
  return kindValuedText.test(text) || /^(?:\w*[kK]ind|\w*[tT]ype)$/u.test(text)
}

function stringLiteralValue(node: ts.Node): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  return undefined
}

function propertyKey(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text
  return undefined
}

/** What a scan can use beyond the text: the type checker. */
export interface KindBranchScanContext {
  /** A program's checker; `source` must then be that program's source file for `file`. */
  checker?: ts.TypeChecker
  source?: ts.SourceFile
}

const notObjectKindTag = 'notObjectKind'

function hasNotObjectKindTag(node: ts.Node | undefined): boolean {
  if (!node) return false
  if (ts.getJSDocTags(node).some((tag) => tag.tagName.text === notObjectKindTag)) return true
  // A property of a type literal inside a type alias, or of an interface: the container's tag covers it.
  const container = ts.isTypeLiteralNode(node.parent) ? node.parent.parent : node.parent
  if (container && (ts.isInterfaceDeclaration(container) || ts.isTypeAliasDeclaration(container))) {
    return ts.getJSDocTags(container).some((tag) => tag.tagName.text === notObjectKindTag)
  }
  if (container && ts.isUnionTypeNode(container) && ts.isTypeAliasDeclaration(container.parent)) {
    return ts.getJSDocTags(container.parent).some((tag) => tag.tagName.text === notObjectKindTag)
  }
  return false
}

function symbolDeclaredNotObjectKind(symbol: ts.Symbol | undefined, checker: ts.TypeChecker): boolean {
  if (!symbol) return false
  const resolved = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
  const declarations: ts.Node[] = [...(resolved.declarations ?? [])]
  // A constant's tag sits on its variable statement.
  for (const declaration of resolved.declarations ?? []) {
    if (ts.isVariableDeclaration(declaration) && ts.isVariableDeclarationList(declaration.parent)) declarations.push(declaration.parent.parent)
  }
  return declarations.some((declaration) => hasNotObjectKindTag(declaration))
}

/**
 * The declared (un-narrowed) symbol and type of a value: a variable's or parameter's
 * declared type, and a property read off its receiver's declared type, so an earlier
 * `if (panel.type === 'person')` does not narrow `panel.type` into a foreign-looking union.
 */
function declaredSymbolAndType(node: ts.Expression, checker: ts.TypeChecker): { symbol?: ts.Symbol; type: ts.Type } {
  const expression = ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) ? node.expression : node
  if (ts.isPropertyAccessExpression(expression)) {
    const receiver = declaredSymbolAndType(expression.expression, checker).type
    const property = checker.getPropertyOfType(checker.getNonNullableType(receiver), expression.name.text)
    if (property) return { symbol: property, type: checker.getTypeOfSymbol(property) }
    // Only some members of the receiver's union have it (`'kind' in x && x.kind`): the narrowed one.
    return { symbol: checker.getSymbolAtLocation(expression.name), type: checker.getTypeAtLocation(expression) }
  }
  if (ts.isIdentifier(expression)) {
    const symbol = checker.getSymbolAtLocation(expression)
    if (symbol && symbol.flags & (ts.SymbolFlags.Variable | ts.SymbolFlags.Property)) return { symbol, type: checker.getTypeOfSymbol(symbol) }
  }
  return { type: checker.getTypeAtLocation(expression) }
}

/** The checker's verdict on a compared or switched value: true when it is not an object kind. */
function discriminantIsNotObjectKind(node: ts.Expression, kinds: ReadonlySet<string>, checker: ts.TypeChecker): boolean {
  const { symbol, type } = declaredSymbolAndType(node, checker)
  if (symbolDeclaredNotObjectKind(symbol, checker)) return true
  const parts = (type.isUnion() ? type.types : [type]).filter((part) => !(part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)))
  const literals = parts.filter((part) => part.isStringLiteral()).map((part) => (part as ts.StringLiteralType).value)
  if (!parts.length || literals.length !== parts.length) return false
  const foreign = literals.some((value) => !kinds.has(value) && value !== 'chat')
  const allKinds = [...kinds].every((kind) => literals.includes(kind))
  return foreign && !allKinds
}

/** Whether a kind-keyed entry belongs to a payload or constant declared `@notObjectKind`. */
function keyedEntryIsNotObjectKind(entry: ts.ObjectLiteralElementLike, key: string, checker: ts.TypeChecker): boolean {
  const literal = entry.parent as ts.ObjectLiteralExpression
  const contextual = checker.getContextualType(literal)
  const candidates = contextual ? (contextual.isUnion() ? contextual.types : [contextual]) : []
  for (const candidate of candidates) {
    const property = candidate.getProperty(key)
    if (property?.declarations?.some((declaration) => hasNotObjectKindTag(declaration))) return true
  }
  return enclosingDeclarationIsNotObjectKind(literal)
}

/** A literal assigned (directly, or through `new Set(…)`/`as const`) to a constant declared `@notObjectKind`. */
function enclosingDeclarationIsNotObjectKind(node: ts.Node): boolean {
  let current: ts.Node | undefined = node.parent
  while (current && (ts.isNewExpression(current) || ts.isCallExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isParenthesizedExpression(current))) current = current.parent
  if (current && ts.isVariableDeclaration(current) && ts.isVariableDeclarationList(current.parent)) return hasNotObjectKindTag(current.parent.parent)
  return false
}

function lineOf(source: ts.SourceFile, position: number) {
  return source.getLineAndCharacterOfPosition(position).line + 1
}

export function scanKindBranches(file: string, text: string, kinds: ReadonlySet<string>, context: KindBranchScanContext = {}): KindBranchHit[] {
  const source = context.source ?? ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const checker = context.checker
  const hits: KindBranchHit[] = []
  const add = (node: ts.Node, shape: KindBranchShape) => {
    const line = lineOf(source, node.getStart(source))
    hits.push({ file, line, shape, text: node.getText(source).split('\n')[0]!.slice(0, 120) })
  }
  const visit = (node: ts.Node) => {
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken].includes(node.operatorToken.kind)) {
      const left = stringLiteralValue(node.left)
      const right = stringLiteralValue(node.right)
      const compared = right !== undefined && kinds.has(right) && left === undefined ? node.left
        : left !== undefined && kinds.has(left) && right === undefined ? node.right
          : undefined
      if (compared && isKindValued(compared, source) && !(checker && discriminantIsNotObjectKind(compared, kinds, checker))) add(node, 'compare')
    }
    if (ts.isCaseClause(node)) {
      const value = stringLiteralValue(node.expression)
      const switchStatement = node.parent.parent
      if (value !== undefined && kinds.has(value) && ts.isSwitchStatement(switchStatement) && isKindValued(switchStatement.expression, source)
        && !(checker && discriminantIsNotObjectKind(switchStatement.expression, kinds, checker))) add(node, 'case')
    }
    if (ts.isObjectLiteralExpression(node)) {
      const kindEntries = node.properties.filter((property) => {
        const name = (ts.isPropertyAssignment(property) || ts.isMethodDeclaration(property) || ts.isShorthandPropertyAssignment(property)) ? propertyKey(property.name) : undefined
        return name !== undefined && kinds.has(name) && !(checker && keyedEntryIsNotObjectKind(property, name, checker))
      })
      if (kindEntries.length >= 2) for (const entry of kindEntries) add(entry, 'keyed')
    }
    if (ts.isArrayLiteralExpression(node)) {
      const kindElements = node.elements.filter((element) => {
        const value = stringLiteralValue(element)
        return value !== undefined && kinds.has(value)
      })
      if (kindElements.length >= 2 && !(checker && enclosingDeclarationIsNotObjectKind(node))) add(node, 'list')
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return hits
}

const ignoredDirectories = new Set(['node_modules', 'test', '__snapshots__'])

export function sourceFilesUnder(dir: string, output: string[] = []): string[] {
  for (const entry of readdirSync(join(repoRoot, dir), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`
    if (entry.isDirectory()) {
      if (!ignoredDirectories.has(entry.name)) sourceFilesUnder(path, output)
      continue
    }
    if (!/\.(ts|tsx)$/u.test(entry.name) || /\.d\.ts$/u.test(entry.name)) continue
    if (/\.(test|spec|e2e)\.tsx?$/u.test(entry.name) || /\.generated\./u.test(entry.name)) continue
    output.push(path)
  }
  return output
}

let scanProgram: ts.Program | undefined

/** One type-checked program over the scanned files (the app's compiler options). */
function kindScanProgram(files: readonly string[]): ts.Program {
  if (scanProgram) return scanProgram
  const config = ts.getParsedCommandLineOfConfigFile(join(repoRoot, 'tsconfig.app.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined })
  scanProgram = ts.createProgram(files.map((file) => join(repoRoot, file)), { ...(config?.options ?? {}), noEmit: true })
  return scanProgram
}

/** Every per-kind branch in `src/` outside tests, generated files and declared kind modules. */
export function scanRepoKindBranches(): KindBranchHit[] {
  const kinds = objectKindNames()
  const modules = declaredKindModules()
  const files = sourceFilesUnder('src').filter((file) => !modules.has(file))
  const program = kindScanProgram(files)
  const checker = program.getTypeChecker()
  return files.flatMap((file) => {
    const source = program.getSourceFile(join(repoRoot, file))
    const text = source?.text ?? readFileSync(join(repoRoot, file), 'utf8')
    return scanKindBranches(file, text, kinds, { checker: source ? checker : undefined, source })
  })
}

export interface KindListingSite {
  file: string
  line: number
  kinds: number
}

/**
 * KIND-1: object or array literals that list many object kinds by hand (at least
 * `minKinds`). A new kind would silently miss them.
 */
export function kindListingSites(file: string, text: string, kinds: ReadonlySet<string>, minKinds = 8): KindListingSite[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const sites: KindListingSite[] = []
  const visit = (node: ts.Node) => {
    let named: ts.Node[] = []
    if (ts.isObjectLiteralExpression(node)) {
      named = node.properties.filter((property) => (ts.isPropertyAssignment(property) || ts.isMethodDeclaration(property) || ts.isShorthandPropertyAssignment(property)) && kinds.has(propertyKey(property.name) ?? ''))
    } else if (ts.isArrayLiteralExpression(node)) {
      named = node.elements.filter((element) => kinds.has(stringLiteralValue(element) ?? ''))
    }
    const hits = named
    if (hits.length >= minKinds) {
      sites.push({ file, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, kinds: hits.length })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return sites
}

/** Every kind-listing site in `src/` (tests and generated files excluded). */
export function scanRepoKindListingSites(minKinds = 8): KindListingSite[] {
  const kinds = objectKindNames()
  return sourceFilesUnder('src').flatMap((file) => kindListingSites(file, readFileSync(join(repoRoot, file), 'utf8'), kinds, minKinds))
}

export interface IdPrefixKindTableSite {
  file: string
  line: number
  /** The kinds the table maps an id prefix to. */
  kinds: string[]
}

/** The kind of an id-prefix literal (`'task_'`, `"note_"`), or undefined. */
function idPrefixKind(node: ts.Node, kinds: ReadonlySet<string>): string | undefined {
  const value = stringLiteralValue(node)
  if (value === undefined || !value.endsWith('_')) return undefined
  const kind = value.slice(0, -1)
  return kinds.has(kind) ? kind : undefined
}

function literalsIn(node: ts.Node | undefined, read: (node: ts.Node) => string | undefined): Set<string> {
  const found = new Set<string>()
  const visit = (child: ts.Node) => {
    const value = read(child)
    if (value !== undefined) found.add(value)
    ts.forEachChild(child, visit)
  }
  if (node) visit(node)
  return found
}

/**
 * KIND-2: a hand-written id-prefix → kind table, which restates each kind's configured id
 * prefix (`objectKindIdPrefixes` / `objectKindForId` in src/domain/objectKindConfig.ts). A
 * mapping pairs a kind's id prefix with that kind's literal: an `if` or `?:` whose condition
 * holds `'task_'` and whose branch yields `'task'`, or an object entry or array tuple holding
 * both. Two or more mappings in one function, object or array make a table.
 */
export function idPrefixKindTableSites(file: string, text: string, kinds: ReadonlySet<string>): IdPrefixKindTableSite[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const kindLiteral = (node: ts.Node) => {
    const value = stringLiteralValue(node)
    return value !== undefined && kinds.has(value) ? value : undefined
  }
  const prefixLiteral = (node: ts.Node) => idPrefixKind(node, kinds)
  const mapped = (condition: ts.Node | undefined, branch: ts.Node | undefined) => {
    const branchKinds = literalsIn(branch, kindLiteral)
    return [...literalsIn(condition, prefixLiteral)].filter((kind) => branchKinds.has(kind))
  }
  const sites: IdPrefixKindTableSite[] = []
  const report = (node: ts.Node, mappedKinds: Iterable<string>) => {
    const unique = [...new Set(mappedKinds)]
    if (unique.length >= 2) sites.push({ file, line: lineOf(source, node.getStart(source)), kinds: unique.sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)) })
  }
  const mappingsInFunction = (body: ts.Node) => {
    const found: string[] = []
    const visit = (node: ts.Node) => {
      if (node !== body && ts.isFunctionLike(node)) return
      if (ts.isIfStatement(node)) found.push(...mapped(node.expression, node.thenStatement))
      if (ts.isConditionalExpression(node)) found.push(...mapped(node.condition, node.whenTrue))
      ts.forEachChild(node, visit)
    }
    visit(body)
    return found
  }
  const visit = (node: ts.Node) => {
    if (ts.isFunctionLike(node) && 'body' in node && node.body) report(node, mappingsInFunction(node.body))
    if (ts.isObjectLiteralExpression(node)) {
      report(node, node.properties.flatMap((property) => {
        const name = ts.isPropertyAssignment(property) ? property.name : undefined
        const keyKind = name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? idPrefixKind(ts.factory.createStringLiteral(name.text), kinds) : undefined
        const value = ts.isPropertyAssignment(property) ? property.initializer : undefined
        const valueKind = value ? kindLiteral(value) : undefined
        return keyKind && keyKind === valueKind ? [keyKind] : []
      }))
    }
    if (ts.isArrayLiteralExpression(node)) {
      report(node, node.elements.flatMap((element) => {
        if (!ts.isArrayLiteralExpression(element) && !ts.isObjectLiteralExpression(element)) return []
        const prefixes = literalsIn(element, prefixLiteral)
        return [...literalsIn(element, kindLiteral)].filter((kind) => prefixes.has(kind))
      }))
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return sites
}

/** The kind config modules that own each kind's id prefix (the tables are theirs to hold). */
const idPrefixOwners: ReadonlySet<string> = new Set(['src/domain/objectKindConfig.ts', 'src/domain/objectStorage.ts', 'src/domain/ids.ts'])

/** Every hand-written id-prefix → kind table in `src/` outside the kind config (tests and generated files excluded). */
export function scanRepoIdPrefixKindTables(): IdPrefixKindTableSite[] {
  const kinds = objectKindNames()
  return sourceFilesUnder('src')
    .filter((file) => !idPrefixOwners.has(file))
    .flatMap((file) => idPrefixKindTableSites(file, readFileSync(join(repoRoot, file), 'utf8'), kinds))
}

/** Hits per file. */
export function kindBranchCountsByFile(hits: readonly KindBranchHit[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const hit of hits) counts.set(hit.file, (counts.get(hit.file) ?? 0) + 1)
  return counts
}
