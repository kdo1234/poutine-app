import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDirs } from '../../src/test/tempDirs'
import { crashReasonLines, failureReportFiles, writeFailureReport } from './failureCapture'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const tempDirs = useTempDirs('poutine-')

describe('Electron e2e failure capture', () => {
  it('finds the render-process-gone reason among ordinary log lines', () => {
    const lines = ['ready', "  details: { reasonCode: 'app-ready' }", "  event: '\u001b[32mapp.window_render_process_gone\u001b[39m',", "  details: { reasonCode: 'oom', exitCode: 9 }", 'saved']
    expect(crashReasonLines(lines)).toEqual(["  event: 'app.window_render_process_gone',", "  details: { reasonCode: 'oom', exitCode: 9 }", 'saved'])
  })

  it('writes the log tail and the crash verdict, from the logs and from the profile log files', () => {
    const profileDir = tempDirs.make('poutine-capture-')
    mkdirSync(join(profileDir, 'userData', 'logs'), { recursive: true })
    writeFileSync(join(profileDir, 'userData', 'logs', 'main.log'), 'a\napp.child_process_gone\n{"reasonCode":"crashed","processType":"GPU"}\n')
    const dir = tempDirs.make('poutine-capture-out-')
    const paths = writeFailureReport(dir, { label: 'app1', logs: ['one', 'two'], profileDir, pageCrashed: true })
    expect(paths.map((path) => path.slice(dir.length + 1)).sort()).toEqual(['app1-main-log-tail.txt', 'app1-renderer-crash.txt'])
    const crash = readFileSync(join(dir, 'app1-renderer-crash.txt'), 'utf8')
    expect(crash).toContain('crash event')
    expect(crash).toContain('"processType":"GPU"')
    const tail = readFileSync(join(dir, 'app1-main-log-tail.txt'), 'utf8')
    expect(tail).toContain('two')
    expect(tail).toContain('userData/logs/main.log')
  })

  it('says so when nothing crashed', () => {
    const profileDir = tempDirs.make('poutine-capture-')
    expect(failureReportFiles({ label: 'x', logs: ['fine'], profileDir, pageCrashed: false })['x-renderer-crash.txt']).toMatch(/^No render-process-gone/u)
  })
})
