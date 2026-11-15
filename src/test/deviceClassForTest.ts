import { registerDeviceClassReader, setDeviceClass, type DeviceClass } from '../app/deviceClass'

/** Tests that need platformApi to read a device class: register the boot reader and set the class. */
export function useTestDeviceClass(kind: DeviceClass) {
  registerDeviceClassReader()
  setDeviceClass(kind)
}
