// Shared steps of the opt-in real-Ollama smokes (npm run ollama:import:smoke, npm run mirror:olah:smoke):
// find the local Ollama, import a tag through the component owner's Hugging Face path, read back what
// Ollama made of it, and delete a smoke tag again. Never part of the gate. Load with tsImportHooks.mjs.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { removeTreeSync } from '../../electron/atomicWrite.ts'
import { pullOllamaModel } from '../../electron/components/ollamaModels.ts'

export const localOllama = 'http://127.0.0.1:11434'
const jsonHeaders = { 'content-type': 'application/json' }

/** Ollama's version when it answers on 127.0.0.1:11434, else null. */
export async function localOllamaVersion() {
  try {
    const response = await fetch(`${localOllama}/api/version`, { signal: AbortSignal.timeout(2000) })
    return response.ok ? ((await response.json()).version ?? 'unknown') : null
  } catch {
    // best-effort: a local ollama that does not answer has no version
    return null
  }
}

/** Imports `tag` the way an app install with "Download from: Hugging Face" does, from `huggingFaceUrl`. */
export async function importThroughOwner({ tag, huggingFaceUrl, mapping, print }) {
  const root = mkdtempSync(join(tmpdir(), 'poutine-ollama-smoke-'))
  let last = -1
  try {
    await pullOllamaModel({
      componentsRoot: () => join(root, 'components'),
      sources: () => ({ huggingface: huggingFaceUrl }),
      modelSource: () => 'huggingface',
      huggingFaceImport: () => mapping,
    }, {
      model: tag,
      baseUrl: localOllama,
      onProgress: (progress) => {
        const percent = typeof progress.fraction === 'number' ? Math.floor(progress.fraction * 10) * 10 : null
        if (percent !== null && percent !== last) {
          last = percent
          print(`  ${progress.phase} ${percent}%`)
        }
      },
    })
  } finally {
    removeTreeSync(root)
  }
}

/** POST /api/show: what Ollama made of the tag. */
export async function showModel(tag) {
  const response = await fetch(`${localOllama}/api/show`, { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ model: tag }) })
  if (!response.ok) throw new Error(`Ollama cannot show ${tag}: ${await response.text()}`)
  return response.json()
}

export async function deleteModel(tag) {
  await fetch(`${localOllama}/api/delete`, { method: 'DELETE', headers: jsonHeaders, body: JSON.stringify({ model: tag }) })
}

/** A solid-colour PNG (`width` x `height`, RGB) as base64: the image the chat smokes send. */
export function solidPngBase64(width, height, [red, green, blue]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (bytes) => {
    let c = 0xffffffff
    for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc(body), body.length + 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [red, green, blue]).flat())])
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
  return png.toString('base64')
}

/**
 * One non-streaming POST /api/chat. Returns the reply text (thinking text counts when a reasoning model
 * spends its budget there), the load and total time in ms, and `unload` keeps nothing resident.
 */
export async function chatOnce({ tag, prompt, images, keepAlive = '5m', timeoutMs = 900_000 }) {
  const started = Date.now()
  const response = await fetch(`${localOllama}/api/chat`, {
    method: 'POST',
    headers: jsonHeaders,
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model: tag,
      stream: false,
      keep_alive: keepAlive,
      options: { num_predict: 400, num_ctx: 4096, temperature: 0 },
      messages: [{ role: 'user', content: prompt, ...(images ? { images } : {}) }],
    }),
  })
  if (!response.ok) throw new Error(`chat with ${tag} failed (${response.status}): ${await response.text()}`)
  const body = await response.json()
  const content = String(body.message?.content ?? '').trim()
  const thinking = String(body.message?.thinking ?? '').trim()
  return { reply: content || thinking, answered: content.length > 0, thinkingOnly: content.length === 0 && thinking.length > 0, totalMs: Date.now() - started, loadMs: Math.round((body.load_duration ?? 0) / 1e6) }
}
