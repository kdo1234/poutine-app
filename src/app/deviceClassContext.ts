import { createContext, useContext } from 'react'
import type { DeviceClass } from './deviceClass'

export const DeviceClassContext = createContext<DeviceClass>('mac')

export function useDeviceClass(): DeviceClass {
  return useContext(DeviceClassContext)
}
