#if os(Linux)
import Foundation
import Glibc
import PoutineSyncTestSupport
import Testing

/// The Swift tests keep helper programs running beside each other (`longLivedTestProgram`).
@Suite struct LongLivedTestProgramSuite {
  /// `posix_spawn` hands the child every open descriptor, as a start does with a pipe another thread
  /// opens while it is under way. The helper must hold none of them, or the pipe's reader never ends.
  @Test func itHoldsNoDescriptorOfAnotherProgramsPipe() throws {
    var stdin: [Int32] = [0, 0]
    var other: [Int32] = [0, 0]
    try #require(pipe(&stdin) == 0 && pipe(&other) == 0)
    defer { close(other[0]) }

    let helper = longLivedTestProgram(testProgram("node", ["-e", "process.stdin.resume()"]))
    var arguments = ([helper.url.path] + helper.arguments).map { strdup($0) } + [nil]
    var environment = ProcessInfo.processInfo.environment.map { strdup("\($0.key)=\($0.value)") } + [nil]
    defer { (arguments + environment).forEach { free($0) } }
    var actions = posix_spawn_file_actions_t()
    posix_spawn_file_actions_init(&actions)
    defer { posix_spawn_file_actions_destroy(&actions) }
    posix_spawn_file_actions_adddup2(&actions, stdin[0], 0)
    // The helper's own stdin must end when the test closes it.
    posix_spawn_file_actions_addclose(&actions, stdin[1])
    var pid = pid_t()
    try #require(posix_spawn(&pid, helper.url.path, &actions, nil, &arguments, &environment) == 0)
    close(stdin[0])
    close(other[1])
    defer {
      close(stdin[1])
      kill(pid, SIGKILL)
      waitpid(pid, nil, 0)
    }

    // The pipe ends as soon as no program holds its write end. The deadline only bounds a failure.
    var end = pollfd(fd: other[0], events: Int16(POLLIN), revents: 0)
    #expect(poll(&end, 1, 10_000) == 1, "the helper still holds the other pipe's write end")
  }
}
#endif
