#!/usr/bin/env node
/**
 * Fake sandbox sidecar for electron/sandboxBroker.test.ts. Speaks the same
 * stdin / stdout / bridge contract as sandbox/poutine_sandbox_agent — the
 * bridge is the socket inherited on fd 3 (POUTINE_BRIDGE_FD) — without
 * Python, so the broker's plumbing is testable anywhere.
 *
 * Task-spec driven modes (spec.mode):
 *   (default)       one query_tasks bridge round-trip, then a success result
 *   bad-token       send a bridge request with a wrong token, report the error
 *   bad-method      call a non-allowlisted method, report the error
 *   big             send a spec.size-byte query, report the echoed sizes
 *   call-then-exit  start a bridge call, then exit without waiting for it
 *   hang            emit init, then sleep forever (timeout tests)
 *   silent          never write anything, like a runtime stuck before it starts (startup tests)
 *   ignore-term     like hang, but ignores SIGTERM (kill escalation tests)
 *   flood           emit unbounded output (output-cap tests)
 */
const net = require('node:net')

function emit(event) {
  process.stdout.write(`${JSON.stringify(event)}\n`)
}

function openBridge() {
  const port = process.env.POUTINE_BRIDGE_PORT
  if (port) {
    const host = process.env.POUTINE_BRIDGE_HOST
    if (!host) return Promise.reject(new Error('POUTINE_BRIDGE_HOST is not set'))
    return new Promise((resolve, reject) => {
      const socket = net.connect({ host, port: Number(port) })
      socket.once('connect', () => resolve(socket))
      socket.once('error', reject)
    })
  }
  return Promise.resolve(new net.Socket({ fd: Number(process.env.POUTINE_BRIDGE_FD || 3), readable: true, writable: true }))
}

function bridgeCall(socket, token, method, params) {
  return new Promise((resolve, reject) => {
    let buffer = ''
    const onData = (chunk) => {
      buffer += chunk.toString('utf8')
      const newline = buffer.indexOf('\n')
      if (newline < 0) return
      socket.off('data', onData)
      resolve(JSON.parse(buffer.slice(0, newline)))
    }
    socket.on('data', onData)
    socket.on('error', reject)
    socket.write(`${JSON.stringify({ id: 1, token, method, params })}\n`)
  })
}

async function main() {
  let raw = ''
  for await (const chunk of process.stdin) raw += chunk
  const spec = JSON.parse(raw)
  if (spec.mode === 'silent') {
    const keepAlive = setInterval(() => {}, 1000)
    void keepAlive
    return
  }
  const sessionId = spec.sessionId || 'agentrun_fake'
  emit({ type: 'system', subtype: 'init', session_id: sessionId })

  if (spec.mode === 'hang') {
    const keepAlive = setInterval(() => {}, 1000)
    void keepAlive
    return
  }
  if (spec.mode === 'ignore-term') {
    process.on('SIGTERM', () => {})
    const keepAlive = setInterval(() => {}, 1000)
    void keepAlive
    return
  }
  if (spec.mode === 'flood') {
    const filler = 'x'.repeat(1024)
    const keepAlive = setInterval(() => {
      for (let i = 0; i < 64; i += 1) {
        emit({ type: 'stream_event', session_id: sessionId, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: filler } } })
      }
    }, 1)
    void keepAlive
    return
  }

  const socket = await openBridge()
  const token = spec.mode === 'bad-token' ? 'wrong-token' : process.env.POUTINE_BRIDGE_TOKEN
  if (spec.mode === 'call-then-exit') {
    socket.write(`${JSON.stringify({ id: 1, token, method: 'query_tasks', params: {} })}\n`)
    setTimeout(() => process.exit(0), 200)
    return
  }
  const method = spec.mode === 'bad-method' ? 'rm_rf' : 'query_tasks'
  const query = spec.mode === 'big' ? 'q'.repeat(spec.size) : spec.prompt
  const response = await bridgeCall(socket, token, method, { query })
  const result = spec.mode === 'big'
    ? { ok: response.ok, result: { echoed: response.result.echoed, payloadLength: response.result.payload.length } }
    : response
  socket.end()
  emit({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: JSON.stringify(result),
    usage: { input_tokens: 1, output_tokens: 2 },
    session_id: sessionId,
  })
}

main().catch((error) => {
  emit({ type: 'result', subtype: 'error', is_error: true, result: String(error), usage: { input_tokens: 0, output_tokens: 0 }, session_id: 'agentrun_fake' })
  process.exit(1)
})
