// The Swift tests' JavaScript runtime on Linux, which has no JavaScriptCore: one process runs one
// bundle in a bare V8 context, as NodeJSBundleRuntime (PoutineSyncTestSupport) asks over stdio.
// It behaves as JSCBundleRuntime does. One JSON line per message. A call into a host function writes
// a `callback` line and blocks until Swift answers it, because JavaScript is still inside the call.
import { randomBytes } from 'node:crypto'
import { readSync, writeSync } from 'node:fs'
import vm from 'node:vm'

let pending = Buffer.alloc(0)
const sleeper = new Int32Array(new SharedArrayBuffer(4))

function readMessage() {
  for (;;) {
    const newline = pending.indexOf(0x0a)
    if (newline >= 0) {
      const line = pending.subarray(0, newline).toString('utf8')
      pending = pending.subarray(newline + 1)
      return JSON.parse(line)
    }
    const chunk = Buffer.alloc(65_536)
    let count = 0
    try {
      count = readSync(0, chunk, 0, chunk.length, null)
    } catch (error) {
      if (error.code !== 'EAGAIN') throw error
      Atomics.wait(sleeper, 0, 0, 2)
      continue
    }
    if (count === 0) process.exit(0)
    pending = Buffer.concat([pending, chunk.subarray(0, count)])
  }
}

function send(message) {
  const bytes = Buffer.from(`${JSON.stringify(message)}\n`, 'utf8')
  for (let written = 0; written < bytes.length;) {
    try {
      written += writeSync(1, bytes, written)
    } catch (error) {
      if (error.code !== 'EAGAIN') throw error
      Atomics.wait(sleeper, 0, 0, 2)
    }
  }
}

function encode(value) {
  if (value === undefined) return { t: 'undefined' }
  if (value === null) return { t: 'null' }
  if (typeof value === 'boolean') return { t: 'bool', v: value }
  // JSON has no NaN or Infinity: a number crosses as text.
  if (typeof value === 'number') return { t: 'number', v: String(value) }
  if (typeof value === 'string') return { t: 'string', v: value }
  return { t: 'object' }
}

function decode(value) {
  if (value.t === 'null') return null
  if (value.t === 'number') return Number(value.v)
  if (value.t === 'bool' || value.t === 'string') return value.v
  return undefined
}

let context = null
let bridge = null

const errorText = (error) => {
  const message = String(error)
  const stack = typeof error?.stack === 'string' ? error.stack : ''
  return stack ? `${message}\n${stack}` : message
}

/** A function in the bundle's context that asks Swift to run function `id`. */
function swiftFunction(id) {
  return (...args) => {
    send({ op: 'callback', fn: id, args: args.map(encode) })
    const reply = readMessage()
    if (reply.op === 'callback-error') {
      const error = new (vm.runInContext('Error', context))(reply.message)
      for (const [name, value] of Object.entries(reply.fields ?? {})) error[name] = decode(value)
      throw error
    }
    return decode(reply.value)
  }
}

function load({ source, globalName, hostObjects }) {
  // A bare context, as JavaScriptCore's: the bundle's banner supplies the host globals it needs.
  context = vm.createContext({
    __poutineHostLog: () => {},
    __poutineHostRandomBytes: (count) => randomBytes(Math.max(0, Math.min(count, 65_536))).toString('hex'),
  })
  for (const { name, functions } of hostObjects) {
    const object = vm.runInContext('({})', context)
    for (const fn of functions) object[fn.name] = swiftFunction(fn.id)
    context[name] = object
  }
  try {
    vm.runInContext(source, context)
  } catch (error) {
    return { op: 'load-threw', message: errorText(error) }
  }
  bridge = vm.runInContext(`globalThis[${JSON.stringify(globalName)}]`, context)
  if (bridge === null || (typeof bridge !== 'object' && typeof bridge !== 'function')) return { op: 'missing-global' }
  return { op: 'loaded' }
}

for (;;) {
  const message = readMessage()
  if (message.op === 'load') {
    send(load(message))
  } else if (message.op === 'property') {
    const value = bridge[message.name]
    send(value === undefined ? { op: 'no-result' } : { op: 'result', value: encode(value) })
  } else if (message.op === 'call') {
    try {
      const args = message.args.map((arg) => (arg.t === 'fn' ? swiftFunction(arg.id) : decode(arg)))
      if (typeof bridge[message.method] !== 'function') throw new TypeError(`${message.method} is not a function`)
      send({ op: 'result', value: encode(bridge[message.method](...args)) })
    } catch (error) {
      send({ op: 'threw', message: errorText(error) })
    }
  }
}
