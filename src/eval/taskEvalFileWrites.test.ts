import { afterEach, describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import { createTaskEvalFileWrites, taskEvalFileError } from './taskEvalFileWrites'
import { testPlatformApi } from '../test/testPlatformApi'

function installFiles(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial))
  initPlatformApi(testPlatformApi({
    readFile: vi.fn(async (path: string) => {
      const text = files.get(path)
      if (text === undefined) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: 'ENOENT' })
      return text
    }),
    writeFile: vi.fn(async (path: string, text: string) => { files.set(path, text); return { ok: true as const } }),
  }))
  return files
}

describe('eval file writes (Z7)', () => {
  afterEach(() => initPlatformApi(undefined as never))

  it('saves progress over its own last write and refuses a file changed meanwhile', async () => {
    const files = installFiles()
    const writes = createTaskEvalFileWrites()
    const path = '/vault/evals/pairs/run.json'
    const format = 'poutine.task_extraction_pairs.v1'
    await Promise.all([writes.write(path, '{"status":"Running"}\n', format), writes.write(path, '{"status":"Running 1/2"}\n', format)])
    expect(files.get(path)).toBe('{"status":"Running 1/2"}\n')
    files.set(path, '{"status":"edited by hand"}\n')
    const refused = await writes.write(path, '{"status":"Complete"}\n', format).then(() => null, (error: unknown) => taskEvalFileError(`Save failed: ${(error as Error).message}`, error))
    expect(refused?.text).toMatch(/changed outside this eval/)
    expect(files.get(path)).toBe('{"status":"edited by hand"}\n')
    // The panel's error carries the refusal's code and file, so it offers Reload for it; another
    // error does not, even one whose text names the file.
    expect(writes.refusal(refused)).toEqual({ path, format })
    expect(writes.refusal(taskEvalFileError('Unable to parse the Pairs file.'))).toBeNull()
    expect(writes.refusal(taskEvalFileError(refused?.text ?? ''))).toBeNull()
    expect(writes.refusal(null)).toBeNull()
    // Reload reads the edit back, merged with the refused save (both changed status: the
    // panel's value stays and is reported); the refusal is gone and the next save goes over it.
    await expect(writes.readParsed(path, (text) => JSON.parse(text) as { status: string }, 'Pairs', format)).resolves.toEqual({ status: 'Complete' })
    expect(writes.takeReloadConflicts(path)).toEqual(['status'])
    expect(writes.refusal(refused)).toBeNull()
    await writes.write(path, '{"status":"Complete"}\n', format)
    expect(files.get(path)).toBe('{"status":"Complete"}\n')
  })

  it('Reload keeps the refused save\'s unsaved edit and the outside edit, and keeps the save while the file does not parse', async () => {
    const path = '/vault/evals/eval-config.json'
    const format = 'poutine.task_extraction_eval_config.v1'
    const base = { prompt: 'Find tasks.', model: 'small', updatedAt: '2026-10-25T10:00:00Z' }
    const files = installFiles({ [path]: `${JSON.stringify(base)}\n` })
    const writes = createTaskEvalFileWrites()
    const parse = (text: string) => {
      try { return JSON.parse(text) as typeof base } catch { return null }
    }
    await writes.readParsed(path, parse, 'Eval Config', format)
    // Another window changes the model; this panel's long prompt edit is refused over it.
    files.set(path, `${JSON.stringify({ ...base, model: 'large', updatedAt: '2026-10-25T10:01:00Z' })}\n`)
    const draft = { ...base, prompt: 'Find every task, with its owner and due date.', updatedAt: '2026-10-25T10:02:00Z' }
    await expect(writes.write(path, `${JSON.stringify(draft)}\n`, format)).rejects.toThrow(/changed outside this eval/)
    // A Reload of a file that does not parse fails and keeps the refused save for the next one.
    files.set(path, 'not json')
    await expect(writes.readParsed(path, parse, 'Eval Config', format)).rejects.toThrow()
    files.set(path, `${JSON.stringify({ ...base, model: 'large', updatedAt: '2026-10-25T10:01:00Z' })}\n`)
    await expect(writes.readParsed(path, parse, 'Eval Config', format)).resolves.toMatchObject({ prompt: draft.prompt, model: 'large' })
    // Only the save clock changed on both sides: nothing is reported.
    expect(writes.takeReloadConflicts(path)).toEqual([])
    // A plain read after that is the file as it is.
    await expect(writes.readParsed(path, parse, 'Eval Config', format)).resolves.toMatchObject({ prompt: base.prompt })
  })
})
