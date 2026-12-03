#!/usr/bin/env node
/**
 * Item 58 (X#8): the bridge's method types come from the IPC channel table. A preload `api`
 * method that only forwards its parameters, in order, to one channel
 * (`name: (a: A, b?: B) => invokeIpc('ch', a, b)`, or sendIpc / sendSyncIpc) is declared in
 * PoutineApi (src/vite-env.d.ts) and PlatformApi (src/platform/platformApiTypes.ts) as
 * `IpcMethod<'ch'>` (`IpcSendMethod<'ch'>` for a message channel) instead of restating its
 * parameter and result types; its doc comment and optional `?` stay. A method that adds,
 * drops or reshapes an argument keeps its own declaration.
 *
 *   node scripts/dev/codemods/58-ipc-bridge-methods.mjs           # dry run: counts, and the methods it leaves
 *   node scripts/dev/codemods/58-ipc-bridge-methods.mjs --write
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const preloadFile = path.join(repoRoot, 'electron/preload.ts')
const targets = [
  { file: path.join(repoRoot, 'src/vite-env.d.ts'), container: 'PoutineApi' },
  { file: path.join(repoRoot, 'src/platform/platformApiTypes.ts'), container: 'PlatformApi' },
]
/** PlatformApi members whose platform-wide type is wider than the Electron row: they keep their declaration. */
const widerOffElectron = {
  getBluetoothDeviceInfo: 'iOS answers its own device kinds (iphone, ipad); the Electron row answers mac',
  lanSyncCommand: 'iOS answers message, noticeSent and woke beside the Electron row\'s fields',
}
const argv = process.argv.slice(2)
const write = argv.includes('--write')

const parse = (file) => ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS)
const helpers = { invokeIpc: 'IpcMethod', sendIpc: 'IpcSendMethod', sendSyncIpc: 'IpcSendMethod' }

/** name -> { channel, type, params } for every forwarding method of the preload's top-level `api` object. */
function forwardingMethods() {
  const source = parse(preloadFile)
  const methods = new Map()
  const notForwarding = []
  let apiLiteral
  source.forEachChild(function find(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'api' && node.initializer) {
      let init = node.initializer
      while (ts.isSatisfiesExpression(init) || ts.isAsExpression(init)) init = init.expression
      if (ts.isObjectLiteralExpression(init)) apiLiteral = init
    }
    node.forEachChild(find)
  })
  if (!apiLiteral) throw new Error('no `const api = {...}` in electron/preload.ts')
  for (const property of apiLiteral.properties) {
    if (!ts.isPropertyAssignment(property) || !ts.isArrowFunction(property.initializer)) continue
    const name = property.name.getText(source)
    const arrow = property.initializer
    let body = arrow.body
    if (ts.isBlock(body)) {
      const only = body.statements.length === 1 ? body.statements[0] : null
      body = only && ts.isExpressionStatement(only) ? only.expression : null
    }
    const call = body && ts.isCallExpression(body) ? body : null
    const helper = call && ts.isIdentifier(call.expression) ? helpers[call.expression.text] : undefined
    const [channelArg, ...forwarded] = call?.arguments ?? []
    const params = arrow.parameters.map((parameter) => parameter.name.getText(source))
    const forwards = helper && channelArg && ts.isStringLiteral(channelArg) && !arrow.type
      && forwarded.length === params.length && forwarded.every((arg, index) => ts.isIdentifier(arg) && arg.text === params[index])
      && arrow.parameters.every((parameter) => !parameter.dotDotDotToken && ts.isIdentifier(parameter.name))
    if (forwards) methods.set(name, { channel: channelArg.text, type: `${helper}<'${channelArg.text}'>` })
    else if (call && helper) notForwarding.push(name)
  }
  return { methods, notForwarding }
}

const { methods, notForwarding } = forwardingMethods()
const report = [`${methods.size} preload methods forward to one channel; ${notForwarding.length} reach a channel but reshape an argument (kept): ${notForwarding.join(', ')}`]

for (const target of targets) {
  const source = parse(target.file)
  const edits = []
  let container
  source.forEachChild(function find(node) {
    if ((ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) && node.name.text === target.container) container = node
    else node.forEachChild(find)
  })
  const members = container && ts.isInterfaceDeclaration(container) ? container.members : []
  for (const member of members) {
    const name = member.name?.getText(source)
    const method = name && methods.get(name)
    if (!method || !(ts.isPropertySignature(member) || ts.isMethodSignature(member))) continue
    if (target.container === 'PlatformApi' && Object.hasOwn(widerOffElectron, name)) continue
    const prefix = target.file.endsWith('vite-env.d.ts') ? 'Poutine' : ''
    const replacement = `${name}${member.questionToken ? '?' : ''}: ${prefix}${method.type}`
    if (ts.isPropertySignature(member) && member.type && `${name}${member.questionToken ? '?' : ''}: ${member.type.getText(source)}` === replacement) continue
    edits.push({ start: member.name.getStart(source), end: member.getEnd() - (source.text[member.getEnd() - 1] === ';' || source.text[member.getEnd() - 1] === ',' ? 1 : 0), text: replacement })
  }
  let text = source.text
  for (const edit of edits.sort((a, b) => b.start - a.start)) text = text.slice(0, edit.start) + edit.text + text.slice(edit.end)
  if (!target.file.endsWith('vite-env.d.ts') && edits.length > 0 && !/\bIpcMethod\b.*from '\.\/ipcChannels'/u.test(text)) {
    const used = ['IpcMethod', 'IpcSendMethod'].filter((type) => edits.some((edit) => edit.text.includes(`${type}<`)))
    text = text.replace(/^(import [^\n]+\n)(?!import )/mu, `$1import type { ${used.join(', ')} } from './ipcChannels'\n`)
  }
  report.push(`${path.relative(repoRoot, target.file).split(path.sep).join('/')} ${target.container}: ${edits.length} members now typed from the table`)
  if (write) writeFileSync(target.file, text)
}

console.log(report.join('\n'))
