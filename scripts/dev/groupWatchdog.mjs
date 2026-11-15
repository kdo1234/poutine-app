#!/usr/bin/env node
// node scripts/dev/groupWatchdog.mjs <leader-pid>
//
// Started detached by scripts/lib/groupLeader.mjs. When that leader pid is gone, this ends the
// leader's process group. It lives here, not in scripts/lib, so the signal stays in a dev tool.
const leader = Number(process.argv[2])
if (!Number.isInteger(leader) || leader <= 0) process.exit(64)
const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

// EPERM means the pid exists and this process cannot signal it. Only a real absence ends the wait.
function leaderStillRunning(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

while (leaderStillRunning(leader)) wait(200)
try {
  process.kill(-leader, 'SIGKILL')
} catch {
  // best-effort: the group is already gone.
}
process.exit(0)
