import Foundation
import PoutineSyncCore
import SystemConfiguration

/// One network interface as SystemConfiguration reports it (testable seam).
public struct MacNetworkInterface: Equatable, Sendable {
  public var bsdName: String
  /// `kSCNetworkInterfaceType*` value: "Ethernet", "IEEE80211" (Wi-Fi), "Bridge", …
  public var type: String
  public var hardwareAddress: String?

  public init(bsdName: String, type: String, hardwareAddress: String?) {
    self.bsdName = bsdName
    self.type = type
    self.hardwareAddress = hardwareAddress
  }
}

/// This Mac's wake info (L2): the MAC addresses of its wired Ethernet interfaces, which
/// paired iPhones use to send a Wake-on-LAN magic packet. Wi-Fi is left out — a
/// sleeping Mac on Wi-Fi usually can't be woken that way (docs/user-guide.md).
public enum MacWakeInfo {
  public static func ethernetMACs(from interfaces: [MacNetworkInterface]) -> [String] {
    var seen = Set<String>()
    return interfaces.compactMap { interface -> String? in
      guard interface.type == (kSCNetworkInterfaceTypeEthernet as String),
            let raw = interface.hardwareAddress, let mac = WakeOnLan.normalizedMAC(raw),
            seen.insert(mac).inserted else { return nil }
      return mac
    }
  }

  public static func wakeInfo(from interfaces: [MacNetworkInterface]) -> DeviceWakeInfo? {
    DeviceWakeInfo(ethernetMACs: ethernetMACs(from: interfaces)).sanitized()
  }

  /// The live interface list (SCNetworkInterfaceCopyAll — read-only, no settings change).
  public static func systemInterfaces() -> [MacNetworkInterface] {
    guard let all = SCNetworkInterfaceCopyAll() as? [SCNetworkInterface] else { return [] }
    return all.compactMap { interface in
      guard let name = SCNetworkInterfaceGetBSDName(interface) as String?,
            let type = SCNetworkInterfaceGetInterfaceType(interface) as String? else { return nil }
      return MacNetworkInterface(
        bsdName: name, type: type,
        hardwareAddress: SCNetworkInterfaceGetHardwareAddressString(interface) as String?
      )
    }
  }

  public static func local() -> DeviceWakeInfo? { wakeInfo(from: systemInterfaces()) }
}
