import { createDockDropGatherer } from '../../dockFileDrop'
import { dockOpenEventsSupported } from '../desktopCapabilities'

export type FileIntakeHost = {
  onOpenFile: (listener: (event: { preventDefault(): void }, filePath: string) => void) => void
  deliver: (paths: string[]) => void
}

/** Dock file drops on the Mac. Launch arguments are not the Mac intake. */
export const macFileIntake = {
  installOpenFile(host: FileIntakeHost) {
    if (!dockOpenEventsSupported('darwin')) return
    const gather = createDockDropGatherer((paths) => host.deliver(paths))
    host.onOpenFile((event, filePath) => {
      event.preventDefault()
      gather(filePath)
    })
  },
  firstProcess(_argv: readonly string[], _deliver: (paths: string[]) => void) {},
  secondLaunch(_argv: readonly string[], _deliver: (paths: string[]) => void) {},
}
