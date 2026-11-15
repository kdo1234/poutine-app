#!/usr/bin/env node
/**
 * Item 58 (X#8, SEC-1): replaces each container-only argument validator in
 * src/platform/ipcChannels.ts (`v.object<T>()`, `v.array<T>()`) with a validator generated from
 * T itself: `v.shape<T>()({ ...one validator per key })`, `v.arrayOf(...)`, `v.record(...)`,
 * `v.literals<T>()({...})` for a string literal union, `v.union(...)` with one
 * `Extract<T, { disc: 'x' }>` shape per variant of a discriminated union. Nested types are
 * named by indexed access from the row's type (`T['field']`, `NonNullable<...>`, `[number]`),
 * so tsc checks every nested shape against T too. A type it cannot express (a function, a
 * tuple, a recursive type, a union without a discriminant) stays as it was and is listed.
 *
 *   node scripts/dev/codemods/58-ipc-shapes.mjs            # dry run: rows it would change, and what it left
 *   node scripts/dev/codemods/58-ipc-shapes.mjs --write
 *   node scripts/dev/codemods/58-ipc-shapes.mjs --channel tracker:request   # print one row's new text
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const tableFile = path.join(repoRoot, 'src/platform/ipcChannels.ts')
const argv = process.argv.slice(2)
const write = argv.includes('--write')
const onlyChannel = argv.includes('--channel') ? argv[argv.indexOf('--channel') + 1] : null

const program = ts.createProgram([tableFile], { strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true, types: ['node'] })
const checker = program.getTypeChecker()
const source = program.getSourceFile(tableFile)
const F = ts.TypeFlags

class Unsupported extends Error {}
const isIdentifier = (name) => /^[A-Za-z_$][\w$]*$/u.test(name)
const keyText = (name) => (isIdentifier(name) ? name : `'${name}'`)
const literalText = (type) => (type.flags & F.StringLiteral ? `'${type.value}'` : type.flags & F.BooleanLiteral ? checker.typeToString(type) : String(type.value))
const isLiteral = (type) => (type.flags & (F.StringLiteral | F.NumberLiteral | F.BooleanLiteral)) !== 0

/** The validator text for `type`, written `text` as a type expression. */
function gen(type, text, stack) {
  if (type.flags & (F.Any | F.Unknown)) return 'v.unknown'
  if (type.isUnion()) {
    const hasUndefined = type.types.some((member) => member.flags & (F.Undefined | F.Void))
    const hasNull = type.types.some((member) => member.flags & F.Null)
    const rest = type.types.filter((member) => !(member.flags & (F.Undefined | F.Void | F.Null)))
    let inner = genUnion(rest, hasUndefined || hasNull ? `NonNullable<${text}>` : text, stack)
    if (hasNull) inner = `v.nullable(${inner})`
    if (hasUndefined) inner = `v.optional(${inner})`
    return inner
  }
  return genSingle(type, text, stack)
}

function genUnion(members, text, stack) {
  if (members.length === 1) return genSingle(members[0], text, stack)
  const booleans = members.filter((member) => member.flags & F.BooleanLiteral)
  const others = members.filter((member) => !(member.flags & F.BooleanLiteral))
  const parts = []
  if (booleans.length === 2) parts.push('v.boolean')
  else others.push(...booleans)
  const strings = others.filter((member) => member.flags & F.StringLiteral)
  const objects = others.filter((member) => member.flags & F.Object)
  const rest = others.filter((member) => !(member.flags & (F.StringLiteral | F.Object)))
  if (strings.length > 0 && parts.length === 0 && rest.length === 0 && objects.length === 0) return `v.literals<${text}>()({ ${strings.map((member) => `${keyText(member.value)}: true`).join(', ')} })`
  if (strings.length > 0) parts.push(strings.length === 1 ? `v.oneOf(${literalText(strings[0])})` : `v.literals<Extract<${text}, string>>()({ ${strings.map((member) => `${keyText(member.value)}: true`).join(', ')} })`)
  for (const member of rest) parts.push(isLiteral(member) ? `v.oneOf(${literalText(member)})` : genSingle(member, text, stack))
  if (objects.length === 1) parts.push(genSingle(objects[0], `Exclude<${text}, ${['string', 'number', 'boolean', 'null', 'undefined'].join(' | ')}>`, stack))
  else if (objects.length > 1) parts.push(...genVariants(objects, text, stack))
  return parts.length === 1 ? parts[0] : `v.union(${parts.join(', ')})`
}

/** One shape per variant, each named `Extract<text, { disc: literal }>` by a literal property every variant has. */
function genVariants(objects, text, stack) {
  const names = checker.getPropertiesOfType(objects[0]).map((prop) => prop.name)
  const discriminant = names.find((name) => {
    const values = objects.map((member) => {
      const prop = checker.getPropertyOfType(member, name)
      const propType = prop && checker.getTypeOfSymbol(prop)
      return propType && isLiteral(propType) && !(prop.flags & ts.SymbolFlags.Optional) ? literalText(propType) : null
    })
    return values.every((value) => value !== null) && new Set(values).size === values.length
  })
  if (!discriminant) throw new Unsupported(`a union without a discriminant at ${text}`)
  return objects.map((member) => {
    const value = literalText(checker.getTypeOfSymbol(checker.getPropertyOfType(member, discriminant)))
    return genSingle(member, `Extract<${text}, { ${keyText(discriminant)}: ${value} }>`, stack)
  })
}

function genSingle(type, text, stack) {
  if (type.flags & (F.Any | F.Unknown)) return 'v.unknown'
  if (type.flags & F.String) return 'v.string'
  if (type.flags & F.Number) return 'v.number'
  if (type.flags & F.Boolean) return 'v.boolean'
  if (isLiteral(type)) return `v.oneOf(${literalText(type)})`
  if (type.isUnion()) return gen(type, text, stack)
  if (!(type.flags & F.Object)) throw new Unsupported(`${checker.typeToString(type)} at ${text}`)
  if (checker.isTupleType(type)) throw new Unsupported(`a tuple at ${text}`)
  if (checker.isArrayType(type)) return `v.arrayOf(${gen(checker.getTypeArguments(type)[0], `${text}[number]`, stack)})`
  const name = type.symbol?.name
  if (name === 'Uint8Array') return 'v.bytes'
  if (stack.includes(type)) throw new Unsupported(`a recursive type at ${text}`)
  if (checker.getSignaturesOfType(type, ts.SignatureKind.Call).length > 0) throw new Unsupported(`a function at ${text}`)
  const props = checker.getPropertiesOfType(type)
  const index = type.getStringIndexType()
  if (index && props.length === 0) return `v.record(${gen(index, `${text}[string]`, [...stack, type])})`
  if (index) throw new Unsupported(`an index signature beside properties at ${text}`)
  const fields = props.map((prop) => {
    const propType = checker.getTypeOfSymbol(prop)
    let validator = gen(propType, `${text}['${prop.name}']`, [...stack, type])
    if (prop.flags & ts.SymbolFlags.Optional && !validator.startsWith('v.optional(')) validator = `v.optional(${validator})`
    return `${keyText(prop.name)}: ${validator}`
  })
  const inline = `v.shape<${text}>()({ ${fields.join(', ')} })`
  if (inline.length <= 140 && !fields.some((field) => field.includes('\n'))) return inline
  // A long shape gets one field per line, indented by its nesting.
  const indent = '  '.repeat(stack.length + 2)
  return `v.shape<${text}>()({\n${fields.map((field) => `${indent}${field},\n`).join('')}${indent.slice(2)}})`
}

const edits = []
const left = []
const rowOf = (node) => {
  for (let at = node; at; at = at.parent) if (ts.isPropertyAssignment(at) && ts.isObjectLiteralExpression(at.parent)) return at.name.text
  return ''
}
function visit(node) {
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.expression.getText(source) === 'v'
    && ['object', 'array'].includes(node.expression.name.text) && node.typeArguments?.length === 1) {
    const channel = rowOf(node)
    if (!onlyChannel || channel === onlyChannel) {
      const typeNode = node.typeArguments[0]
      const raw = typeNode.getText(source)
      const text = ts.isUnionTypeNode(typeNode) || ts.isIntersectionTypeNode(typeNode) || ts.isFunctionTypeNode(typeNode) ? `(${raw})` : raw
      try {
        const validator = gen(checker.getTypeFromTypeNode(typeNode), text, [])
        if (validator.startsWith('v.unknown') || validator === 'v.record(v.unknown)' || validator === 'v.arrayOf(v.unknown)') left.push(`${channel}: ${raw} stays a container check (${validator})`)
        else edits.push({ start: node.getStart(source), end: node.getEnd(), text: validator, channel })
      } catch (error) {
        if (!(error instanceof Unsupported)) throw error
        left.push(`${channel}: ${raw}: ${error.message}`)
      }
    }
  }
  ts.forEachChild(node, visit)
}
visit(source)

let text = source.text
for (const edit of [...edits].sort((a, b) => b.start - a.start)) text = text.slice(0, edit.start) + edit.text + text.slice(edit.end)
if (onlyChannel) for (const edit of edits) console.log(`${edit.channel}: ${edit.text}`)
console.log(`${edits.length} argument validators generated; ${left.length} left:`)
for (const line of left) console.log(`  ${line}`)
if (write) writeFileSync(tableFile, text)
