import { registersProtocolClientAtLaunch } from '../desktopCapabilities'

export type ProtocolClientApp = {
  setAsDefaultProtocolClient(scheme: string, path?: string, args?: string[]): boolean
}

/** macOS registers poutine:// for a real profile. A temporary profile never does. */
export function macRegisterProtocol(app: ProtocolClientApp, options: { isTemporary: boolean }): boolean {
  if (!registersProtocolClientAtLaunch({ platform: 'darwin', isTemporary: options.isTemporary })) return false
  return app.setAsDefaultProtocolClient('poutine')
}
