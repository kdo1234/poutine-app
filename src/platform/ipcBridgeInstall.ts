/**
 * The page's half of the IPC error transport (R14, D#3; src/platform/ipcErrorTransport.ts). The
 * preload exposes its bridge as `window.poutineBridge`; this module, main.tsx's first import, so it
 * runs before any app module reads the bridge, makes `window.poutine` the bridge with every
 * rejection decoded. No other page code reads `poutineBridge`.
 */
import type { PlatformApi } from './platformApiTypes'
import { decodeIpcBridge } from './ipcErrorTransport'

const bridge = (window as { poutineBridge?: PlatformApi }).poutineBridge
if (bridge) window.poutine = decodeIpcBridge(bridge)
