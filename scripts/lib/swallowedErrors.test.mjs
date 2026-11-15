import { describe, expect, it } from 'vitest'
import { pythonExceptPassLines, swallowedErrorLines, swiftTryQuestionLines } from './swallowedErrors.mjs'

const sites = (source, rel = 'src/a.ts') => swallowedErrorLines(source, rel)

describe('swallowedErrorLines', () => {
  it.each([
    ['try { f() } catch {}'],
    ['try { f() } catch (error) {}'],
    ['try { f() } catch {\n  // nothing to do\n}'],
  ])('counts an empty catch, a comment included: %s', (source) => {
    expect(sites(source).emptyCatch).toEqual([1])
    expect(sites(source).catchDefaultReturn).toEqual([])
  })

  it.each([
    ['return null'],
    ['return'],
    ['return false'],
    ['return 0'],
    ['return -1'],
    ['return ""'],
    ['return []'],
    ['return {}'],
    ['return new Map()'],
    ['return undefined'],
    ['return fallback'],
    ['return void 0'],
  ])('counts a catch that only does %s', (statement) => {
    expect(sites(`function f() { try { g() } catch (error) { ${statement} } }`).catchDefaultReturn).toEqual([1])
  })

  it.each([
    ['const x = 1; return null'],
    ['let done = false; done = true; return false'],
    ['failed = true; return []'],
  ])('counts a multi-statement catch that only assigns locals and answers a default: %s', (body) => {
    expect(sites(`function f() { let failed = false; try { g() } catch (error) { ${body} } }`).catchDefaultReturn).toEqual([1])
  })

  it.each([
    ['log(error); return null'],
    ['state.failed = true; return null'],
    ['const reason = error; return null'],
    ['await retry(); return null'],
    ['cleanup(); return null'],
  ])('does not count a multi-statement catch that calls, records or reads the error: %s', (body) => {
    expect(sites(`async function f() { try { g() } catch (error) { ${body} } }`).catchDefaultReturn).toEqual([])
  })

  it.each([['continue'], ['break']])('counts a catch that only does %s', (statement) => {
    expect(sites(`for (const x of xs) { try { g(x) } catch { ${statement} } }`).catchDefaultReturn).toEqual([1])
  })

  it.each([
    ['try { f() } catch (error) { log(error) }'],
    ['function f() { try { g() } catch (error) { return error } }'],
    ["function f() { try { g() } catch { return { ok: false, reason: 'x' } } }"],
    ['function f() { try { g() } catch (error) { return { ok: false, error } } }'],
    ['function f() { try { g() } catch { return [1] } }'],
    ['function f() { try { g() } catch { return new Set([1]) } }'],
    ['function f() { try { g() } catch { log(); return null } }'],
    ['try { f() } catch { throw new Error("x") }'],
    ['try { f() } finally { g() }'],
  ])('does not count a catch that reports or does work: %s', (source) => {
    expect(sites(source)).toEqual({ emptyCatch: [], catchDefaultReturn: [], noopPromiseCatch: [] })
  })

  it.each([
    ['p.catch(() => undefined)'],
    ['p.catch(() => null)'],
    ['p.catch(() => false)'],
    ['p.catch(() => [])'],
    ['p.catch(() => ({}))'],
    ['p.catch(() => {})'],
    ['p.catch(function () {})'],
    ['p.catch(() => { return null })'],
    ['p.catch((_error) => undefined)'],
    ['p.catch(() => fallback)'],
    ['p.catch(noop)'],
    ['p.catch(ignoreError)'],
  ])('counts a handler that drops the error: %s', (source) => {
    expect(sites(source).noopPromiseCatch).toEqual([1])
  })

  it.each([
    ['p.catch((error) => log(error))'],
    ['p.catch((error) => error)'],
    ['p.catch(report)'],
    ['p.catch(() => { log(); return null })'],
    ['p.catch(() => retry())'],
    ['catchAll(() => undefined)'],
    ['p.finally(() => undefined)'],
  ])('does not count a handler that reports or does work: %s', (source) => {
    expect(sites(source).noopPromiseCatch).toEqual([])
  })

  it.each([
    ['try { f() } catch {} // best-effort: a preference write, the default still works', 'emptyCatch'],
    ['// best-effort: a preference write, the default still works\ntry { f() } catch {}', 'emptyCatch'],
    ['try { f() } catch {\n  // best-effort: a preference write\n}', 'emptyCatch'],
    ['function f() { try { g() } catch {\n  // best-effort: a preference read\n  return null\n} }', 'catchDefaultReturn'],
    ['p.catch(() => undefined) // best-effort: a preload', 'noopPromiseCatch'],
    ['// best-effort: a preload\np.catch(() => undefined)', 'noopPromiseCatch'],
    ['p\n  // best-effort: a preload\n  .catch(() => undefined)', 'noopPromiseCatch'],
  ])('a stated reason exempts a site: %j', (source, name) => {
    expect(sites(source)[name]).toEqual([])
  })

  it.each([
    ['try { f() } catch {} // best-effort:', 'emptyCatch'],
    ['try { f() } catch {} // best effort, whatever', 'emptyCatch'],
    ['// best-effort: unrelated\n\ntry { f() } catch {}', 'emptyCatch'],
    ['p.catch(() => undefined) // best-effort:', 'noopPromiseCatch'],
  ])('a comment without a reason, or too far away, does not: %j', (source, name) => {
    expect(sites(source)[name]).toHaveLength(1)
  })

  it('names each site by its line, in a tsx file and in a script', () => {
    const source = 'const a = 1\ntry { f() } catch {}\np.catch(() => null)\n'
    expect(sites(source, 'src/a.tsx')).toMatchObject({ emptyCatch: [2], noopPromiseCatch: [3] })
    expect(sites(source, 'scripts/a.mjs')).toMatchObject({ emptyCatch: [2], noopPromiseCatch: [3] })
  })

  it('reads no other kind of file', () => {
    expect(sites('try { f() } catch {}', 'docs/a.md').emptyCatch).toEqual([])
    expect(sites('try { f() } catch {}', 'swift/A.swift').emptyCatch).toEqual([])
  })
})

describe('swiftTryQuestionLines', () => {
  it('counts every try? in code', () => {
    expect(swiftTryQuestionLines('let d = try? Data(contentsOf: u)\nlet e = 1\n')).toEqual([1])
    expect(swiftTryQuestionLines('let a = (try? f()) ?? (try? g())\n')).toEqual([1, 1])
  })

  it('does not count try, try!, a comment or a string', () => {
    expect(swiftTryQuestionLines('let d = try f()\nlet e = try! g()\n')).toEqual([])
    expect(swiftTryQuestionLines('// let d = try? f()\nlet a = 1 // try? g()\n')).toEqual([])
    expect(swiftTryQuestionLines('/* try? f()\n  try? g()\n*/\nlet a = 1 /* try? h() */\n')).toEqual([])
    expect(swiftTryQuestionLines('let s = "try? f()"\n')).toEqual([])
    expect(swiftTryQuestionLines('let s = """\n  try? f()\n"""\n')).toEqual([])
    expect(swiftTryQuestionLines('let u = "http://x"; let a = try? f()\n')).toEqual([1])
  })

  it('counts code after a block comment ends', () => {
    expect(swiftTryQuestionLines('/* note\n*/ let a = try? f()\n')).toEqual([2])
  })

  it('a stated reason exempts a site, on its line or the line above', () => {
    expect(swiftTryQuestionLines('try? rm(u) // best-effort: a temp file, the OS clears it\n')).toEqual([])
    expect(swiftTryQuestionLines('// best-effort: a temp file, the OS clears it\ntry? rm(u)\n')).toEqual([])
    expect(swiftTryQuestionLines('try? rm(u) // best-effort:\n')).toEqual([1])
    expect(swiftTryQuestionLines('// best-effort: a temp file\n\ntry? rm(u)\n')).toEqual([3])
  })
})

describe('pythonExceptPassLines', () => {
  it.each([
    ['try:\n    f()\nexcept OSError:\n    pass\n', [3]],
    ['try:\n    f()\nexcept OSError: pass\n', [3]],
    ['try:\n    f()\nexcept:\n    # nothing\n    pass\nx = 1\n', [3]],
    ['def g():\n    try:\n        f()\n    except (A, B) as e:\n        pass\n', [4]],
  ])('counts an except whose whole body is pass: %j', (source, expected) => {
    expect(pythonExceptPassLines(source)).toEqual(expected)
  })

  it.each([
    ['try:\n    f()\nexcept OSError:\n    log(e)\n'],
    ['try:\n    f()\nexcept OSError:\n    pass\n    log(1)\n'],
    ['try:\n    f()\nexcept OSError:  # best-effort: already gone\n    pass\n'],
    ['try:\n    f()\n# best-effort: already gone\nexcept OSError:\n    pass\n'],
    ['try:\n    f()\nexcept OSError: pass  # best-effort: already gone\n'],
    ['s = "except OSError: pass"\n'],
  ])('does not count a handler that acts, a reasoned one or a string: %j', (source) => {
    expect(pythonExceptPassLines(source)).toEqual([])
  })
})
