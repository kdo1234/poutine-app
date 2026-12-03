/** A Windows environment variable by name in any case: a plain copy of process.env (a test runner's) is case-sensitive. */
export function windowsEnv(name) {
  const key = Object.keys(process.env).find((candidate) => candidate.toLowerCase() === name.toLowerCase())
  return key === undefined ? undefined : process.env[key]
}
