@testable import PoutineSandboxHelperCore
import Darwin
import Foundation
import XCTest

final class DescendantTrackerTests: XCTestCase {
  func testSetsidGrandchildIsKilledAndAnUnrelatedProcessIsLeftAlive() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-descendants-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let pidFile = root.appendingPathComponent("grand.pid")
    let unrelated = Process()
    unrelated.executableURL = URL(fileURLWithPath: "/bin/sleep")
    unrelated.arguments = ["30"]
    try unrelated.run()
    defer {
      if let text = try? String(contentsOf: pidFile, encoding: .utf8),
         let grand = pid_t(text.trimmingCharacters(in: .whitespacesAndNewlines)) {
        _ = kill(grand, SIGKILL)
      }
      if unrelated.isRunning {
        _ = kill(unrelated.processIdentifier, SIGKILL)
        unrelated.waitUntilExit()
      }
      try? FileManager.default.removeItem(at: root)
    }

    let parent = Process()
    parent.executableURL = URL(fileURLWithPath: "/usr/bin/perl")
    parent.arguments = ["-e", Self.doubleFork, pidFile.path]
    let input = Pipe()
    parent.standardInput = input
    try parent.run()
    let tracker = DescendantTracker(root: parent.processIdentifier)
    tracker.arm()
    try input.fileHandleForWriting.write(contentsOf: Data([0x0A]))
    try input.fileHandleForWriting.close()

    let deadline = Date().addingTimeInterval(10)
    while parent.isRunning, Date() < deadline {
      tracker.waitAndScan(timeoutMicroseconds: 50_000)
    }
    parent.waitUntilExit()
    XCTAssertEqual(parent.terminationStatus, 0)

    let grand = try waitForPid(at: pidFile)
    XCTAssertTrue(processAlive(grand))
    XCTAssertTrue(unrelated.isRunning)
    let recorded = Set(tracker.prepareForKill())
    XCTAssertTrue(recorded.contains(grand))
    XCTAssertFalse(recorded.contains(unrelated.processIdentifier))
    tracker.signalAll(SIGKILL)
    let gone = Date().addingTimeInterval(2)
    while processAlive(grand), Date() < gone {
      usleep(50_000)
    }
    XCTAssertFalse(processAlive(grand))
    XCTAssertTrue(unrelated.isRunning)
  }

  private func waitForPid(at url: URL) throws -> pid_t {
    let deadline = Date().addingTimeInterval(2)
    while Date() < deadline {
      if let text = try? String(contentsOf: url, encoding: .utf8), let pid = pid_t(text.trimmingCharacters(in: .whitespacesAndNewlines)), pid > 1 {
        return pid
      }
      usleep(20_000)
    }
    throw CocoaError(.fileReadNoSuchFile)
  }

  private static let doubleFork = """
  use POSIX qw(setsid);
  my $path = $ARGV[0];
  read STDIN, my $byte, 1;
  my $pid = fork();
  exit 1 if !defined $pid;
  if ($pid == 0) {
    setsid();
    my $grand = fork();
    exit 1 if !defined $grand;
    if ($grand == 0) {
      open my $handle, ">", $path or exit 1;
      print $handle $$;
      close $handle;
      sleep 30;
      exit 0;
    }
    exit 0;
  }
  waitpid($pid, 0);
  exit 0;
  """
}

private func processAlive(_ pid: pid_t) -> Bool {
  if pid <= 1 { return false }
  var info = proc_bsdinfo()
  let size = Int32(MemoryLayout<proc_bsdinfo>.size)
  guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size else { return false }
  // SZOMB. A reaped pid fails the size check above.
  return info.pbi_status != 5
}
