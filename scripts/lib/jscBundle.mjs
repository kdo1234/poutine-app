/**
 * The shared build of a TypeScript entry into one self-contained script for JavaScriptCore,
 * embedded in a Swift package as a generated Swift string (scripts/build-merge-bundle.mjs: the
 * merge engine; scripts/build-index-bundle.mjs: the device index). A Swift string (not a
 * SwiftPM resource) reaches every client of the package as it is: the Mac sync helper is a
 * single binary, and the iOS app links the packages.
 *
 * `platform: 'neutral'` resolves no Node builtin, and the build fails when one is imported.
 * The banner installs what the code expects of a JS host that a bare JSContext lacks
 * (`structuredClone`, `console`, `queueMicrotask`, `crypto` over the host's random bytes): a
 * JSContext has only the language built-ins.
 *
 * The first line names every npm package the bundle holds with its version
 * (`// Bundled npm packages: smol-toml@1.9.1, ...`), so a dependency upgrade makes the committed
 * bundle stale, and the dependency-min-versions gate (scripts/lib/dependencyMinVersions.mjs)
 * fails a bundle built from a copy below its floor.
 */
import { build } from 'esbuild'
import fs from 'node:fs'
import { writeIfChanged } from './writeIfChanged.mjs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

/** Host globals a bare JSContext lacks, defined only where missing (a browser or Node test keeps its own). */
export const jscBanner = [
  'if (typeof globalThis.structuredClone !== "function") globalThis.structuredClone = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));',
  'if (typeof globalThis.console === "undefined") { const log = (...args) => { if (typeof globalThis.__poutineHostLog === "function") globalThis.__poutineHostLog(args.map(String).join(" ")); }; globalThis.console = { log, info: log, warn: log, error: log, debug: log }; }',
  'if (typeof globalThis.queueMicrotask !== "function") globalThis.queueMicrotask = (callback) => { Promise.resolve().then(callback); };',
  // `crypto` over the host's crypto-strength bytes (hex), so an id minted in the bundle is as
  // random as anywhere else; with no host source it throws (never a Math.random fallback).
  'if (typeof globalThis.crypto === "undefined") { const randomHex = (count) => { const hex = typeof globalThis.__poutineHostRandomBytes === "function" ? globalThis.__poutineHostRandomBytes(count) : null; if (typeof hex !== "string" || hex.length !== count * 2) throw new Error("This JavaScript host has no crypto random source."); return hex; }; const getRandomValues = (array) => { const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength); const hex = randomHex(bytes.length); for (let index = 0; index < bytes.length; index += 1) bytes[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16); return array; }; const randomUUID = () => { const bytes = getRandomValues(new Uint8Array(16)); bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128; const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(""); return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-"); }; globalThis.crypto = { getRandomValues, randomUUID }; }',
].join('\n')

/**
 * Vite's `?raw` imports: the file's text. The module is named by its repo-relative path (the
 * bundle names it in a comment), so the bundle is the same in every checkout.
 */
const rawImports = {
  name: 'raw-imports',
  setup(builder) {
    builder.onResolve({ filter: /\?raw$/ }, (args) => ({
      path: path.relative(repoRoot, path.resolve(args.resolveDir, args.path.replace(/\?raw$/u, ''))).split(path.sep).join('/'),
      namespace: 'raw',
    }))
    builder.onLoad({ filter: /.*/, namespace: 'raw' }, (args) => ({ contents: fs.readFileSync(path.join(repoRoot, args.path), 'utf8'), loader: 'text' }))
  },
}

export async function buildJscBundleSource({ entry, plugins = [] }) {
  const result = await build({
    absWorkingDir: repoRoot,
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    target: 'es2022',
    legalComments: 'eof',
    logLevel: 'silent',
    banner: { js: jscBanner },
    plugins: [rawImports, ...plugins],
    metafile: true,
  })
  if (result.errors.length > 0) throw new Error(result.errors.map((error) => error.text).join('\n'))
  return `${bundledPackagesLine(Object.keys(result.metafile.inputs))}\n${result.outputFiles[0].text}`
}

/** `// Bundled npm packages: name@version, ...` for the node_modules packages among the bundle's inputs. */
function bundledPackagesLine(inputs) {
  const packages = new Map()
  for (const input of inputs) {
    const match = /^(.*node_modules\/((?:@[^/]+\/)?[^/]+))\//u.exec(input)
    if (!match || packages.has(match[2])) continue
    const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, match[1], 'package.json'), 'utf8'))
    packages.set(match[2], manifest.version)
  }
  const names = [...packages.keys()].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
  return `// Bundled npm packages: ${names.map((name) => `${name}@${packages.get(name)}`).join(', ') || 'none'}`
}

/** The Swift raw string delimiter: enough `#` that neither `"""#…` nor `\#…` occurs in the source. */
function rawDelimiter(source) {
  let hashes = '#'
  while (source.includes(`"""${hashes}`) || source.includes(`\\${hashes}`)) hashes += '#'
  return hashes
}

/** The generated Swift file: `enum <typeName> { static let source = <bundle> }`. */
export function jscBundleSwift({ source, script, entry, generateCommand, checkCommand, typeName, doc, access = '' }) {
  // Swift rejects a control character in source, even inside a raw string literal: the
  // TypeScript must build such a character from its code point (String.fromCharCode).
  const control = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.exec(source)
  if (control) throw new Error(`${entry}: the bundle holds the control character U+${control[0].codePointAt(0).toString(16).padStart(4, '0').toUpperCase()} at offset ${control.index}; build it with String.fromCharCode in the TypeScript.`)
  const hashes = rawDelimiter(source)
  const modifier = access ? `${access} ` : ''
  return `// Generated by ${script} from ${entry} and its imports.
// Do not edit by hand - run \`${generateCommand}\` (\`${checkCommand}\` in generated:check fails when stale).

${doc}
${modifier}enum ${typeName} {
  ${modifier}static let source = ${hashes}"""
${source.replace(/\n$/u, '')}
"""${hashes}
}
`
}

/** `--print` writes the bundle, `--check` fails when the committed Swift file is stale, else it is written. */
export async function runJscBundleCli({ buildSource, buildSwift, swiftPath, staleMessage, upToDateMessage }) {
  const source = await buildSource()
  const swift = buildSwift(source)
  const target = path.join(repoRoot, swiftPath)
  if (process.argv.includes('--print')) {
    process.stdout.write(source)
  } else if (process.argv.includes('--check')) {
    const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : ''
    if (existing !== swift) {
      console.error(staleMessage)
      process.exit(1)
    }
    console.log(upToDateMessage)
  } else {
    console.log(`${writeIfChanged(target, swift) ? 'Wrote' : 'Unchanged'} ${swiftPath}`)
  }
}
