#!/usr/bin/env node
// Opt-in real-model smoke (npm run ollama:hf:smoke; never part of the gate, downloads about 68 GB): for the
// smallest catalog model of each Ollama-engine architecture it installs the pinned Hugging Face GGUFs into the
// local Ollama on 127.0.0.1:11434 under a temporary tag (the owner's real Hugging Face route), sends one chat
// and one image prompt, records the result and the timings, unloads and deletes the tag. One model at a time.
// Usage: ollama-hf-models-smoke.mjs [--only <catalog tag>]... [--out <results.json>]
import { writeFileSync } from 'node:fs'
import { ollamaHuggingFaceImport } from '../src/domain/onDeviceModels.ts'
import { chatOnce, deleteModel, importThroughOwner, localOllamaVersion, solidPngBase64 } from './lib/ollamaSmoke.mjs'

/** The smallest catalog model of each architecture (ledger 294). mistral3 (mistral-small3.2) is not in the catalog any more, so it has no route to test. */
export const smokeModels = [
  { architecture: 'qwen35', tag: 'qwen3.8:27b' },
  { architecture: 'gemma4', tag: 'gemma4:12b' },
  { architecture: 'nemotron_h_omni', tag: 'nemotron3:33b' },
]

/** The temporary tag a catalog tag is installed under; never one the user could own. */
export function temporaryTag(tag) {
  return `poutine-hf-smoke-${tag.replace(/[^a-z0-9]+/giu, '-')}:latest`
}

const huggingFaceUrl = 'https://huggingface.co'
const imagePrompt = 'The picture is one solid colour. Which colour is it? Answer with one word.'
const imageColour = [220, 20, 20]

async function runModel({ architecture, tag }, print) {
  const result = { architecture, tag, route: 'huggingface', chat: null, image: null }
  const mapping = ollamaHuggingFaceImport(tag)
  if (!mapping) return { ...result, route: 'none', error: 'the catalog has no Hugging Face route for this tag' }
  const temp = temporaryTag(tag)
  try {
    const installStarted = Date.now()
    await importThroughOwner({ tag: temp, huggingFaceUrl, mapping, print })
    result.installMs = Date.now() - installStarted
    const chat = await chatOnce({ tag: temp, prompt: 'Reply with one short sentence: what is the capital of France?' })
    result.chat = { ...chat, ok: chat.answered && /paris/iu.test(chat.reply) }
    const image = await chatOnce({ tag: temp, prompt: imagePrompt, images: [solidPngBase64(64, 64, imageColour)], keepAlive: 0 })
    result.image = { ...image, ok: image.answered && /red|crimson|scarlet/iu.test(image.reply) }
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error)
  } finally {
    await deleteModel(temp)
  }
  return result
}

async function main() {
  const args = process.argv.slice(2)
  const only = args.flatMap((arg, i) => (arg === '--only' ? [args[i + 1]] : []))
  const out = args[args.indexOf('--out') + 1]
  const version = await localOllamaVersion()
  if (!version) {
    console.log('skip: no Ollama answers on 127.0.0.1:11434.')
    return
  }
  console.log(`Ollama ${version} on 127.0.0.1:11434.`)
  const results = []
  for (const model of smokeModels.filter((entry) => only.length === 0 || only.includes(entry.tag))) {
    console.log(`== ${model.architecture} ${model.tag}`)
    const result = await runModel(model, console.log)
    results.push(result)
    console.log(JSON.stringify(result))
    if (out) writeFileSync(out, JSON.stringify({ ollamaVersion: version, results }, null, 2))
  }
  process.exitCode = results.every((r) => r.chat?.ok && r.image?.ok) ? 0 : 1
}

if (import.meta.url === `file://${process.argv[1]}`) await main()
