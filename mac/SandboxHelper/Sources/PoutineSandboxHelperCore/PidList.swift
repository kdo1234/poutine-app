import Darwin

/// Reads a pid list through a `proc_listpids`-shaped call (a nil buffer answers the bytes needed). The buffer is sized
/// from that answer, with room for processes that start meanwhile, and the call repeats while the buffer comes back
/// full: a fixed-size buffer cut the list at its size, so the sandbox's process budget (the user's count plus the run's
/// own, set as RLIMIT_NPROC) was too small on a Mac with more processes than that, and every fork failed.
public func readPids(_ call: (UnsafeMutableRawPointer?, Int32) -> Int32) -> [pid_t] {
  let width = MemoryLayout<pid_t>.size
  var capacity = max(Int(call(nil, 0)) / width, 0) + 256
  while true {
    var buffer = [pid_t](repeating: 0, count: capacity)
    let bytes = buffer.withUnsafeMutableBytes { call($0.baseAddress, Int32($0.count)) }
    guard bytes > 0 else { return [] }
    let filled = Int(bytes) / width
    if filled < capacity { return buffer.prefix(filled).filter { $0 > 0 } }
    capacity *= 2
  }
}
