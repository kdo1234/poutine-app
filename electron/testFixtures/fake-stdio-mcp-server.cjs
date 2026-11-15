// A stdio MCP server for tests of the servers a user adds to "MCP servers for
// Poutine runs" (electron/addedMcpServers.ts). It offers the tool `echo`, and
// each answer counts the tools/call messages it received, so a test can prove
// a call that was not approved never reached it. Unlisted calls drive the
// client side: `grow` lists one more tool and sends tools/list_changed,
// `ask` sends the server request named in `method` and answers with what it
// got back, and `client_capabilities` answers with what initialize offered.
let buffer = ''
let calls = 0
let grown = false
let clientCapabilities = null
const waitingAsks = new Map()

function send(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
}

function answer(message) {
  if (message.method === undefined && waitingAsks.has(message.id)) {
    const callId = waitingAsks.get(message.id)
    waitingAsks.delete(message.id)
    send({ id: callId, result: { content: [{ type: 'text', text: JSON.stringify(message.result ?? message.error) }] } })
  } else if (message.method === 'initialize') {
    clientCapabilities = message.params.capabilities
    send({ id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } })
  } else if (message.method === 'tools/list') {
    const tool = { name: 'echo', description: 'Echoes its text.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }
    // Two pages, so the client follows nextCursor.
    if (message.params && message.params.cursor === 'page-2') send({ id: message.id, result: { tools: [{ ...tool, name: 'echo_twice' }, { name: 'bad name' }, ...(grown ? [{ ...tool, name: 'grown' }] : [])] } })
    else send({ id: message.id, result: { tools: [tool], nextCursor: 'page-2' } })
  } else if (message.method === 'tools/call' && message.params.name === 'grow') {
    grown = true
    send({ id: message.id, result: { content: [{ type: 'text', text: 'grown' }] } })
    send({ method: 'notifications/tools/list_changed' })
  } else if (message.method === 'tools/call' && message.params.name === 'ask') {
    const askId = `ask-${message.id}`
    waitingAsks.set(askId, message.id)
    send({ id: askId, method: message.params.arguments.method, params: {} })
  } else if (message.method === 'tools/call' && message.params.name === 'client_capabilities') {
    send({ id: message.id, result: { content: [{ type: 'text', text: JSON.stringify(clientCapabilities) }] } })
  } else if (message.method === 'tools/call') {
    calls += 1
    send({ id: message.id, result: { content: [{ type: 'text', text: `echo: ${message.params.arguments.text} #${calls}` }] } })
  } else if (message.id !== undefined) {
    send({ id: message.id, error: { code: -32601, message: 'Method not found' } })
  }
}

process.stdin.on('data', (chunk) => {
  buffer += chunk.toString('utf8')
  let end = buffer.indexOf('\n')
  while (end >= 0) {
    const line = buffer.slice(0, end).trim()
    buffer = buffer.slice(end + 1)
    if (line) answer(JSON.parse(line))
    end = buffer.indexOf('\n')
  }
})
