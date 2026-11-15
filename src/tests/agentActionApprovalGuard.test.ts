// @vitest-environment node
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { chatToolCatalog } from '../domain/chatToolDefinitions'

// SEC-12: an agent action that starts work or writes passes the approval owner (chatToolWrite.ts
// `approvedWrite` / `heldWrite`, the sandbox bridge's `requireWriteApproval`). A chat tool whose
// effect is not `read` must be annotated so the coding-agent MCP server asks first, must reach the
// gate from its handler, and a sandbox bridge method that is not a read must reach it too. A new
// effectful tool or bridge method that skips the gate fails here.

const chatToolWritePath = 'src/services/chatToolWrite.ts'
const chatToolRunPath = 'src/services/chatToolRun.ts'
const sandboxBridgePath = 'src/services/sandboxBridge.ts'
const codingAgentMcpPath = 'electron/codingAgentMcp.ts'

/** Bridge methods that are not reads and are deliberately not gated, with the reason. */
const ungatedBridgeMethods: Record<string, string> = {
  emit_progress: 'progress text for the run window, writes nothing',
  run_model: 'a model call inside the user-started run, never an agent provider (resolveSandboxProxyModel)',
}

function parse(path: string) {
  const text = readFileSync(path, 'utf8')
  return { text, source: ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true) }
}

type Body = ts.Node

/** Every named function in the file (declarations and `const f = () =>`), nested ones included. */
function functionsByName(source: ts.SourceFile): Map<string, Body> {
  const map = new Map<string, Body>()
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) map.set(node.name.text, node.body)
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer
      && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) map.set(node.name.text, node.initializer.body)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return map
}

function calledNames(node: ts.Node): string[] {
  const names: string[] = []
  const visit = (child: ts.Node) => {
    if (ts.isCallExpression(child) && ts.isIdentifier(child.expression)) names.push(child.expression.text)
    ts.forEachChild(child, visit)
  }
  visit(node)
  return names
}

/** True when `root` calls one of `gate`, directly or through functions named in the same file. */
function reachesGate(root: Body, functions: Map<string, Body>, gate: ReadonlySet<string>): boolean {
  const seen = new Set<string>()
  const queue = [...calledNames(root)]
  while (queue.length > 0) {
    const name = queue.pop() as string
    if (gate.has(name)) return true
    const body = functions.get(name)
    if (!body || seen.has(name)) continue
    seen.add(name)
    queue.push(...calledNames(body))
  }
  return false
}

const effectful = chatToolCatalog().filter((tool) => tool.effect !== 'read')

describe('SEC-12 agent actions pass the approval owner', () => {
  it('the catalog has effectful tools, and each says so to the MCP gate', () => {
    expect(effectful.map((tool) => tool.name)).toEqual(expect.arrayContaining(['create_object', 'run_routine']))
    for (const tool of chatToolCatalog()) {
      expect(tool.annotations.readOnlyHint, tool.name).toBe(tool.effect === 'read')
    }
  })

  it('the coding-agent MCP server asks before it calls a tool marked not read-only', () => {
    const { source } = parse(codingAgentMcpPath)
    const surface = functionsByName(source).get('poutineSurface')
    expect(surface).toBeDefined()
    const text = (surface as Body).getText(source)
    expect(text).toContain('readOnlyHint === false')
    expect(text.indexOf('approveWrite(name, input, signal)')).toBeGreaterThan(-1)
    expect(text.indexOf('approveWrite(name, input, signal)')).toBeLessThan(text.indexOf('await callTool('))
  })

  it('each write tool has a branch in performChatToolWrite whose handler reaches the gate', () => {
    const { source } = parse(chatToolWritePath)
    const functions = functionsByName(source)
    const dispatch = functions.get('performChatToolWrite')
    expect(dispatch).toBeDefined()
    const branches = new Map([...(dispatch as Body).getText(source).matchAll(/name === '([a-z_]+)'\) return await (\w+)\(/gu)].map((match) => [match[1], match[2]]))
    const gate = new Set(['approvedWrite', 'heldWrite'])
    for (const tool of effectful.filter((entry) => entry.effect !== 'run')) {
      const handler = branches.get(tool.name)
      expect(handler, `${tool.name} has no performChatToolWrite branch`).toBeDefined()
      expect(reachesGate(functions.get(handler as string) as Body, functions, gate), `${tool.name} (${handler}) skips the approval owner`).toBe(true)
    }
  })

  it('executeChatTool sends every write effect to performChatToolWrite and every run tool to a gated handler', () => {
    const { text, source } = parse(chatToolRunPath)
    const functions = functionsByName(source)
    const listed = /\[((?:'[a-z]+',? ?)+)\]\.includes\(tool\.effect\)/u.exec(text)?.[1] ?? ''
    const writeEffects = new Set([...listed.matchAll(/'([a-z]+)'/gu)].map((match) => match[1]))
    for (const tool of effectful.filter((entry) => entry.effect !== 'run')) {
      expect(writeEffects.has(tool.effect), `${tool.name}: effect ${tool.effect} is not in writeTools`).toBe(true)
    }
    expect(text).toContain('if (writeTools.has(name)) return performChatToolWrite(')
    const gate = new Set(['approvedWrite', 'heldWrite', 'performChatToolWrite'])
    for (const tool of effectful.filter((entry) => entry.effect === 'run')) {
      const handler = new RegExp(`name === '${tool.name}'\\) return (\\w+)\\(`, 'u').exec(text)?.[1]
      expect(handler, `${tool.name} has no executeChatTool branch`).toBeDefined()
      expect(reachesGate(functions.get(handler as string) as Body, functions, gate), `${tool.name} (${handler}) skips the approval owner`).toBe(true)
    }
  })

  it('each sandbox bridge method that is not a read reaches requireWriteApproval', () => {
    const { source } = parse(sandboxBridgePath)
    const functions = functionsByName(source)
    let methods: ts.ObjectLiteralExpression | undefined
    const find = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'methods' && node.initializer && ts.isObjectLiteralExpression(node.initializer)) methods = node.initializer
      ts.forEachChild(node, find)
    }
    find(source)
    expect(methods).toBeDefined()
    const gated = ['create_object', 'patch_object', 'delete_object', 'append_note', 'store_source']
    const gate = new Set(['requireWriteApproval'])
    const seen: string[] = []
    for (const property of (methods as ts.ObjectLiteralExpression).properties) {
      if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) continue
      const name = property.name.text
      seen.push(name)
      if (name in ungatedBridgeMethods) continue
      expect(reachesGate(property.initializer, functions, gate), `bridge method ${name} skips the approval owner`).toBe(true)
    }
    expect(seen).toEqual(expect.arrayContaining(gated))
  })
})
