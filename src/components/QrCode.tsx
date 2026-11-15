import { useMemo } from 'react'
import { QUIET_ZONE_MODULES, qrModulePath } from './qrModulePath'

/**
 * Draws a QR code from its module matrix as one crisp SVG path. It owns no encoding:
 * the matrix comes from native CoreImage (`CoreImagePairingQr`, a `PairingQrRendering` in PoutineSyncCore), as rows
 * of "1" (dark) / "0" (light), top row first, without a quiet zone. Always dark on
 * white, whatever the theme, so cameras can read it.
 */
export function QrCode({ modules, label, className }: { modules: readonly string[]; label: string; className?: string }) {
  const path = useMemo(() => qrModulePath(modules), [modules])
  if (!path) return null
  const size = modules.length + QUIET_ZONE_MODULES * 2
  return (
    <svg
      className={className ? `qr-code ${className}` : 'qr-code'}
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
    >
      <rect className="qr-code-background" width={size} height={size} />
      <path className="qr-code-modules" d={path} />
    </svg>
  )
}
