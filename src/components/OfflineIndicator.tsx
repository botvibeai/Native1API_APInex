import { useOnlineStatus } from '../hooks/useOnlineStatus'
import './PWAInstall.css'

export function OfflineIndicator() {
  const isOnline = useOnlineStatus()
  if (isOnline) return null

  return (
    <div className="pwa-offline-banner" role="status" aria-live="polite">
      <span className="pwa-offline-dot" aria-hidden="true" />
      <span>You are offline — showing cached Native1API interface</span>
    </div>
  )
}
