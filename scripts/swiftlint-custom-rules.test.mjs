import { spawnSync } from 'node:child_process'
import { expect, it } from 'vitest'
import { describeUnlessMissing } from '../src/test/skipPolicy'

const missingSwiftlint = spawnSync('swiftlint', ['version'], { encoding: 'utf8' }).status === 0 ? null : 'swiftlint is not installed'

/** The custom rules of .swiftlint.yml that `source` breaks, read through SwiftLint itself. */
function violations(rule, source) {
  const result = spawnSync('swiftlint', ['lint', '--config', '.swiftlint.yml', '--quiet', '--only-rule', rule, '--use-stdin'], { encoding: 'utf8', input: source })
  return (result.stdout.match(new RegExp(`\\(${rule}\\)`, 'gu')) ?? []).length
}

describeUnlessMissing(missingSwiftlint)('SwiftLint custom rules (.swiftlint.yml)', () => {
  it.each([
    ['@_cdecl("a") public func a() {}', 0],
    ['@_cdecl("a")\npublic func a() {}', 0],
    ['@_cdecl("a") @MainActor public func a() {}', 0],
    ['@_cdecl("a") public @MainActor func a() {}', 0],
    ['@_cdecl("a") func a() {}', 1],
    ['@_cdecl("a") @MainActor func a() {}', 1],
    ['@_cdecl("a") @objc(b) internal func a() {}', 1],
    ['@_cdecl("a") private func a() {}', 1],
  ])('public_cdecl: %j breaks it %i times (S14e, S14f)', (source, count) => {
    expect(violations('public_cdecl', `${source}\n`)).toBe(count)
  })

  it.each([
    ['identical_operands', 'let x = 1\n_ = x == x\n', 1],
    ['identical_operands', 'let x = 1\nlet y = 2\n_ = x == y\n', 0],
    ['no_fallthrough_only', 'func f(_ x: Int) {\n  switch x {\n  case 1:\n    fallthrough\n  default:\n    break\n  }\n}\n', 1],
    ['no_fallthrough_only', 'func f(_ x: Int) {\n  switch x {\n  case 1:\n    print(x)\n    fallthrough\n  default:\n    break\n  }\n}\n', 0],
    ['self_in_property_initialization', 'class C {\n  let a = 1\n  let b = self.a\n}\n', 1],
    ['self_in_property_initialization', 'class C {\n  let a = 1\n  lazy var b = self.a\n}\n', 0],
    ['unused_setter_value', 'var x: Int {\n  get { 1 }\n  set { _ = 0 }\n}\n', 1],
    ['unused_setter_value', 'var x: Int {\n  get { 1 }\n  set { _ = newValue }\n}\n', 0],
    ['private_unit_test', 'class FooTests: XCTestCase {\n  private func testFoo() {}\n}\n', 1],
    ['private_unit_test', 'class FooTests: XCTestCase {\n  func testFoo() {}\n}\n', 0],
    ['unavailable_condition', 'if #available(iOS 13, *) {}\n', 1],
    ['unavailable_condition', 'if #available(iOS 13, *) { print(1) }\n', 0],
    ['invisible_character', 'let name = "a\u200bb"\n', 1],
    ['invisible_character', 'let name = "ab"\n', 0],
    ['ns_number_init_as_function_reference', 'let f = NSNumber.init\n', 1],
    ['ns_number_init_as_function_reference', 'let n = NSNumber(value: 1)\n', 0],
    ['invalid_swiftlint_command', '// swiftlint:disable:nextr force_cast\nlet x = 1\n', 1],
    ['invalid_swiftlint_command', '// swiftlint:disable:next force_cast\nlet x = 1\n', 0],
    ['xctfail_message', 'func testA() { XCTFail() }\n', 1],
    ['xctfail_message', 'func testA() { XCTFail("why") }\n', 0],
    ['last_where', 'let x = items.filter { $0 > 1 }.last\n', 1],
    ['last_where', 'let x = items.last { $0 > 1 }\n', 0],
    ['contains_over_first_not_nil', 'let x = items.first { $0 > 1 } != nil\n', 1],
    ['contains_over_first_not_nil', 'let x = items.contains { $0 > 1 }\n', 0],
    ['void_function_in_ternary', 'func f() {}\nfunc g() {}\nlet c = true\nc ? f() : g()\n', 1],
    ['void_function_in_ternary', 'func f() -> Int { 1 }\nfunc g() -> Int { 2 }\nlet c = true\nlet x = c ? f() : g()\n', 0],
    ['redundant_sendable', '@MainActor struct Box: Sendable {}\n', 1],
    ['redundant_sendable', '@MainActor struct Box {}\n', 0],
    ['redundant_void_return', 'func f() -> Void {}\n', 1],
    ['redundant_void_return', 'func f() {}\n', 0],
    ['unhandled_throwing_task', 'func f() {\n  Task {\n    try await work()\n  }\n}\n', 1],
    ['unhandled_throwing_task', 'func f() {\n  Task<Void, Never> {\n    _ = await optional("e", { try await work() })\n  }\n}\n', 0],
  ])('%s snippet breaks it %i times', (rule, source, count) => {
    expect(violations(rule, source)).toBe(count)
  })
})
