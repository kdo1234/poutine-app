#!/usr/bin/env node
/**
 * SYNC-2 / RULE-2: bundles the one merge engine (src/domain/mergeEngineBundleEntry.ts and every
 * module it imports: vaultFileMerge.ts, objectThreeWayMerge.ts, the generated merge policy, the
 * TOML reader and smol-toml) into one self-contained script for JavaScriptCore, embedded as a
 * Swift string in swift/PoutineGitCore/Sources/PoutineGitCore/PoutineMergeBundle.generated.swift
 * (the shared JavaScriptCore bundle build: scripts/lib/jscBundle.mjs).
 *
 * Usage: npm run merge-bundle:generate; `--check` (npm run merge-bundle:check, part of
 * generated:check) fails when the committed file is stale; `--print` writes the bundle to
 * stdout (src/domain/mergeEngineBundle.test.ts runs it).
 */
import fs from 'node:fs'
import { buildJscBundleSource, jscBundleSwift, runJscBundleCli } from './lib/jscBundle.mjs'

export const mergeBundleEntry = 'src/domain/mergeEngineBundleEntry.ts'
export const mergeBundleSwiftPath = 'swift/PoutineGitCore/Sources/PoutineGitCore/PoutineMergeBundle.generated.swift'

/** The merge engine reads a kind's schema and storage config only, so the other groups stay out of the bundle. `fieldPolicy` rides along
 *  because objectSchemas.ts (in the engine's import closure) builds `objectBaseFieldKeys` from it at load; no merge code reads it. */
const mergeKindSlice = {
  name: 'merge-kind-slice',
  setup(builder) {
    builder.onLoad({ filter: /kinds\.generated\.json$/ }, (args) => {
      const { kinds } = JSON.parse(fs.readFileSync(args.path, 'utf8'))
      // The engine never reads a field's `ui`, so a form key doesn't move the merge bundle. An empty `ui` stays because kindData.ts reads its keys at load.
      const schemaWithoutUi = (schema) => ({ ...schema, fields: schema.fields.map((field) => ({ ...field, ui: {} })) })
      const slice = Object.fromEntries(Object.entries(kinds).map(([kind, entry]) => [kind, { schema: schemaWithoutUi(entry.schema), storageConfig: entry.storageConfig, fieldPolicy: entry.fieldPolicy }]))
      return { contents: JSON.stringify({ kinds: slice }), loader: 'json' }
    })
  },
}

export function buildMergeBundleSource() {
  return buildJscBundleSource({ entry: mergeBundleEntry, plugins: [mergeKindSlice] })
}

export function buildMergeBundleSwift(source) {
  return jscBundleSwift({
    source,
    script: 'scripts/build-merge-bundle.mjs',
    entry: mergeBundleEntry,
    generateCommand: 'npm run merge-bundle:generate',
    checkCommand: 'merge-bundle:check',
    typeName: 'PoutineMergeBundle',
    doc: `/// The one merge engine (src/domain/vaultFileMerge.ts), bundled for JavaScriptCore: \`MergeEngine\`
/// evaluates it once and calls \`globalThis.PoutineMerge\` (SYNC-2).`,
  })
}

if (import.meta.main) {
  await runJscBundleCli({
    buildSource: buildMergeBundleSource,
    buildSwift: buildMergeBundleSwift,
    swiftPath: mergeBundleSwiftPath,
    staleMessage: `${mergeBundleSwiftPath} is out of date (RULE-2: generated code is never hand-edited; SYNC-2: Swift must run the current merge engine). Run npm run merge-bundle:generate.`,
    upToDateMessage: 'The merge engine bundle is up to date.',
  })
}
