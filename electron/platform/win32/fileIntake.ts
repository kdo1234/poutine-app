import { commandLineFiles } from '../commandLineFiles'
import type { FileIntakeHost } from '../darwin/fileIntake'

/** File paths carried on a Windows process command line. */
export const windowsFileArguments = commandLineFiles

/** First-process arguments and a second launch. A drop on a running app icon arrives as the second process's argv. */
export const windowsFileIntake = {
  installOpenFile(_host: FileIntakeHost) {},
  firstProcess(argv: readonly string[], deliver: (paths: string[]) => void) {
    const paths = windowsFileArguments(argv)
    if (paths.length > 0) deliver(paths)
  },
  secondLaunch(argv: readonly string[], deliver: (paths: string[]) => void) {
    const paths = windowsFileArguments(argv)
    if (paths.length > 0) deliver(paths)
  },
}
