// electron-builder calls this after the custom sign returns. mac.notarize is false,
// so nothing is submitted before this hook. Plan runs leave POUTINE_NOTARIZE unset. (RL1, D2)
import { finishSignedMacApp } from './mac-sign.mjs'

export default function afterSign(context) {
  return finishSignedMacApp(context)
}
