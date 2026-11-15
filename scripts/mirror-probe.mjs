#!/usr/bin/env node
// Checks that the Hugging Face source in force can serve every catalog Ollama model, without
// downloading one (electron/components/mirrorProbe.ts does the checking; this only reads the
// arguments and prints).
//
//   npm run mirror:probe -- [--sources <sources.json>] [--catalog <catalog.json>] [--allow-cache-fill]
//     Reads ~/Library/Application Support/Poutine/components/sources.json unless --sources names
//     another file, and asks the `huggingface` source there (huggingface.co when it is not set)
//     for every pinned file with HEAD (only with --allow-cache-fill when it is a mirror). A token comes from the environment, never from the
//     Keychain: POUTINE_HUGGINGFACE_SOURCE_TOKEN, an access token or `user:token`, sent only to
//     that source's host.
//
// Prints one line per tag (OK / missing / mismatch / auth) and a summary; exits 1 when any line
// is not OK, 2 on a usage error. A custom source is refused (exit 2) unless --allow-cache-fill is
// given: a caching mirror may download and cache the whole file for each HEAD.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { validateOnDeviceModelCatalog, onDeviceModelCatalog } from '../src/domain/onDeviceModels.ts'
import { componentsRoot } from '../electron/components/componentInstaller.ts'
import { readComponentSources, sourcesFileName, sourceTokenAuth, sourceUrl, validComponentSources } from '../electron/components/componentSources.ts'
import { formatProbeLine, probeMirror, probeSummary } from '../electron/components/mirrorProbe.ts'

const tokenVariable = 'POUTINE_HUGGINGFACE_SOURCE_TOKEN'

class UsageError extends Error {}

export function parseMirrorProbeArgs(argv) {
  const args = { sources: null, catalog: null, allowCacheFill: false }
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    const value = () => {
      const next = argv[index + 1]
      if (!next || next.startsWith('--')) throw new UsageError(`${flag} needs a value.`)
      index += 1
      return next
    }
    if (flag === '--allow-cache-fill') args.allowCacheFill = true
    else if (flag === '--sources') args.sources = value()
    else if (flag === '--catalog') args.catalog = value()
    else throw new UsageError(`Unknown option ${flag}.`)
  }
  return args
}

function readJson(path, what) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new UsageError(`${what} ${path} could not be read: ${error.message}`)
  }
}

/** Runs the probe; `io` lets the fixture test pass its own environment and output. */
export async function runMirrorProbe(argv, io = {}) {
  const env = io.env ?? process.env
  const print = io.print ?? ((text) => console.log(text))
  const args = parseMirrorProbeArgs(argv)
  const catalog = args.catalog ? validateOnDeviceModelCatalog(readJson(args.catalog, 'The catalog')) : onDeviceModelCatalog()
  const root = componentsRoot(join(homedir(), 'Library', 'Application Support', 'Poutine'))
  const sourcesPath = args.sources ?? join(root, sourcesFileName)
  const sources = args.sources ? validComponentSources(readJson(args.sources, 'The sources file')) : readComponentSources(root)
  const base = sourceUrl(sources, 'huggingface')
  const token = env[tokenVariable]
  // A token goes only to a custom source, bound to its origin.
  const auth = token && sources.huggingface ? sourceTokenAuth(sources.huggingface, token) : null
  print(`Probing the Hugging Face source ${base}${sources.huggingface ? ` (from ${sourcesPath})` : ' (Default)'}${auth ? ' with a token' : ' without a token'}.`)
  const lines = await probeMirror({
    sources,
    catalog,
    fetchImpl: io.fetchImpl ?? fetch,
    auth,
    allowCacheFill: args.allowCacheFill,
    onLine: (line) => print(formatProbeLine(line)),
  })
  const summary = probeSummary(lines)
  print(`Summary: ${summary.text}.`)
  return summary.passed ? 0 : 1
}

if (import.meta.main) {
  runMirrorProbe(process.argv.slice(2)).then((code) => { process.exitCode = code }, (error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 2
  })
}
