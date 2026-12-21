import { useEffect } from 'react'
import { Download, Share, Smartphone, X } from 'lucide-react'
import { usePWAInstall } from '../hooks/usePWAInstall'
import { useBrand } from '../lib/brand'
import './PWAInstall.css'

export function PWAInstallButton({ variant = 'header' }: { variant?: 'header' | 'sidebar' }) {
  const { isInstalled, isIOS, canPromptNatively, showGuideModal, setShowGuideModal, install } =
    usePWAInstall()
  const brand = useBrand()

  useEffect(() => {
    if (!showGuideModal) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowGuideModal(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [showGuideModal, setShowGuideModal])

  if (isInstalled) return null

  return (
    <>
      {variant === 'sidebar' ? (
        <button
          type="button"
          className="pwa-install-sidebar-btn"
          onClick={() => void install()}
          aria-label={`Install ${brand.name} App`}
        >
          <span className="pwa-install-sidebar-lead">
            <span className="pwa-install-sidebar-icon" aria-hidden="true">
              <Smartphone size={15} />
            </span>
            <span className="pwa-install-sidebar-copy">
              <strong>Install {brand.name}</strong>
              <small>{canPromptNatively ? 'Ready to install' : 'Add app to device'}</small>
            </span>
          </span>
          <span className="pwa-install-badge">App</span>
        </button>
      ) : (
        <button
          type="button"
          className="pwa-install-header-btn"
          onClick={() => void install()}
          title={`Install ${brand.name} App`}
          aria-label={`Install ${brand.name} App`}
        >
          <Download size={15} aria-hidden="true" />
          <span className="pwa-install-header-label-full">Install App</span>
          <span className="pwa-install-header-label-short">Install</span>
        </button>
      )}

      {showGuideModal ? (
        <div
          className="pwa-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-modal-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) setShowGuideModal(false)
          }}
        >
          <div className="pwa-modal-card">
            <div className="pwa-modal-head">
              <div className="pwa-modal-brand">
                <img src="/pwa-192x192.png" alt="" width={40} height={40} />
                <div>
                  <h3 id="pwa-install-modal-title" className="pwa-modal-title">
                    Install {brand.name}
                  </h3>
                  <p className="pwa-modal-sub">Standalone dark workspace app</p>
                </div>
              </div>
              <button
                type="button"
                className="pwa-modal-close"
                aria-label="Close install instructions"
                onClick={() => setShowGuideModal(false)}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            {isIOS ? (
              <ol className="pwa-modal-steps">
                <li>
                  <span className="pwa-step-num">1</span>
                  <span>
                    Tap the <strong>Share</strong> icon{' '}
                    <Share size={14} style={{ display: 'inline', verticalAlign: '-2px' }} aria-hidden="true" /> in Safari&apos;s toolbar.
                  </span>
                </li>
                <li>
                  <span className="pwa-step-num">2</span>
                  <span>
                    Scroll down and select <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.
                  </span>
                </li>
              </ol>
            ) : (
              <ol className="pwa-modal-steps">
                <li>
                  <span className="pwa-step-num">1</span>
                  <span>
                    Open your browser menu or click the <strong>Install</strong> icon in the address bar.
                  </span>
                </li>
                <li>
                  <span className="pwa-step-num">2</span>
                  <span>
                    Confirm <strong>Install {brand.name}</strong> (or <strong>Add to Dock / Home Screen</strong>) to launch in a dedicated app window.
                  </span>
                </li>
              </ol>
            )}

            <button
              type="button"
              className="pwa-modal-done"
              onClick={() => setShowGuideModal(false)}
            >
              Got it
            </button>
          </div>
        </div>
      ) : null}
    </>
  )
}
