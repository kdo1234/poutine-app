/**
 * Which devicectl devices a device-built iOS app may be installed on.
 * Newer devicectl lists booted simulators as paired iOS devices; installing the
 * device App.app onto one fails. Watches and other non iPhone/iPad hardware are
 * not this app either.
 */

const installableTypes = new Set(['iPhone', 'iPad'])

/** Physical paired iPhones and iPads from a `devicectl list devices` result. */
export function physicalIosDevices(devices) {
  return (devices ?? [])
    .filter((device) => {
      const hardware = device?.hardwareProperties ?? {}
      const connection = device?.connectionProperties ?? {}
      if (hardware.platform !== 'iOS') return false
      if (connection.pairingState !== 'paired') return false
      if (hardware.reality === 'simulated') return false
      return installableTypes.has(hardware.deviceType)
    })
    .map((device) => ({
      id: device.identifier,
      name: device.deviceProperties?.name ?? device.identifier,
      type: device.hardwareProperties?.deviceType ?? 'iOS',
    }))
}
