import { it } from 'vitest'

// Kills the vitest process (workers are threads of it) once the other files have finished.
it('crashes the run', async () => {
  await new Promise((resolve) => setTimeout(resolve, 1_500))
  process.kill(process.pid, 'SIGKILL')
})
