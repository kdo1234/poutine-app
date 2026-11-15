import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { QrCode } from './QrCode'
import { qrModulePath } from './qrModulePath'

describe('QrCode', () => {
  it('draws one run per horizontal stretch of dark modules, offset by the quiet zone', () => {
    expect(qrModulePath(['110', '000', '011'])).toBe('M4 4h2v1h-2zM5 6h2v1h-2z')
  })

  it('renders nothing for a malformed matrix', () => {
    expect(qrModulePath([])).toBe('')
    expect(qrModulePath(['10', '1'])).toBe('')
    expect(qrModulePath(['1x', '01'])).toBe('')
    const { container } = render(<QrCode modules={['10', '1']} label="QR" />)
    expect(container.querySelector('svg')).toBeNull()
  })

  it('renders an accessible, crisp SVG sized to the matrix plus a 4-module quiet zone', () => {
    render(<QrCode modules={['101', '010', '101']} label="Pairing QR code" className="extra" />)
    const svg = screen.getByRole('img', { name: 'Pairing QR code' })
    expect(svg).toHaveAttribute('viewBox', '0 0 11 11')
    expect(svg).toHaveAttribute('shape-rendering', 'crispEdges')
    expect(svg).toHaveClass('qr-code', 'extra')
  })
})
