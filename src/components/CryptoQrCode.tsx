import QRCode from 'qrcode'
import { useMemo } from 'react'

type CryptoQrCodeProps = {
  value: string
  token?: string
  accentColor?: string
  size?: number
  label?: string
}

/** Crisp vector QR code rendered cleanly in JSX with a white quiet zone for reliable wallet scanning. */
export function CryptoQrCode({
  value,
  token,
  accentColor = '#7c3aed',
  size = 188,
  label,
}: CryptoQrCodeProps) {
  const matrix = useMemo(() => {
    const clean = value.trim()
    if (!clean) return null
    try {
      const qr = QRCode.create(clean, { errorCorrectionLevel: 'M' })
      const count = qr.modules.size
      const data = qr.modules.data
      const paths: string[] = []
      for (let y = 0; y < count; y += 1) {
        for (let x = 0; x < count; x += 1) {
          if (data[y * count + x]) {
            paths.push(`M${x},${y}h1v1h-1z`)
          }
        }
      }
      return { count, pathD: paths.join('') }
    } catch {
      return null
    }
  }, [value])

  if (!matrix) {
    return (
      <div
        className="crypto-qr-frame crypto-qr-empty"
        style={{ width: size, height: size }}
        aria-label={label || 'QR code unavailable'}
      >
        <span>Invalid address</span>
      </div>
    )
  }

  const quiet = 3
  const viewSize = matrix.count + quiet * 2

  return (
    <div className="crypto-qr-frame" style={{ width: size, height: size }}>
      <svg
        width="100%"
        height="100%"
        viewBox={`0 0 ${viewSize} ${viewSize}`}
        role="img"
        aria-label={label || `QR code for ${value}`}
        shapeRendering="crispEdges"
      >
        <rect x="0" y="0" width={viewSize} height={viewSize} fill="#ffffff" />
        <g transform={`translate(${quiet}, ${quiet})`}>
          <path d={matrix.pathD} fill="#090d16" />
        </g>
      </svg>
      {token ? (
        <span
          className="crypto-qr-badge"
          style={{ borderColor: accentColor, color: '#090d16' }}
          aria-hidden="true"
        >
          <span className="crypto-qr-badge-dot" style={{ background: accentColor }} />
          {token}
        </span>
      ) : null}
    </div>
  )
}
