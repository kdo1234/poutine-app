// CPU time for a wall-clock budget test. A budget that means "this much work" is asserted on the
// CPU this thread used, not on elapsed time, so a parallel gate lane or a busy machine cannot make
// it fail; a slowdown in the code still raises it. Not the whole process: the node test project runs
// its files on threads of one process, and each other file's work would count. `run` is synchronous,
// so its work is on this thread. (Disk or network latency budgets stay wall time.)

/** User plus system CPU milliseconds this thread used while `run` ran. */
export function cpuMillis(run: () => void): number {
  const before = process.threadCpuUsage()
  run()
  const used = process.threadCpuUsage(before)
  return (used.user + used.system) / 1_000
}
