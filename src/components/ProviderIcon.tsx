import { providerBrandIcon, providerSlug } from '../lib/providerStyle'

type ProviderIconProps = {
  provider: string
  modelId?: string | null
  size?: number
  className?: string
}

/** Renders the brand mark for known providers, or a vector icon for multimodal groups. */
export function ProviderIcon({ provider, modelId, size = 20, className = '' }: ProviderIconProps) {
  const slug = providerSlug(provider)
  const src = providerBrandIcon(provider, modelId)
  if (!src) {
    if (slug === 'image') {
      return (
        <svg
          className={`provider-brand-icon provider-brand-icon-image ${className}`.trim()}
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden
        >
          <rect x="3" y="3" width="18" height="18" rx="3" />
          <circle cx="8.5" cy="8.5" r="1.5" />
          <path d="M21 15l-5-5L5 21" />
        </svg>
      )
    }
    if (slug === 'video') {
      return (
        <svg
          className={`provider-brand-icon provider-brand-icon-video ${className}`.trim()}
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden
        >
          <rect x="2" y="5" width="14" height="14" rx="2" />
          <path d="M16 10l6-3v10l-6-3z" />
        </svg>
      )
    }
    if (slug === 'voice') {
      return (
        <svg
          className={`provider-brand-icon provider-brand-icon-voice ${className}`.trim()}
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden
        >
          <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
          <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
          <line x1="12" y1="19" x2="12" y2="22" />
        </svg>
      )
    }
    return null
  }
  return (
    <img
      className={`provider-brand-icon provider-brand-icon-${slug} ${className}`.trim()}
      src={src}
      alt={provider}
      width={size}
      height={size}
      draggable={false}
    />
  )
}
