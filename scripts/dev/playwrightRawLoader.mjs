// Vite's `?raw` import is the file's text (`export default "..."`). Playwright's loader
// reads a file URL, strips the query (Node's fileURLToPath does) and parses the file as
// JavaScript, so `task-list.yaml`'s `new:` key is a SyntaxError and e2e collection dies.
// A non-file URL is the handoff: Playwright's load hook leaves anything but `file://` to
// the next loader. Registered from playwright.electron.config.ts, which every loader and
// worker process imports after Playwright's own loader and before the specs.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const rawProtocol = 'poutine-raw:'

/** The specifier with a Vite `raw` query removed, or null when it is not a `?raw` import. */
function specifierWithoutRawQuery(specifier) {
  const queryAt = specifier.indexOf('?')
  if (queryAt === -1) return null
  const keys = specifier.slice(queryAt + 1).split('&').map((part) => part.split('=')[0])
  if (!keys.includes('raw')) return null
  const bare = specifier.slice(0, queryAt)
  return bare === '' ? null : bare
}

function absoluteFile(bare, parentURL) {
  if (bare.startsWith('file:')) return fileURLToPath(bare)
  if (path.isAbsolute(bare)) return bare
  if (parentURL) return fileURLToPath(new URL(bare, parentURL))
  return path.resolve(bare)
}

function rawModuleUrl(absPath) {
  return `${rawProtocol}${pathToFileURL(absPath).href.slice('file:'.length)}`
}

function pathFromRawUrl(url) {
  if (!url.startsWith(rawProtocol)) return null
  return fileURLToPath(`file:${url.slice(rawProtocol.length)}`)
}

export async function resolve(specifier, context, nextResolve) {
  const bare = specifierWithoutRawQuery(specifier)
  if (bare === null) return nextResolve(specifier, context, nextResolve)
  const absPath = absoluteFile(bare, context.parentURL)
  if (!fs.existsSync(absPath)) throw new Error(`?raw import not found: ${absPath}`)
  return { url: rawModuleUrl(absPath), shortCircuit: true, format: 'module' }
}

export async function load(url, context, nextLoad) {
  const absPath = pathFromRawUrl(url)
  if (absPath === null) return nextLoad(url, context, nextLoad)
  const text = fs.readFileSync(absPath, 'utf8')
  return { format: 'module', source: `export default ${JSON.stringify(text)};\n`, shortCircuit: true }
}
