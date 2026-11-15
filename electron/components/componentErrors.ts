import type { ComponentFailureCode } from '../../src/domain/componentInstallState'

/** Every failure of the component owner (electron/components/); `code` feeds the install state's `failed` reason. */
export class ComponentError extends Error {
  code: ComponentFailureCode
  constructor(code: ComponentFailureCode, message: string) {
    super(message)
    this.name = 'ComponentError'
    this.code = code
  }
}

