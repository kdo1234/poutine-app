import Capacitor
import Darwin
import UIKit
import PoutineLanApple
import PoutineSyncCore

// isolation: observers and the reachability token are written in load and cleared in deinit; callbacks only notify.
@objc(PoutineDiagnosticsPlugin)
public class PoutineDiagnosticsPlugin: CAPPlugin, CAPBridgedPlugin, @unchecked Sendable {
  @objc public let identifier = "PoutineDiagnosticsPlugin"
  @objc public let jsName = "PoutineDiagnostics"
  @objc public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "snapshotMemory", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "networkReachability", returnType: CAPPluginReturnPromise)
  ]

  private var observers: [NSObjectProtocol] = []
  /// This window's observer of the one process-wide path monitor (D2, APP-5).
  private var reachabilityToken: UUID?

  public override func load() {
    super.load()
    reachabilityToken = NetworkReachability.shared.addObserver { [weak self] update in
      DispatchQueue.main.async {
        self?.notifyListeners("networkReachabilityChanged", data: ["state": update.state.rawValue])
      }
    }
    let center = NotificationCenter.default
    observers.append(center.addObserver(
      forName: UIApplication.didReceiveMemoryWarningNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      self?.notifyListeners("memoryWarning", data: [
        "at": isoTimestamp(),
        "level": "warning",
        "message": "iOS reported memory pressure.",
        "memory": currentProcessMemorySnapshot(reason: "ios_memory_warning")
      ])
    })
    observers.append(center.addObserver(
      forName: UIApplication.didEnterBackgroundNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      self?.notifyListeners("appLifecycle", data: [
        "at": isoTimestamp(),
        "state": "background"
      ])
    })
    observers.append(center.addObserver(
      forName: UIApplication.willEnterForegroundNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      self?.notifyListeners("appLifecycle", data: [
        "at": isoTimestamp(),
        "state": "foreground"
      ])
    })
  }

  deinit {
    if let reachabilityToken { NetworkReachability.shared.removeObserver(reachabilityToken) }
    for observer in observers {
      NotificationCenter.default.removeObserver(observer)
    }
  }

  @objc func networkReachability(_ call: CAPPluginCall) {
    call.resolve(["state": NetworkReachability.shared.current.rawValue])
  }

  @objc func snapshotMemory(_ call: CAPPluginCall) {
    let reason = call.getString("reason") ?? "manual"
    call.resolve(currentProcessMemorySnapshot(reason: reason))
  }
}

private func isoTimestamp() -> String {
  UtcTimestamp.string(from: Date())
}

func currentProcessMemorySnapshot(reason: String) -> [String: Any] {
  var snapshot: [String: Any] = [
    "at": isoTimestamp(),
    "reason": reason,
    "thermalState": thermalStateLabel(ProcessInfo.processInfo.thermalState),
  ]
  var info = task_vm_info_data_t()
  var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
  let result = withUnsafeMutablePointer(to: &info) { pointer in
    pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { rebound in
      task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), rebound, &count)
    }
  }
  if result == KERN_SUCCESS {
    snapshot["physFootprintBytes"] = UInt64(info.phys_footprint)
    snapshot["residentSizeBytes"] = UInt64(info.resident_size)
    snapshot["virtualSizeBytes"] = UInt64(info.virtual_size)
    snapshot["internalBytes"] = UInt64(info.internal)
    snapshot["compressedBytes"] = UInt64(info.compressed)
    snapshot["reusableBytes"] = UInt64(info.reusable)
  } else {
    snapshot["machError"] = Int(result)
  }
  if #available(iOS 13.0, *) {
    snapshot["availableMemoryBytes"] = UInt64(os_proc_available_memory())
  }
  return snapshot
}

private func thermalStateLabel(_ state: ProcessInfo.ThermalState) -> String {
  switch state {
  case .nominal: return "nominal"
  case .fair: return "fair"
  case .serious: return "serious"
  case .critical: return "critical"
  @unknown default: return "unknown"
  }
}
