/**
 * SEC-1: how many MessagePorts into the device index service one window may hold. A page
 * connects once per load (its ports are released when it navigates, reloads or closes), so a
 * window past this is a renderer opening channels in a loop: its oldest ports are closed.
 */
export const maxIndexServicePortsPerWindow = 4

/** The ports (oldest first, in the order they were added) to close before one more opens. */
export function indexServicePortsToEvict(ports: ReadonlySet<string>, limit = maxIndexServicePortsPerWindow): string[] {
  const excess = ports.size + 1 - limit
  return excess > 0 ? [...ports].slice(0, excess) : []
}
