// S12a end-to-end smoke test: proves the wiring this slice adds — the real
// built Learn pack (src/learn/pack/learnPack.generated.json), the real
// KernelClient/kernel.worker.ts, and the real python/learn/lab.py
// model_source() resolver path ConceptSeeTab/kernelResolver.ts use — all
// running together against the same public/pyodide + public/learn assets
// the shipped app uses. Not a click-through of the actual React UI (that
// needs a full vault/app boot); this exercises the exact kernel-side code
// paths ConceptRunTab and the See tab depend on.
//
// Run via spikes/learn-pyodide/electron-learn-runtime-smoke.cjs (file:// or
// local http), built with
// `npx vite build --config spikes/learn-pyodide/vite.learn-runtime-smoke.config.ts`.
import { KernelClient, createDefaultKernelWorker } from '../../src/learn/kernel/kernelClient'
import type { PackConcept } from '../../src/learn/domain/packTypes'

function report(results: Record<string, unknown>): void {
  const text = JSON.stringify(results, null, 2)
  const el = document.getElementById('results')
  if (el) el.textContent = text
  console.log(`LEARN_RUNTIME_SMOKE_RESULT ${JSON.stringify(results)}`)
}

async function main(): Promise<void> {
  const results: Record<string, unknown> = {}
  const baseUrl = new URL('.', location.href).href
  const client = new KernelClient({ createWorker: createDefaultKernelWorker, baseUrl })

  // Real built pack, same dynamic-import path learnPackStore.ts uses.
  const pack = (await import('../../src/learn/pack/learnPack.generated.json')).default as {
    concepts: PackConcept[]
  }
  const concept = pack.concepts.find((c) => c.id === 'softmax')
  if (!concept) throw new Error('softmax concept not found in the built pack')
  results.conceptFound = { id: concept.id, codeSlices: concept.code.length, exercises: concept.exercises.length }

  // 1. Reference cell executes (design §4/§5: the Run tab's reference cells
  // are the concept's code slices, run in the concept's namespace). Not
  // wrapped in a throw-on-error: some single-marker code slices (softmax's
  // is `att = F.softmax(scores, dim=-1)`, a one-line excerpt for reading
  // alongside prose, not a standalone-runnable snippet — `scores` is never
  // assigned within the slice itself) legitimately NameError when run in
  // isolation. The kernel correctly executes and reports that outcome
  // (exactly what a real Run tab would show); recording it here rather than
  // failing the whole smoke test surfaces it as a content-curation note
  // instead of masking it.
  const ns = concept.id
  const t0 = performance.now()
  const referenceSlice = concept.code[0]
  if (!referenceSlice) throw new Error(`${concept.id} has no code slice`)
  const referenceExec = await client.exec(ns, referenceSlice.source)
  results.referenceCellExec = {
    sliceId: referenceSlice.id,
    ok: referenceExec.ok,
    ms: performance.now() - t0,
    error: referenceExec.ok ? null : `${referenceExec.ename}: ${referenceExec.evalue}`,
  }

  // 1b. A concept whose single code marker IS a self-contained, runnable
  // slice (no free names from elsewhere in gpt2_reference.py), to show the
  // Run tab's happy path end to end.
  const selfContainedConcept = pack.concepts.find((c) => c.id === 'utf8-bytes')
  if (selfContainedConcept) {
    const scNs = selfContainedConcept.id
    const scExec = await client.exec(scNs, selfContainedConcept.code[0]?.source ?? '')
    const scCallExec = await client.exec(scNs, 'text_to_bytes("hi")')
    results.selfContainedReferenceCellExec = {
      conceptId: selfContainedConcept.id,
      definitionOk: scExec.ok,
      callOk: scCallExec.ok,
      callRepr: scCallExec.ok ? scCallExec.repr : `${scCallExec.ename}: ${scCallExec.evalue}`,
    }
  }

  // 2. Check passes with the solution pasted in (design §2.1: the hidden
  // test runs against the learner's code — here, the solution block).
  const exercise = concept.exercises.find((e) => e.id === 'stable-softmax') ?? concept.exercises[0]
  if (!exercise) throw new Error(`${concept.id} has no exercise`)
  const t1 = performance.now()
  const checkResult = await client.test(ns, exercise.solution, exercise.test)
  results.exerciseCheck = { exerciseId: exercise.id, passed: checkResult.passed, message: checkResult.message, ms: performance.now() - t1 }

  // 2b. Sanity: the STARTER (unsolved) code should fail the same test —
  // confirms the Check wiring isn't vacuously "always passes".
  const starterCheck = await client.test(ns, exercise.starter, exercise.test)
  results.exerciseStarterFailsAsExpected = !starterCheck.passed

  // 3. lab.show renders (rich output display message plumbing).
  const displays: unknown[] = []
  const showExec = await client.exec(ns, 'import lab\nimport numpy as np\nlab.show(np.eye(3), name="w")', {
    onDisplay: (viz) => displays.push(viz),
  })
  results.labShowExec = { ok: showExec.ok, displayCount: displays.length, displayPrimitives: displays.map((d) => (d as { primitive?: string }).primitive) }

  // 4. sft/preference/modern_swaps reference files import cleanly under the
  // in-kernel torch shim (design §9's content-check gate covers this on the
  // Node/pytest side; this proves it inside the actual Pyodide runtime).
  const importsExec = await client.exec(
    ns,
    'import sft\nimport preference\nimport modern_swaps\n[sft.__name__, preference.__name__, modern_swaps.__name__]',
  )
  results.referenceFileImports = { ok: importsExec.ok, repr: importsExec.ok ? importsExec.repr : `${importsExec.ename}: ${importsExec.evalue}` }

  // 5. attention-explorer / See-tab resolver path: exactly the code
  // src/learn/viz/kernelResolver.ts generates, read back off stdout.
  const seeNs = `${concept.id}__see`
  let attentionStdout = ''
  const t2 = performance.now()
  const attentionExec = await client.exec(
    seeNs,
    'import json\nimport lab\nprint(json.dumps(lab.model_source("model:attention:0:1", None)))',
    { onStream: (name, text) => { if (name === 'stdout') attentionStdout += text } },
  )
  const attentionMs = performance.now() - t2
  let attentionShape: { rows: number; cols: number; rowLabelCount: number } | null = null
  if (attentionExec.ok) {
    const parsed = JSON.parse(attentionStdout.trim()) as { data: number[][]; rowLabels?: string[] }
    attentionShape = { rows: parsed.data.length, cols: parsed.data[0]?.length ?? 0, rowLabelCount: parsed.rowLabels?.length ?? 0 }
  }
  results.attentionResolve = {
    ok: attentionExec.ok,
    ms: attentionMs,
    shape: attentionShape,
    error: attentionExec.ok ? null : `${attentionExec.ename}: ${attentionExec.evalue}`,
  }

  // 6. model:embedding / model:position resolve too (See tab's other two sources).
  let embeddingStdout = ''
  const embeddingExec = await client.exec(seeNs, 'import json\nimport lab\nprint(json.dumps(lab.model_source("model:embedding", None)))', {
    onStream: (name, text) => { if (name === 'stdout') embeddingStdout += text },
  })
  let positionStdout = ''
  const positionExec = await client.exec(seeNs, 'import json\nimport lab\nprint(json.dumps(lab.model_source("model:position", None)))', {
    onStream: (name, text) => { if (name === 'stdout') positionStdout += text },
  })
  results.embeddingResolve = { ok: embeddingExec.ok, rows: embeddingExec.ok ? (JSON.parse(embeddingStdout.trim()) as { data: unknown[] }).data.length : null }
  results.positionResolve = { ok: positionExec.ok, rows: positionExec.ok ? (JSON.parse(positionStdout.trim()) as { data: unknown[] }).data.length : null }

  report(results)
}

main().catch((err) => {
  report({ fatalError: String((err as Error)?.stack || err) })
})
