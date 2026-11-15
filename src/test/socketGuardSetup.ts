import { installSocketGuard } from './socketGuard'

// NET-GUARD: loaded by every vitest project (the node ones skip setup.ts). A TCP dial to a server
// the test did not start fails the test (src/test/socketGuard.ts).
installSocketGuard()
