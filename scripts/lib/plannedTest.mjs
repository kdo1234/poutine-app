/** True for a test file or a path inside a test folder: ratchets count production code apart from these. */
export function isPlannedTest(rel) {
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(rel)
    || /(?:^|\/)Tests?\//u.test(rel)
    || /(?:^|\/)tests\//u.test(rel)
    || /(?:^|\/)test\//u.test(rel)
    || /(?:^|\/)test_[^/]*\.py$/u.test(rel)
    || /Tests\.swift$/u.test(rel)
    || rel.startsWith('tests/')
}
