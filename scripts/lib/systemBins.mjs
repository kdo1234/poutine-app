/** Absolute macOS system programs. Scripts pass these to spawn so the program is not taken from PATH. */
export const xcrunBin = '/usr/bin/xcrun'
export const codesignBin = '/usr/bin/codesign'
export const securityBin = '/usr/bin/security'
export const shBin = '/bin/sh'
export const bashBin = '/bin/bash'
export const mkdirBin = '/bin/mkdir'
export const psBin = '/bin/ps'
export const sleepBin = '/bin/sleep'
export const cpBin = '/bin/cp'
export const testBin = '/bin/test'
export const tarBin = '/usr/bin/tar'
export const zipBin = '/usr/bin/zip'
export const pgrepBin = '/usr/bin/pgrep'
export const shasumBin = '/usr/bin/shasum'
export const caffeinateBin = '/usr/bin/caffeinate'
export const niceBin = '/usr/bin/nice'
export const grepBin = '/usr/bin/grep'
export const ccBin = '/usr/bin/cc'
export const swiftBin = '/usr/bin/swift'
export const sampleBin = '/usr/bin/sample'
export const sourcekitLspBin = '/usr/bin/sourcekit-lsp'
export const swiftInspectBin = '/usr/bin/swift-inspect'
export const sysctlBin = '/usr/sbin/sysctl'
export const lsofBin = '/usr/sbin/lsof'

/** Bare command name → the binding a script passes to spawn. */
export const systemBinBinding = {
  xcrun: 'xcrunBin',
  codesign: 'codesignBin',
  security: 'securityBin',
  sh: 'shBin',
  bash: 'bashBin',
  mkdir: 'mkdirBin',
  ps: 'psBin',
  sleep: 'sleepBin',
  cp: 'cpBin',
  test: 'testBin',
  tar: 'tarBin',
  zip: 'zipBin',
  pgrep: 'pgrepBin',
  shasum: 'shasumBin',
  caffeinate: 'caffeinateBin',
  nice: 'niceBin',
  grep: 'grepBin',
  cc: 'ccBin',
  swift: 'swiftBin',
  sample: 'sampleBin',
  'sourcekit-lsp': 'sourcekitLspBin',
  'swift-inspect': 'swiftInspectBin',
  sysctl: 'sysctlBin',
  lsof: 'lsofBin',
}
