import { spawn } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { bootedSimulators, detectHangs, formatFinding, parseDuration, needsCommandLine, parsePs, processesFromListings, processStillRunning, testProcessKind } from './hang-watchdog.mjs'

const repoRoot = '/Users/dev/poutine'
const electron = `${repoRoot}/.claude/worktrees/p19-X/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron`

// pid ppid etime %cpu time command
const psOutput = [
  `  101     1 02:10:00   0.0 0:12.00 /Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild test -scheme AppUITests -destination platform=iOS Simulator,id=AAA`,
  `  102   101    01:00   0.0 0:00.10 /Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild build -scheme App`,
  `  103     1 09:12:44   0.0 0:03.00 ${electron} . --use-mock-keychain`,
  `  104   103 09:12:44   0.0 0:01.00 ${electron.replace('MacOS/Electron', 'Frameworks/Electron Helper (Renderer).app/Contents/MacOS/Electron Helper (Renderer)')} --type=renderer`,
  `  105   900    45:00  98.5 40:00.00 node ${repoRoot}/node_modules/vitest/vitest.mjs run`,
  `  106   900    45:00   0.0 0:02.00 node ${repoRoot}/node_modules/@playwright/test/cli.js test --config playwright.electron.config.ts`,
  `  107     1 1-02:00:00 0.0 0:05.00 ${electron} .`,
  `  108   900    30:00   0.0 0:00.50 /usr/bin/swift-test --package-path ios/PoutineMobileCore`,
  `  109   900    30:00   0.0 0:00.50 /bin/zsh -l`,
  `  110   900    30:00   0.0 0:00.20 /Applications/Other.app/Contents/MacOS/Electron`,
  `  111   900    20:00   0.0 0:00.20 /usr/bin/xcrun simctl bootstatus AAA -b`,
  `  112     1 1-00:00:00 0.1 0:30.00 /Library/Developer/CoreSimulator/Volumes/iOS_23A/.../launchd_sim /Users/dev/Library/Developer/CoreSimulator/Devices/AAA/data/var/run/launchd_bootstrap.plist`,
  `  900     1 1-00:00:00   0.0 0:00.10 /bin/zsh`,
].join('\n')

describe('hang-watchdog', () => {
  const processes = parsePs(psOutput)

  it('takes the command from the per-pid listing when the stat table has none', () => {
    const stats = '  101     1 02:10:00   0.0 0:12.00'
    const commands = '101 /usr/bin/xcodebuild test'
    expect(processesFromListings(stats, commands)[0]).toMatchObject({
      pid: 101,
      ppid: 1,
      ageSeconds: 7_800,
      command: '/usr/bin/xcodebuild test',
    })
  })

  it('reads argv only for executables a detector can match', () => {
    const rows = parsePs([
      '  1 0 9-00:00:00 0.0 1:00.00 /sbin/launchd',
      '  2 1 01:00:00 0.0 0:01.00 /usr/bin/xcodebuild',
      '  3 1 01:00:00 0.0 0:01.00 /opt/homebrew/bin/node',
      `  4 1 01:00:00 0.0 0:01.00 ${electron}`,
      '  5 1 01:00:00 0.0 0:01.00 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '  6 1 01:00:00 0.0 0:01.00 /tmp/DerivedData/App-Runner.app/App-Runner',
    ].join('\n'))
    expect(rows.filter(needsCommandLine).map((row) => row.pid)).toEqual([2, 3, 4, 6])
  })

  it('parses ps durations and rows', () => {
    expect(parseDuration('01:02')).toBe(62)
    expect(parseDuration('1-02:00:00')).toBe(93_600)
    expect(parseDuration('0:12.50')).toBe(12.5)
    expect(processes[0]).toMatchObject({ pid: 101, ppid: 1, ageSeconds: 7_800, cpuPercent: 0, cpuSeconds: 12 })
    expect(processes).toHaveLength(13)
  })

  it('classifies test and build tools, and only this repo\'s Electron apps', () => {
    expect(testProcessKind(processes[0].command, repoRoot)).toBe('xcodebuild')
    expect(testProcessKind(processes[4].command, repoRoot)).toBe('vitest')
    expect(testProcessKind(processes[5].command, repoRoot)).toBe('playwright')
    expect(testProcessKind(processes[7].command, repoRoot)).toBe('swift-test')
    expect(testProcessKind(processes[10].command, repoRoot)).toBe('simctl')
    expect(testProcessKind(processes[6].command, repoRoot)).toBe('electron')
    expect(testProcessKind(processes[9].command, repoRoot)).toBeNull()
    expect(testProcessKind(processes[8].command, repoRoot)).toBeNull()
  })

  it('reports idle old test processes, orphaned test apps and booted simulators — nothing else', () => {
    const cpuUsed = (pid) => (pid === 105 ? 3 : 0)
    const simulators = bootedSimulators({
      devices: {
        'com.apple.CoreSimulator.SimRuntime.iOS-26-0': [
          { name: 'Poutine-Q1 iPhone 17 Pro Max', udid: 'AAA', state: 'Booted' },
          { name: 'iPhone 17', udid: 'BBB', state: 'Shutdown' },
        ],
      },
    }, processes)
    const findings = detectHangs({ processes, cpuUsed, simulators, stalledMinutes: 10, repoRoot, selfPids: [] })
    expect(findings.map((finding) => `${finding.kind} ${finding.pid ?? finding.udid}`)).toEqual([
      'STALLED 101', // xcodebuild test, 2h10m, no CPU
      'ORPHAN 103', // test app (--use-mock-keychain) reparented to launchd
      'STALLED 106', // playwright runner idle for 45 min
      'STALLED 107', // this repo's Electron app, idle for a day (not a test app: no mock keychain)
      'STALLED 108', // swift test
      'STALLED 111', // simctl bootstatus
      'SIMULATOR AAA',
    ])
    // Young (102), busy (105), unrelated (109, 110) and the renderer helper (104) are not findings.
    expect(formatFinding(findings[1])).toMatch(/^ORPHAN pid=103 age=9h13m cpu=0\.0% cmd=.*--use-mock-keychain$/u)
    expect(formatFinding(findings[0])).toMatch(/^STALLED tool=xcodebuild pid=101 age=2h10m cpu=0\.0% cmd=.*xcodebuild test/u)
    expect(formatFinding(findings.at(-1))).toBe('SIMULATOR udid=AAA name="Poutine-Q1 iPhone 17 Pro Max" runtime=iOS-26-0 booted-for=24h00m')
  })

  it('in watch mode, stalls on how long CPU time has not moved rather than on age', () => {
    const idle = { 101: 20 * 60, 106: 5 * 60 }
    const findings = detectHangs({ processes, idleSeconds: (pid) => idle[pid] ?? 0, stalledMinutes: 10, repoRoot, selfPids: [] })
    expect(findings.filter((finding) => finding.kind === 'STALLED').map((finding) => finding.pid)).toEqual([101])
  })

  it('never reports itself', () => {
    const findings = detectHangs({ processes, cpuUsed: () => 0, stalledMinutes: 10, repoRoot, selfPids: [106] })
    expect(findings.some((finding) => finding.pid === 106)).toBe(false)
  })

  it('treats the watch parent as running until that pid has exited', async () => {
    expect(processStillRunning(process.pid)).toBe(true)
    const child = spawn(process.execPath, ['-e', 'process.exit(0)'])
    await new Promise((resolve, reject) => {
      child.once('exit', resolve)
      child.once('error', reject)
    })
    expect(processStillRunning(child.pid)).toBe(false)
  })
})

describe('parsePs rows', () => {
  it.each([
    ['12 1 01:02 3.5 00:01 /bin/x --a b', { pid: 12, ppid: 1, command: '/bin/x --a b' }],
    ['12 1 01:02 3.5 00:01', { pid: 12, ppid: 1, command: '' }],
    ['  12   1  01:02  3.5  00:01    node  x  ', { pid: 12, ppid: 1, command: 'node  x' }],
  ])('reads %j', (line, expected) => {
    expect(parsePs(line)).toMatchObject([expected])
  })

  it('reads a row with a long run of blanks in its command', () => {
    expect(parsePs(`12 1 01:02 3.5 00:01 a${' '.repeat(100_000)}b`)[0].command).toBe(`a${' '.repeat(100_000)}b`)
  })
})
