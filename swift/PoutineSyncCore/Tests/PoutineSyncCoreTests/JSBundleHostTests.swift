import Foundation
import PoutineJSHost
import PoutineJSHostJSC
import Testing

/// The JavaScriptCore `JSBundleRuntime` (SYNC-5) through the framework-free interface only.
@Suite struct JSBundleHostSuite {
  private func runtime(_ name: String, _ source: String, _ hostObjects: [JSBundleHostObject] = []) -> any JSBundleRuntime {
    JSCBundleRuntime.factory(JSBundleSpec(name: name, source: source, globalName: "Engine", hostObjects: hostObjects))
  }

  @Test func callsTheBundleGlobalWithJsonInAndOut() {
    let host = runtime("test", "globalThis.Engine = { echo(json) { const v = JSON.parse(json); return JSON.stringify({ doubled: v.n * 2 }) } }")
    #expect(host.callString("echo", strings: ["{\"n\":21}"]) == .success("{\"doubled\":42}"))
  }

  @Test func reportsALoadFailureAndAMissingGlobal() {
    let broken = runtime("broken", "throw new Error('boom')")
    guard case .failure(.loadThrew(let message)) = broken.callString("echo") else {
      Issue.record("expected a load failure")
      return
    }
    #expect(message.contains("boom"))
    let empty = runtime("empty", "var x = 1")
    #expect(empty.callString("echo") == .failure(.missingGlobal("Engine")))
    #expect(empty.load() == .missingGlobal("Engine"))
  }

  @Test func turnsAnExceptionIntoAFailureAndKeepsWorking() {
    let host = runtime("throws", "globalThis.Engine = { fail() { throw new Error('nope') }, ok() { return 'fine' } }")
    guard case .failure(.threw(let message)) = host.callString("fail") else {
      Issue.record("expected a thrown failure")
      return
    }
    #expect(message.contains("nope"))
    #expect(host.callString("ok") == .success("fine"))
  }

  @Test func installsHostFunctionsThatCanThrowIntoTheCaller() {
    let functions: [String: JSBundleHostFunction] = [
      "add": { arguments in .number(Double(arguments.argument(0).jsInt32 + arguments.argument(1).jsInt32)) },
      "refuse": { _ in throw JSBundleHostError("refused") },
      "refuseCoded": { _ in throw JSBundleHostError("locked", fields: ["code": .string("ERR_SQLITE_ERROR"), "errcode": .number(517)]) },
      "maybe": { arguments in arguments.argument(0).jsBool ? .string("yes") : .null },
    ]
    let host = runtime("host functions", """
    globalThis.Engine = {
      sum(a, b) { return String(__host.add(a, b)) },
      guarded() { try { __host.refuse(); return 'no throw' } catch (error) { return 'caught ' + error.message } },
      coded() { try { __host.refuseCoded(); return 'no throw' } catch (error) { return [error instanceof Error, error.message, error.code, error.errcode].join(' ') } },
      maybe(flag) { return String(__host.maybe(flag)) },
      version: 7,
    }
    """, [JSBundleHostObject(name: "__host", functions: functions)])
    #expect(host.callString("sum", [.value(.number(2)), .value(.number(3))]) == .success("5"))
    #expect(host.callString("guarded") == .success("caught refused"))
    #expect(host.callString("coded") == .success("true locked ERR_SQLITE_ERROR 517"))
    #expect(host.callString("maybe", [.value(.bool(true))]) == .success("yes"))
    #expect(host.callString("maybe", [.value(.bool(false))]) == .success("null"))
    #expect(host.property("version") == .success(.number(7)))
    #expect(host.property("absent") == .failure(.noResult))
  }

  @Test func passesACallbackTheBundleCallsDuringTheCall() {
    let host = runtime("callback", "globalThis.Engine = { ask(json, lookup) { const r = lookup('title', 'a', null); return r === null ? 'none' : r } }")
    let lookup: JSBundleHostFunction = { arguments in
      arguments.argument(2).isNullish ? .string("\(arguments.argument(0).jsString)=\(arguments.argument(1).jsString)") : .null
    }
    #expect(host.callString("ask", [.string("{}"), .function(lookup)]) == .success("title=a"))
  }

  @Test func convertsArgumentsAsTypedHostParametersDid() {
    #expect(JSBundleValue.number(5).jsString == "5")
    #expect(JSBundleValue.number(1.5).jsString == "1.5")
    #expect(JSBundleValue.null.jsString == "null")
    #expect(JSBundleValue.number(4_294_967_297).jsInt32 == 1)
    #expect(JSBundleValue.number(-2.7).jsInt32 == -2)
    #expect(JSBundleValue.string(" 12 ").jsInt32 == 12)
    #expect(JSBundleValue.string("").jsBool == false)
    #expect(JSBundleValue.number(.nan).jsBool == false)
  }

  @Test func givesEachHostItsOwnVirtualMachineSoTwoThreadsRunAtOnce() async {
    let source = "globalThis.Engine = { spin(n) { let a = 0; for (let i = 0; i < n; i++) a = (a * 31 + i) | 0; return String(a) } }"
    let hosts = (0..<3).map { runtime("vm \($0)", source) }
    let results = await withTaskGroup(of: String?.self) { group in
      for host in hosts {
        group.addTask { try? host.callString("spin", [.value(.number(200_000))]).get() }
      }
      var collected: [String?] = []
      for await result in group { collected.append(result) }
      return collected
    }
    #expect(results.count == 3)
    #expect(Set(results.compactMap { $0 }).count == 1)
  }
}
