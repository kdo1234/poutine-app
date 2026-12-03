import { commandLineFiles } from '../commandLineFiles'
import type { FileIntakeHost } from '../darwin/fileIntake'

/** File paths on a Linux process command line. */
export const linuxFileArguments = commandLineFiles

/** Second-launch file arguments. A drop on a running app arrives as that process's argv. The first process is not a drop. */
export const linuxFileIntake = {
  installOpenFile(_host: FileIntakeHost) {},
  firstProcess(_argv: readonly string[], _deliver: (paths: string[]) => void) {},
  secondLaunch(argv: readonly string[], deliver: (paths: string[]) => void) {
    const paths = linuxFileArguments(argv)
    if (paths.length > 0) deliver(paths)
  },
}
