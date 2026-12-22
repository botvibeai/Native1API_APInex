export type ModelModality = 'text' | 'decision' | 'image' | 'video' | 'voice'

export function isImageModelId(modelId: string | null | undefined): boolean {
  const lower = String(modelId ?? '').trim().toLowerCase()
  if (!lower || isVideoModelId(lower)) return false
  return (
    lower.includes('grok-imagine') ||
    lower.includes('flash-image') ||
    lower.includes('gpt-image') ||
    lower.includes('imagen') ||
    lower.includes('dall-e') ||
    lower.startsWith('flux') ||
    lower.includes('/flux') ||
    lower.startsWith('image/')
  )
}

export function isVideoModelId(modelId: string | null | undefined): boolean {
  const lower = String(modelId ?? '').trim().toLowerCase()
  if (!lower) return false
  return (
    lower.includes('grok-imagine-video') ||
    lower.includes('-video') ||
    lower.startsWith('veo') ||
    lower.includes('/veo') ||
    lower.startsWith('sora') ||
    lower.includes('/sora') ||
    lower.startsWith('kling') ||
    lower.includes('/kling') ||
    lower.startsWith('runway') ||
    lower.startsWith('seedance') ||
    lower.startsWith('video/')
  )
}

export function isVoiceSttModelId(modelId: string | null | undefined): boolean {
  const lower = String(modelId ?? '').trim().toLowerCase()
  if (!lower) return false
  return (
    lower.startsWith('nova-') ||
    lower.includes('/nova-') ||
    lower.startsWith('whisper') ||
    lower.includes('/whisper') ||
    lower.includes('stt')
  )
}

export function isVoiceTtsModelId(modelId: string | null | undefined): boolean {
  const lower = String(modelId ?? '').trim().toLowerCase()
  if (!lower) return false
  return (
    lower.startsWith('aura-') ||
    lower.includes('/aura-') ||
    lower.startsWith('tts-') ||
    lower.includes('/tts-') ||
    lower.includes('gpt-4o-mini-tts')
  )
}

export function isVoiceModelId(modelId: string | null | undefined): boolean {
  const lower = String(modelId ?? '').trim().toLowerCase()
  if (!lower) return false
  return isVoiceSttModelId(lower) || isVoiceTtsModelId(lower) || lower.startsWith('voice/') || lower.startsWith('audio/')
}

export function isDecisionLikeModelId(modelId: string | null | undefined): boolean {
  const lower = String(modelId ?? '').trim().toLowerCase()
  return (
    lower.includes('jev') ||
    lower.includes('drex') ||
    lower.includes('subq') ||
    lower.includes('typesafe') ||
    lower.includes('decision')
  )
}

export function resolveModelModality(provider: string | null | undefined, modelId: string | null | undefined): ModelModality {
  const p = String(provider ?? '').trim().toLowerCase()
  if (p === 'image' || isImageModelId(modelId)) return 'image'
  if (p === 'video' || isVideoModelId(modelId)) return 'video'
  if (p === 'voice' || p === 'audio' || isVoiceModelId(modelId)) return 'voice'
  if (p === 'jev group' || isDecisionLikeModelId(modelId)) return 'decision'
  return 'text'
}

export function primaryEndpointForModel(provider: string | null | undefined, modelId: string | null | undefined): string {
  const modality = resolveModelModality(provider, modelId)
  if (modality === 'image') return '/v1/images/generations'
  if (modality === 'video') return '/v1/videos'
  if (modality === 'voice') {
    return isVoiceSttModelId(modelId) ? '/v1/tools/voice/stt' : '/v1/tools/voice/tts'
  }
  if (modality === 'decision') return '/v1/decisions'
  return '/v1/chat/completions'
}

export type VoiceBillingSpec = {
  sttTokensPerSecond: number
  ttsTokensPerChar: number
}

/** APInex-compatible voice token rates (1,000,000 balance tokens = $1.00 USD). */
export const VOICE_BILLING_SPEC: VoiceBillingSpec = {
  sttTokensPerSecond: 400, // $0.0004/sec ($0.024/min)
  ttsTokensPerChar: 60, // $0.00006/char ($0.06 per 1K chars)
}

/** Base per-request USD token rates (in balance tokens where 1,000,000 = $1) for multimodal models. */
export const MULTIMODAL_UNIT_BASE_TOKENS: Record<string, { unit: 'image' | 'second' | 'request'; tokensPerUnit: number }> = {
  'grok-imagine-2': { unit: 'image', tokensPerUnit: 7_000 },
  'gemini-3.1-flash-image': { unit: 'image', tokensPerUnit: 8_000 },
  'gpt-image-1': { unit: 'image', tokensPerUnit: 12_000 },
  'imagen-4': { unit: 'image', tokensPerUnit: 10_000 },
  'flux-2-pro': { unit: 'image', tokensPerUnit: 9_000 },
  'veo-3.1': { unit: 'second', tokensPerUnit: 40_000 },
  'sora-2': { unit: 'second', tokensPerUnit: 35_000 },
  'kling-2.1': { unit: 'second', tokensPerUnit: 25_000 },
  'grok-imagine-video': { unit: 'second', tokensPerUnit: 20_000 },
}
