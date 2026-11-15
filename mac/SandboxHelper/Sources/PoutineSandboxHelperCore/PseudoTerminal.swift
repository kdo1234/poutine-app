// The `pty` stage's terminal: one program of the runtime directory on a new
// pseudo-terminal, relayed to the helper's stdin and stdout. It is not the
// sandbox. The helper spawns and supervises the program (main.swift's
// `spawnStage` and `supervise`, the same loop as `run`); this file owns the
// terminal and the program check. A CLI sign-in (`claude setup-token`) prints nothing without a
// terminal, and Electron has no pseudo-terminal of its own (PORT-1: no native
// Node module). The program must be a file inside the runtime directory after
// every symlink is resolved, it gets exactly the requested environment, and the
// wall-time limit kills its whole session.
import Darwin
import Foundation

/// The terminal the program sees is wide, so a long URL or token is never wrapped onto two lines.
public let pseudoTerminalRows: UInt16 = 50
public let pseudoTerminalColumns: UInt16 = 1000

/// The program's real path. Refused unless it is a regular file inside the real
/// runtime directory: a symlink in the runtime that points outside it is refused too.
/// `resolve` is the caller's symlink resolver (the helper's `realPath`).
public func pseudoTerminalProgram(_ request: SandboxLaunchRequest, resolve: (_ path: String, _ role: String) throws -> String) throws -> String {
  let runtime = try resolve(request.runtimeDir, "The runtime directory")
  let program = try resolve(request.program, "The program")
  guard isSameOrInside(program, runtime), program != runtime else {
    throw SandboxSetupError("The program must live inside the runtime directory.")
  }
  var info = stat()
  guard stat(program, &info) == 0, info.st_mode & S_IFMT == S_IFREG else {
    throw SandboxSetupError("The program must be a file.")
  }
  return program
}

private func writeAll(_ descriptor: Int32, _ bytes: UnsafeRawPointer, _ count: Int) -> Bool {
  var written = 0
  while written < count {
    let result = write(descriptor, bytes + written, count - written)
    if result > 0 {
      written += result
    } else if result == -1, errno == EINTR {
      continue
    } else {
      return false
    }
  }
  return true
}

/// A new pseudo-terminal of `pseudoTerminalColumns` columns and the relay between it and
/// `input` / `output`. The program opens `terminalPath`; the caller then closes its own
/// terminal side, so the program's exit ends the reads.
public final class PseudoTerminalRelay {
  public let terminalPath: String
  /// `output` stopped taking bytes: the caller stops the program.
  public private(set) var outputClosed = false
  private let master: Int32
  private var terminal: Int32
  private let input: Int32
  private let output: Int32
  private var inputOpen = true
  private let bufferSize = 16_384
  private let buffer: UnsafeMutableRawPointer

  public init(input: Int32 = STDIN_FILENO, output: Int32 = STDOUT_FILENO) throws {
    var master: Int32 = -1
    var terminal: Int32 = -1
    var size = winsize(ws_row: pseudoTerminalRows, ws_col: pseudoTerminalColumns, ws_xpixel: 0, ws_ypixel: 0)
    guard openpty(&master, &terminal, nil, nil, &size) == 0 else {
      throw SandboxSetupError("Unable to open a pseudo-terminal: \(String(cString: strerror(errno))).")
    }
    guard let name = ttyname(terminal) else {
      close(master)
      close(terminal)
      throw SandboxSetupError("Unable to name the pseudo-terminal.")
    }
    terminalPath = String(cString: name)
    self.master = master
    self.terminal = terminal
    self.input = input
    self.output = output
    buffer = UnsafeMutableRawPointer.allocate(byteCount: bufferSize, alignment: 1)
  }

  deinit {
    closeTerminalSide()
    close(master)
    buffer.deallocate()
  }

  /// Called once the program holds the terminal.
  public func closeTerminalSide() {
    if terminal >= 0 { close(terminal) }
    terminal = -1
  }

  /// One wait of at most `timeoutMilliseconds`: terminal bytes to `output`, `input` bytes to the terminal.
  public func step(timeoutMilliseconds: Int32) {
    var descriptors = [
      pollfd(fd: master, events: Int16(POLLIN), revents: 0),
      pollfd(fd: inputOpen ? input : -1, events: Int16(POLLIN), revents: 0),
    ]
    guard poll(&descriptors, 2, timeoutMilliseconds) > 0 else { return }
    let readable = Int16(POLLIN | POLLHUP | POLLERR)
    if descriptors[0].revents & readable != 0 {
      let count = read(master, buffer, bufferSize)
      if count > 0 {
        if !writeAll(output, buffer, count) { outputClosed = true }
      } else {
        // EIO once the program closed the terminal: the caller sees its exit next.
        usleep(10_000)
      }
    }
    if inputOpen, descriptors[1].revents & readable != 0 {
      let count = read(input, buffer, bufferSize)
      if count > 0 {
        if !writeAll(master, buffer, count) { inputOpen = false }
      } else if count == 0 || errno != EINTR {
        inputOpen = false
      }
    }
  }

  /// What is still buffered on the terminal after the program exited.
  public func drain() {
    var descriptor = pollfd(fd: master, events: Int16(POLLIN), revents: 0)
    while !outputClosed, poll(&descriptor, 1, 50) > 0 {
      let count = read(master, buffer, bufferSize)
      guard count > 0 else { return }
      if !writeAll(output, buffer, count) { outputClosed = true }
    }
  }
}
