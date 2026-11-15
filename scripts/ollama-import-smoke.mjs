#!/usr/bin/env node
// Opt-in real-Ollama smoke (npm run ollama:import:smoke; never part of the gate): imports a tiny test
// model through the component owner's Hugging Face path (electron/components/ollamaModels.ts), served by
// the loopback fixture mirror, into the Ollama on 127.0.0.1:11434: a GGUF model file plus a GGUF vision
// projector, uploaded with HEAD/POST /api/blobs and created with POST /api/create, then read back with
// /api/show and deleted. It checks what the unit tests' fake Ollama cannot: that a real Ollama accepts
// the owner's requests. Skips cleanly when no Ollama answers. Downloads nothing from the internet.
import { createHash } from 'node:crypto'
import { startComponentFixtureServer } from '../electron/testFixtures/componentFixtures.ts'
import { deleteModel, importThroughOwner, localOllamaVersion, showModel } from './lib/ollamaSmoke.mjs'

const tag = 'poutine-smoke-tiny:latest'
const revision = '0'.repeat(40)
const mirrorPath = '/artifactory/api/huggingfaceml/hf-remote'

/** A minimal GGUF v3 file: the header and metadata, no tensors. */
function tinyGguf(metadata) {
  const parts = [Buffer.from('GGUF', 'latin1')]
  const u32 = (value) => { const b = Buffer.alloc(4); b.writeUInt32LE(value); parts.push(b) }
  const u64 = (value) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(value)); parts.push(b) }
  const text = (value) => { const bytes = Buffer.from(value, 'utf8'); u64(bytes.length); parts.push(bytes) }
  u32(3)
  u64(0)
  u64(Object.keys(metadata).length)
  for (const [key, value] of Object.entries(metadata)) {
    text(key)
    if (typeof value === 'string') { u32(8); text(value) } else if (typeof value === 'boolean') { u32(7); parts.push(Buffer.from([value ? 1 : 0])) } else { u32(4); u32(value) }
  }
  return Buffer.concat(parts)
}

const files = {
  'tiny-Q4_K_M.gguf': { role: 'model', data: tinyGguf({ 'general.architecture': 'llama', 'general.name': 'poutine smoke', 'llama.context_length': 256, 'llama.block_count': 1, 'llama.embedding_length': 8 }) },
  'mmproj-tiny.gguf': { role: 'projector', data: tinyGguf({ 'general.architecture': 'clip', 'clip.has_vision_encoder': true }) },
}

const version = await localOllamaVersion()
if (!version) {
  console.log('skip: no Ollama answers on 127.0.0.1:11434 (start the Ollama app to run this smoke).')
  process.exit(0)
}
console.log(`Ollama ${version} on 127.0.0.1:11434.`)
const server = await startComponentFixtureServer()
for (const [name, file] of Object.entries(files)) server.routes[`${mirrorPath}/poutine/smoke-GGUF/resolve/${revision}/${name}`] = { body: file.data }
const mapping = {
  repo: 'poutine/smoke-GGUF',
  revision,
  why: 'the smoke test\'s own tiny files',
  files: Object.entries(files).map(([name, file]) => ({ name, sha256: createHash('sha256').update(file.data).digest('hex'), size: file.data.length, role: file.role })),
  template: '{{ .Prompt }}',
  parameters: { num_ctx: 256 },
}
let failed = false
try {
  await importThroughOwner({ tag, huggingFaceUrl: `${server.origin}${mirrorPath}`, mapping, print: console.log })
  console.log(`OK   created ${tag} from a model and a projector GGUF (/api/blobs, /api/create)`)
  const shown = await showModel(tag)
  console.log(`OK   /api/show: template ${JSON.stringify(shown.template)}, parameters ${JSON.stringify(shown.parameters ?? '')}, projector ${shown.projector_info ? 'attached' : 'not reported'}`)
} catch (error) {
  failed = true
  console.log(`FAIL ${error instanceof Error ? error.message : String(error)}`)
} finally {
  await deleteModel(tag)
  await server.close()
}
process.exitCode = failed ? 1 : 0
