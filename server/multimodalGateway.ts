import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { fetch as undiciFetch, type Dispatcher } from 'undici'
import {
  MULTIMODAL_UNIT_BASE_TOKENS,
  VOICE_BILLING_SPEC,
  isVoiceSttModelId,
  isVoiceTtsModelId,
  resolveModelModality,
} from '../shared/modalities.js'
import { RL } from './rateLimit.js'
import { getApinexBaseUrl, markProviderSecretFailed } from './providerKeys.js'
import { dispatcherForProxyIndex } from './providerProxy.js'
import { db } from './db.js'
import { clientSafeUpstreamError } from './modelOutputLimits.js'
import { acquireDispatchSlot, releaseDispatchSlot } from './dispatchQueue.js'
import { releaseReservation, tryReserveTokens } from './tokenReservations.js'
import { discountedTokenCost, promoBillingPlan } from './promoEvents.js'
import { freeTierExhaustedMessage, getFreeTierAccess } from './subscriptions.js'
import { assertSafeUpstreamUrl, assertSafeUpstreamUrlAsync, sanitizeErrorMessage } from './upstreamFallback.js'
import {
  type AuthOk,
  type ModelRow,
  authenticateApiKey,
  baseUrlsForUpstream,
  buildUpstreamRequestHeaders,
  dollarsFromMicros,
  enforceGatewayRateLimit,
  extractErrorMessage,
  isAuthFailure,
  isUpstreamTransient,
  recordUsage,
  resolveModel,
  selectProviderTargets,
  sendOpenAiError,
  stripUpstreamVendorFields,
  upstreamFailureMessage,
} from './gateway.js'

const MULTIMODAL_ROUTE_OPTIONS = {
  bodyLimit: 25 * 1024 * 1024,
}

const MULTIMODAL_TIMEOUT_MS = 180_000
const TTS_MAX_TEXT_LENGTH = 20_000
const SAFE_VIDEO_ID_RE = /^[a-zA-Z0-9._:-]{1,128}$/

function parseMultipartField(buf: Buffer, contentType: string, fieldName: string): string | null {
  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i)
  const boundary = (boundaryMatch?.[1] || boundaryMatch?.[2] || '').trim()
  if (!boundary) return null

  const raw = buf.toString('latin1')
  const parts = raw.split(`--${boundary}`)
  for (const part of parts) {
    const sepIdx = part.indexOf('\r\n\r\n')
    if (sepIdx === -1) continue
    const headerBlock = part.slice(0, sepIdx)
    const nameMatch = headerBlock.match(/name="([^"]+)"/i)
    if (!nameMatch || nameMatch[1] !== fieldName) continue
    // Ignore file upload fields
    if (/filename="/i.test(headerBlock)) continue
    let value = part.slice(sepIdx + 4)
    if (value.endsWith('\r\n')) value = value.slice(0, -2)
    return Buffer.from(value, 'latin1').toString('utf8').trim()
  }
  return null
}

function getQueryParam(request: FastifyRequest, key: string): string | null {
  const q = request.query as Record<string, unknown> | undefined
  if (!q || typeof q !== 'object') return null
  const val = q[key]
  if (typeof val === 'string' && val.trim()) return val.trim()
  return null
}

function buildBuiltinFallbackModel(modelId: string, provider: 'Image' | 'Video' | 'Voice'): ModelRow {
  return {
    id: modelId,
    upstream_id: modelId,
    provider,
    name: modelId,
    token_weight: 0,
    input_price_micros: provider === 'Video' ? 200_000 : provider === 'Image' ? 70_000 : 60_000,
    output_price_micros: provider === 'Voice' ? 60_000 : 0,
    upstream_provider: 'apinex',
    status: 'active',
  }
}

function computeMultimodalUnitTokens(model: ModelRow, defaultTokensPerUnit: number, units: number): number {
  const spec = MULTIMODAL_UNIT_BASE_TOKENS[model.id]
  const baseUnit =
    spec?.tokensPerUnit ??
    Math.max(defaultTokensPerUnit, Math.round(dollarsFromMicros(model.input_price_micros) * 100_000))
  return Math.max(1, Math.ceil(baseUnit * Math.max(1, units)))
}

async function rawUpstreamRequest(input: {
  url: string
  method: 'GET' | 'POST'
  providerSecret: string
  body?: string | Buffer
  contentType?: string
  accept?: string
  dispatcher?: Dispatcher
  signal?: AbortSignal
}) {
  assertSafeUpstreamUrl(input.url)
  const extraHeaders: Record<string, string> = {}
  if (input.contentType) extraHeaders['Content-Type'] = input.contentType
  if (input.accept) extraHeaders.Accept = input.accept

  const headers = buildUpstreamRequestHeaders(input.providerSecret, extraHeaders)
  if (input.method === 'GET') {
    delete headers['Content-Type']
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), MULTIMODAL_TIMEOUT_MS)
  const onAbort = () => controller.abort()
  if (input.signal) {
    if (input.signal.aborted) {
      clearTimeout(timer)
      controller.abort()
    } else {
      input.signal.addEventListener('abort', onAbort, { once: true })
    }
  }

  try {
    return await undiciFetch(input.url, {
      method: input.method,
      headers,
      body: input.method === 'GET' ? undefined : input.body,
      dispatcher: input.dispatcher,
      signal: controller.signal,
      redirect: 'manual',
    })
  } finally {
    clearTimeout(timer)
    if (input.signal) input.signal.removeEventListener('abort', onAbort)
  }
}

function audioContentTypeFor(encoding: string | undefined, container?: string): { format: string; contentType: string } {
  const enc = (encoding || 'mp3').trim().toLowerCase()
  const cont = (container || '').trim().toLowerCase()
  if (enc === 'linear16' || enc === 'wav' || enc === 'pcm' || cont === 'wav') {
    return { format: 'wav', contentType: 'audio/wav' }
  }
  if (enc === 'opus' || cont === 'ogg') {
    return { format: 'opus', contentType: 'audio/ogg' }
  }
  if (enc === 'flac') {
    return { format: 'flac', contentType: 'audio/flac' }
  }
  if (enc === 'aac') {
    return { format: 'aac', contentType: 'audio/aac' }
  }
  return { format: 'mp3', contentType: 'audio/mpeg' }
}

function parseSttDurationSeconds(data: Record<string, unknown>, audioBytes: number): number {
  const metaDuration = Number((data.metadata as Record<string, unknown> | undefined)?.duration)
  const directDuration = Number(data.duration ?? data.duration_seconds ?? data.audio_seconds)
  const usageDuration = Number(
    (data.usage as Record<string, unknown> | undefined)?.seconds ??
      (data.usage as Record<string, unknown> | undefined)?.duration,
  )
  const candidates = [metaDuration, directDuration, usageDuration].filter(
    (v) => Number.isFinite(v) && v > 0,
  )
  if (candidates.length > 0) {
    return Math.max(1, Math.ceil(candidates[0]))
  }
  if (audioBytes > 0) {
    return Math.max(1, Math.ceil(audioBytes / 16_000))
  }
  return 1
}

async function listActiveToolsCatalog() {
  const rows = (await db
    .prepare(`SELECT id, provider, name, context_window FROM model_catalog WHERE status = 'active' ORDER BY provider, name`)
    .all()) as Array<{ id: string; provider: string; name: string; context_window: string }>

  const imageModels = rows
    .filter((r) => resolveModelModality(r.provider, r.id) === 'image')
    .map((r) => r.id)
  const videoModels = rows
    .filter((r) => resolveModelModality(r.provider, r.id) === 'video')
    .map((r) => r.id)
  const sttModels = rows
    .filter((r) => resolveModelModality(r.provider, r.id) === 'voice' && isVoiceSttModelId(r.id))
    .map((r) => r.id)
  const ttsModels = rows
    .filter((r) => resolveModelModality(r.provider, r.id) === 'voice' && isVoiceTtsModelId(r.id))
    .map((r) => r.id)

  return [
    {
      id: 'voice/stt',
      object: 'tool',
      type: 'voice_stt',
      endpoint: '/v1/tools/voice/stt',
      aliases: ['/v1/audio/transcriptions', '/v1/audio/translations'],
      models: sttModels.length > 0 ? sttModels : ['nova-3', 'whisper-1'],
      billing: {
        unit: 'second',
        tokens_per_second: VOICE_BILLING_SPEC.sttTokensPerSecond,
        usd_per_minute: 0.024,
      },
    },
    {
      id: 'voice/tts',
      object: 'tool',
      type: 'voice_tts',
      endpoint: '/v1/tools/voice/tts',
      aliases: ['/v1/audio/speech'],
      models:
        ttsModels.length > 0
          ? ttsModels
          : ['aura-2-thalia-en', 'aura-2-andromeda-en', 'aura-2-estrella-es', 'tts-1', 'tts-1-hd'],
      billing: {
        unit: 'character',
        tokens_per_char: VOICE_BILLING_SPEC.ttsTokensPerChar,
        usd_per_1k_chars: 0.06,
      },
    },
    {
      id: 'images/generations',
      object: 'tool',
      type: 'image',
      endpoint: '/v1/images/generations',
      aliases: ['/v1/images/edits', '/v1/images/variations'],
      models: imageModels.length > 0 ? imageModels : ['grok-imagine-2', 'gemini-3.1-flash-image', 'gpt-image-1'],
      billing: {
        unit: 'image',
      },
    },
    {
      id: 'videos/generations',
      object: 'tool',
      type: 'video',
      endpoint: '/v1/videos',
      aliases: ['/v1/videos/generations', '/v1/videos/:videoId', '/v1/videos/:videoId/content'],
      models: videoModels.length > 0 ? videoModels : ['veo-3.1', 'sora-2', 'kling-2.1', 'grok-imagine-video'],
      billing: {
        unit: 'second',
      },
    },
  ]
}

async function checkPaidOrFreeEligibility(
  auth: AuthOk,
  freeModel: boolean,
  reply: FastifyReply,
): Promise<FastifyReply | null> {
  if (freeModel) {
    const access = await getFreeTierAccess(auth.user.id)
    if (!access.allowed) {
      return sendOpenAiError(reply, 402, freeTierExhaustedMessage(access), 'billing_error')
    }
    return null
  }
  if (auth.user.balance_tokens <= 0) {
    return sendOpenAiError(reply, 402, 'Insufficient balance', 'billing_error')
  }
  if (
    auth.key.spend_limit_tokens !== null &&
    auth.key.spent_tokens + (auth.key.reserved_tokens || 0) >= auth.key.spend_limit_tokens
  ) {
    return sendOpenAiError(reply, 402, 'API key spend limit reached', 'billing_error')
  }
  return null
}

async function handleImageRoute(input: {
  request: FastifyRequest
  reply: FastifyReply
  upstreamSuffix: 'images/generations' | 'images/edits' | 'images/variations'
}) {
  const { request, reply, upstreamSuffix } = input
  const started = Date.now()
  const auth = await authenticateApiKey(request)
  if (isAuthFailure(auth)) {
    return sendOpenAiError(reply, auth.status, auth.error, auth.status === 402 ? 'billing_error' : 'authentication_error')
  }

  const contentType = String(request.headers['content-type'] ?? '').trim()
  const isMultipart = contentType.toLowerCase().startsWith('multipart/form-data') && Buffer.isBuffer(request.body)
  const jsonBody = !isMultipart && request.body && typeof request.body === 'object' && !Array.isArray(request.body) && !Buffer.isBuffer(request.body)
    ? (request.body as Record<string, unknown>)
    : null

  if (!isMultipart && !jsonBody) {
    return sendOpenAiError(reply, 400, 'Invalid request body, expected JSON or multipart/form-data', 'invalid_request_error')
  }

  const requestedModel = isMultipart
    ? (parseMultipartField(request.body as Buffer, contentType, 'model') || 'grok-imagine-2')
    : (typeof jsonBody?.model === 'string' && jsonBody.model.trim() ? jsonBody.model.trim() : 'grok-imagine-2')

  const prompt = isMultipart
    ? parseMultipartField(request.body as Buffer, contentType, 'prompt')
    : (typeof jsonBody?.prompt === 'string' ? jsonBody.prompt.trim() : '')

  if (upstreamSuffix === 'images/generations' && !prompt) {
    return sendOpenAiError(reply, 400, 'prompt is required', 'invalid_request_error')
  }
  if (upstreamSuffix === 'images/edits' && !isMultipart && !prompt) {
    return sendOpenAiError(reply, 400, 'prompt is required', 'invalid_request_error')
  }

  const rawN = isMultipart
    ? Number(parseMultipartField(request.body as Buffer, contentType, 'n') ?? 1)
    : Number(jsonBody?.n ?? 1)
  const imageCount = Number.isFinite(rawN) && rawN >= 1 ? Math.min(10, Math.floor(rawN)) : 1

  let model = await resolveModel(requestedModel)
  if (!model) {
    if (resolveModelModality(null, requestedModel) === 'image') {
      model = buildBuiltinFallbackModel(requestedModel, 'Image')
    } else {
      return sendOpenAiError(reply, 404, `Model '${requestedModel}' not found`, 'not_found_error')
    }
  }
  if (model.status !== 'active') {
    return sendOpenAiError(reply, 404, `Model '${requestedModel}' not found`, 'not_found_error')
  }
  if (resolveModelModality(model.provider, model.id) !== 'image') {
    return sendOpenAiError(
      reply,
      400,
      `Model '${requestedModel}' is not an image generation model. Select an image model such as grok-imagine-2 or gemini-3.1-flash-image.`,
      'invalid_request_error',
    )
  }

  const freeModel = model.provider.trim().toLowerCase() === 'free'
  const limited = await enforceGatewayRateLimit(
    request,
    reply,
    auth,
    (s, m, t) => sendOpenAiError(reply, s, m, t),
    { keyLimit: RL.gatewayKey.limit, keyWindowMs: RL.gatewayKey.windowMs, scope: 'v1', isPaidModel: !freeModel },
  )
  if (limited) return limited

  const ineligible = await checkPaidOrFreeEligibility(auth, freeModel, reply)
  if (ineligible) return ineligible

  const targets = await selectProviderTargets('apinex')
  if (targets.length === 0) {
    return sendOpenAiError(reply, 503, 'Service temporarily unavailable', 'api_error')
  }

  const unitCostTokens = freeModel ? 0 : computeMultimodalUnitTokens(model, 7_000, imageCount)
  const ratesInput = dollarsFromMicros(model.input_price_micros)
  const promo = await promoBillingPlan(auth.user.id, model.id, ratesInput, ratesInput)
  if ('block' in promo && promo.block) {
    return sendOpenAiError(reply, 409, promo.block, 'promo_event')
  }
  const reservedAmount = freeModel
    ? 0
    : promo.discountPct > 0
      ? discountedTokenCost(unitCostTokens, promo.discountPct)
      : unitCostTokens

  const abortController = new AbortController()
  const onClose = () => {
    if (!reply.raw.writableEnded) abortController.abort()
  }
  request.raw.on('close', onClose)
  reply.raw.on('close', onClose)

  const reservation = await tryReserveTokens({
    userId: auth.user.id,
    apiKeyId: auth.key.id,
    amount: reservedAmount,
    modelId: model.id,
    path: `/v1/${upstreamSuffix}`,
    allowRestrictedCredits: true,
    signal: abortController.signal,
    freeModel,
    estimatedFreeTokens: freeModel ? Math.max(1000, imageCount * 2000) : undefined,
  })
  if (!reservation.ok) {
    request.raw.off('close', onClose)
    reply.raw.off('close', onClose)
    return sendOpenAiError(reply, reservation.status, reservation.error, 'billing_error')
  }

  let settled = false
  let slotAcquired = false
  try {
    const dispatch = await acquireDispatchSlot(auth.user.id, { priority: !freeModel, signal: abortController.signal })
    if (dispatch.timedOut) {
      await releaseReservation(reservation.reservationId)
      settled = true
      return sendOpenAiError(reply, 429, 'Model is busy. Please retry shortly.', 'rate_limit_error')
    }
    slotAcquired = true

    const baseUrls = await baseUrlsForUpstream('apinex')
    const upstreamModelId = (model.upstream_id?.trim() || model.id).trim()
    let lastStatus = 502
    let lastError = 'Upstream image request failed'

    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i]!
      const baseUrl = baseUrls[i % baseUrls.length] ?? (await getApinexBaseUrl())
      try {
        const upstream = await rawUpstreamRequest({
          url: `${baseUrl}/${upstreamSuffix}`,
          method: 'POST',
          providerSecret: target.secret,
          body: isMultipart
            ? (request.body as Buffer)
            : JSON.stringify({ ...jsonBody, model: upstreamModelId, n: imageCount }),
          contentType: isMultipart ? contentType : 'application/json',
          accept: 'application/json',
          dispatcher: dispatcherForProxyIndex(target.proxyIndex ?? null),
          signal: abortController.signal,
        })

        if (!upstream.ok) {
          const errJson = (await upstream.json().catch(() => ({}))) as Record<string, unknown>
          lastStatus = upstream.status
          lastError = extractErrorMessage(errJson, upstream.status)
          if (upstream.status === 401 || upstream.status === 402 || upstream.status === 403) {
            await markProviderSecretFailed(target.secret, lastError, upstream.status)
            continue
          }
          if (isUpstreamTransient(upstream.status, lastError) && i < targets.length - 1) continue
          break
        }

        const data = (await upstream.json()) as Record<string, unknown>
        stripUpstreamVendorFields(data)

        const returnedCount = Array.isArray(data.data) && data.data.length > 0 ? data.data.length : imageCount
        const finalCost = freeModel ? 0 : computeMultimodalUnitTokens(model, 7_000, returnedCount)
        await recordUsage({
          userId: auth.user.id,
          apiKeyId: auth.key.id,
          modelId: model.id,
          provider: model.provider,
          inputTokens: Math.max(100, (prompt?.length ?? 40) * returnedCount),
          outputTokens: 1000 * returnedCount,
          costTokens: finalCost,
          allowanceWeight: freeModel ? 1 : 0,
          latencyMs: Date.now() - started,
          status: 'ok',
          reservationId: reservation.reservationId,
        })
        settled = true
        return {
          created: typeof data.created === 'number' ? data.created : Math.floor(Date.now() / 1000),
          ...data,
          model: requestedModel,
        }
      } catch (reason) {
        lastStatus = 502
        lastError = upstreamFailureMessage(reason, jsonBody ?? {}, i < targets.length - 1, 'apinex')
      }
    }

    await recordUsage({
      userId: auth.user.id,
      apiKeyId: auth.key.id,
      modelId: model.id,
      provider: model.provider,
      inputTokens: 0,
      outputTokens: 0,
      costTokens: 0,
      latencyMs: Date.now() - started,
      status: 'error',
      reservationId: reservation.reservationId,
    })
    settled = true
    const finalStatus = lastStatus === 401 || lastStatus === 402 || lastStatus === 403 ? 503 : lastStatus
    return sendOpenAiError(reply, finalStatus, clientSafeUpstreamError(finalStatus, lastError), 'api_error')
  } finally {
    if (slotAcquired) releaseDispatchSlot()
    request.raw.off('close', onClose)
    reply.raw.off('close', onClose)
    if (!settled) {
      await releaseReservation(reservation.reservationId).catch(() => {})
    }
  }
}

async function handleVideoCreateRoute(input: {
  request: FastifyRequest
  reply: FastifyReply
  preferredUpstreamPath: 'videos' | 'videos/generations'
}) {
  const { request, reply, preferredUpstreamPath } = input
  const started = Date.now()
  const auth = await authenticateApiKey(request)
  if (isAuthFailure(auth)) {
    return sendOpenAiError(reply, auth.status, auth.error, auth.status === 402 ? 'billing_error' : 'authentication_error')
  }

  const contentType = String(request.headers['content-type'] ?? '').trim()
  const isMultipart = contentType.toLowerCase().startsWith('multipart/form-data') && Buffer.isBuffer(request.body)
  const jsonBody = !isMultipart && request.body && typeof request.body === 'object' && !Array.isArray(request.body) && !Buffer.isBuffer(request.body)
    ? (request.body as Record<string, unknown>)
    : null

  if (!isMultipart && !jsonBody) {
    return sendOpenAiError(reply, 400, 'Invalid request body, expected JSON or multipart/form-data', 'invalid_request_error')
  }

  const requestedModel = isMultipart
    ? (parseMultipartField(request.body as Buffer, contentType, 'model') || 'veo-3.1')
    : (typeof jsonBody?.model === 'string' && jsonBody.model.trim() ? jsonBody.model.trim() : 'veo-3.1')

  const prompt = isMultipart
    ? parseMultipartField(request.body as Buffer, contentType, 'prompt')
    : (typeof jsonBody?.prompt === 'string' ? jsonBody.prompt.trim() : '')

  if (!prompt) {
    return sendOpenAiError(reply, 400, 'prompt is required', 'invalid_request_error')
  }

  const rawSeconds = isMultipart
    ? Number(parseMultipartField(request.body as Buffer, contentType, 'seconds') ?? 5)
    : Number(jsonBody?.seconds ?? jsonBody?.duration ?? 5)
  const seconds = Number.isFinite(rawSeconds) && rawSeconds >= 1 ? Math.min(60, Math.ceil(rawSeconds)) : 5

  let model = await resolveModel(requestedModel)
  if (!model) {
    if (resolveModelModality(null, requestedModel) === 'video') {
      model = buildBuiltinFallbackModel(requestedModel, 'Video')
    } else {
      return sendOpenAiError(reply, 404, `Model '${requestedModel}' not found`, 'not_found_error')
    }
  }
  if (model.status !== 'active') {
    return sendOpenAiError(reply, 404, `Model '${requestedModel}' not found`, 'not_found_error')
  }
  if (resolveModelModality(model.provider, model.id) !== 'video') {
    return sendOpenAiError(
      reply,
      400,
      `Model '${requestedModel}' is not a video generation model. Use veo-3.1, sora-2, kling-2.1, or grok-imagine-video.`,
      'invalid_request_error',
    )
  }

  const freeModel = model.provider.trim().toLowerCase() === 'free'
  const limited = await enforceGatewayRateLimit(
    request,
    reply,
    auth,
    (s, m, t) => sendOpenAiError(reply, s, m, t),
    { keyLimit: RL.gatewayKey.limit, keyWindowMs: RL.gatewayKey.windowMs, scope: 'v1', isPaidModel: !freeModel },
  )
  if (limited) return limited

  const ineligible = await checkPaidOrFreeEligibility(auth, freeModel, reply)
  if (ineligible) return ineligible

  const targets = await selectProviderTargets('apinex')
  if (targets.length === 0) {
    return sendOpenAiError(reply, 503, 'Service temporarily unavailable', 'api_error')
  }

  const unitCostTokens = freeModel ? 0 : computeMultimodalUnitTokens(model, 25_000, seconds)
  const abortController = new AbortController()
  const onClose = () => {
    if (!reply.raw.writableEnded) abortController.abort()
  }
  request.raw.on('close', onClose)
  reply.raw.on('close', onClose)

  const reservation = await tryReserveTokens({
    userId: auth.user.id,
    apiKeyId: auth.key.id,
    amount: unitCostTokens,
    modelId: model.id,
    path: `/v1/${preferredUpstreamPath}`,
    allowRestrictedCredits: true,
    signal: abortController.signal,
    freeModel,
    estimatedFreeTokens: freeModel ? seconds * 5000 : undefined,
  })
  if (!reservation.ok) {
    request.raw.off('close', onClose)
    reply.raw.off('close', onClose)
    return sendOpenAiError(reply, reservation.status, reservation.error, 'billing_error')
  }

  let settled = false
  let slotAcquired = false
  try {
    const dispatch = await acquireDispatchSlot(auth.user.id, { priority: !freeModel, signal: abortController.signal })
    if (dispatch.timedOut) {
      await releaseReservation(reservation.reservationId)
      settled = true
      return sendOpenAiError(reply, 429, 'Model is busy. Please retry shortly.', 'rate_limit_error')
    }
    slotAcquired = true

    const baseUrls = await baseUrlsForUpstream('apinex')
    const upstreamModelId = (model.upstream_id?.trim() || model.id).trim()
    let lastStatus = 502
    let lastError = 'Upstream video request failed'
    const candidatePaths: Array<'videos' | 'videos/generations'> =
      preferredUpstreamPath === 'videos/generations'
        ? ['videos/generations', 'videos']
        : ['videos', 'videos/generations']

    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i]!
      const baseUrl = baseUrls[i % baseUrls.length] ?? (await getApinexBaseUrl())
      for (const candidatePath of candidatePaths) {
        try {
          const upstream = await rawUpstreamRequest({
            url: `${baseUrl}/${candidatePath}`,
            method: 'POST',
            providerSecret: target.secret,
            body: isMultipart
              ? (request.body as Buffer)
              : JSON.stringify({ ...jsonBody, model: upstreamModelId }),
            contentType: isMultipart ? contentType : 'application/json',
            accept: 'application/json',
            dispatcher: dispatcherForProxyIndex(target.proxyIndex ?? null),
            signal: abortController.signal,
          })

          if (upstream.status === 404 || upstream.status === 405) {
            lastStatus = upstream.status
            lastError = `Endpoint /v1/${candidatePath} not found on upstream`
            continue
          }

          if (!upstream.ok) {
            const errJson = (await upstream.json().catch(() => ({}))) as Record<string, unknown>
            lastStatus = upstream.status
            lastError = extractErrorMessage(errJson, upstream.status)
            if (upstream.status === 401 || upstream.status === 402 || upstream.status === 403) {
              await markProviderSecretFailed(target.secret, lastError, upstream.status)
              break
            }
            if (isUpstreamTransient(upstream.status, lastError) && i < targets.length - 1) break
            await recordUsage({
              userId: auth.user.id,
              apiKeyId: auth.key.id,
              modelId: model.id,
              provider: model.provider,
              inputTokens: 0,
              outputTokens: 0,
              costTokens: 0,
              latencyMs: Date.now() - started,
              status: 'error',
              reservationId: reservation.reservationId,
            })
            settled = true
            return sendOpenAiError(reply, upstream.status, clientSafeUpstreamError(upstream.status, lastError), 'api_error')
          }

          const data = (await upstream.json()) as Record<string, unknown>
          stripUpstreamVendorFields(data)

          await recordUsage({
            userId: auth.user.id,
            apiKeyId: auth.key.id,
            modelId: model.id,
            provider: model.provider,
            inputTokens: Math.max(100, prompt.length),
            outputTokens: seconds * 1000,
            costTokens: unitCostTokens,
            allowanceWeight: freeModel ? 1 : 0,
            latencyMs: Date.now() - started,
            status: 'ok',
            reservationId: reservation.reservationId,
          })
          settled = true
          return {
            object: 'video',
            ...data,
            model: requestedModel,
          }
        } catch (reason) {
          lastStatus = 502
          lastError = upstreamFailureMessage(reason, jsonBody ?? {}, i < targets.length - 1, 'apinex')
        }
      }
    }

    await recordUsage({
      userId: auth.user.id,
      apiKeyId: auth.key.id,
      modelId: model.id,
      provider: model.provider,
      inputTokens: 0,
      outputTokens: 0,
      costTokens: 0,
      latencyMs: Date.now() - started,
      status: 'error',
      reservationId: reservation.reservationId,
    })
    settled = true
    const finalStatus = lastStatus === 401 || lastStatus === 402 || lastStatus === 403 ? 503 : lastStatus
    return sendOpenAiError(reply, finalStatus, clientSafeUpstreamError(finalStatus, lastError), 'api_error')
  } finally {
    if (slotAcquired) releaseDispatchSlot()
    request.raw.off('close', onClose)
    reply.raw.off('close', onClose)
    if (!settled) {
      await releaseReservation(reservation.reservationId).catch(() => {})
    }
  }
}

async function handleVideoStatusOrContent(input: {
  request: FastifyRequest
  reply: FastifyReply
  videoId: string
  contentOnly: boolean
}) {
  const { request, reply, videoId, contentOnly } = input
  if (!SAFE_VIDEO_ID_RE.test(videoId)) {
    return sendOpenAiError(reply, 400, 'Invalid videoId parameter', 'invalid_request_error')
  }

  const auth = await authenticateApiKey(request)
  if (isAuthFailure(auth)) {
    return sendOpenAiError(reply, auth.status, auth.error, auth.status === 402 ? 'billing_error' : 'authentication_error')
  }

  const limited = await enforceGatewayRateLimit(
    request,
    reply,
    auth,
    (s, m, t) => sendOpenAiError(reply, s, m, t),
    { keyLimit: RL.modelsKey.limit, keyWindowMs: RL.modelsKey.windowMs, scope: 'v1-videos-poll' },
  )
  if (limited) return limited

  const targets = await selectProviderTargets('apinex')
  if (targets.length === 0) {
    return sendOpenAiError(reply, 503, 'Service temporarily unavailable', 'api_error')
  }

  const baseUrls = await baseUrlsForUpstream('apinex')
  const encodedId = encodeURIComponent(videoId)
  const suffix = contentOnly ? `videos/${encodedId}/content` : `videos/${encodedId}`
  let lastStatus = 502
  let lastError = 'Failed to fetch video status'

  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i]!
    const baseUrl = baseUrls[i % baseUrls.length] ?? (await getApinexBaseUrl())
    try {
      const upstream = await rawUpstreamRequest({
        url: `${baseUrl}/${suffix}`,
        method: 'GET',
        providerSecret: target.secret,
        accept: contentOnly ? 'video/mp4,application/octet-stream,*/*' : 'application/json',
        dispatcher: dispatcherForProxyIndex(target.proxyIndex ?? null),
      })

      if (!upstream.ok) {
        const errJson = (await upstream.json().catch(() => ({}))) as Record<string, unknown>
        lastStatus = upstream.status
        lastError = extractErrorMessage(errJson, upstream.status)
        if (upstream.status === 401 || upstream.status === 402 || upstream.status === 403) {
          await markProviderSecretFailed(target.secret, lastError, upstream.status)
          continue
        }
        if (isUpstreamTransient(upstream.status, lastError) && i < targets.length - 1) continue
        break
      }

      if (contentOnly) {
        const buf = Buffer.from(await upstream.arrayBuffer())
        const respCt = upstream.headers.get('content-type') || 'video/mp4'
        reply.header('Content-Type', respCt)
        return reply.send(buf)
      }

      const data = (await upstream.json()) as Record<string, unknown>
      stripUpstreamVendorFields(data)
      return data
    } catch (reason) {
      lastStatus = 502
      lastError = sanitizeErrorMessage(reason instanceof Error ? reason.message : 'Upstream connection failed')
    }
  }

  const finalStatus = lastStatus === 401 || lastStatus === 402 || lastStatus === 403 ? 503 : lastStatus
  return sendOpenAiError(reply, finalStatus, clientSafeUpstreamError(finalStatus, lastError), 'api_error')
}

async function handleVoiceSttRoute(input: {
  request: FastifyRequest
  reply: FastifyReply
  preferredUpstreamPath: 'tools/voice/stt' | 'audio/transcriptions' | 'audio/translations'
}) {
  const { request, reply, preferredUpstreamPath } = input
  const started = Date.now()
  const auth = await authenticateApiKey(request)
  if (isAuthFailure(auth)) {
    return sendOpenAiError(reply, auth.status, auth.error, auth.status === 402 ? 'billing_error' : 'authentication_error')
  }

  const contentType = String(request.headers['content-type'] ?? '').trim()
  const lowerCt = contentType.toLowerCase()
  const isBuffer = Buffer.isBuffer(request.body)
  const isMultipart = isBuffer && lowerCt.startsWith('multipart/form-data')
  const isRawAudio = isBuffer && !isMultipart
  const jsonBody = !isBuffer && request.body && typeof request.body === 'object' && !Array.isArray(request.body)
    ? (request.body as Record<string, unknown>)
    : null

  if (!isMultipart && !isRawAudio && !jsonBody) {
    return sendOpenAiError(
      reply,
      400,
      'Expected JSON { url }, raw audio binary body, or multipart/form-data file upload',
      'invalid_request_error',
    )
  }

  if (jsonBody) {
    const audioUrl = typeof jsonBody.url === 'string' ? jsonBody.url.trim() : ''
    if (!audioUrl) {
      return sendOpenAiError(reply, 400, 'url is required when sending JSON to /v1/tools/voice/stt', 'invalid_request_error')
    }
    try {
      await assertSafeUpstreamUrlAsync(audioUrl)
    } catch {
      return sendOpenAiError(
        reply,
        400,
        'Audio URL is invalid or points to a private/internal network address',
        'invalid_request_error',
      )
    }
  } else if (isRawAudio && (request.body as Buffer).length === 0) {
    return sendOpenAiError(reply, 400, 'Audio request body is empty', 'invalid_request_error')
  }

  const defaultSttModel = preferredUpstreamPath.startsWith('audio/') ? 'whisper-1' : 'nova-3'
  const requestedModel =
    (isMultipart ? parseMultipartField(request.body as Buffer, contentType, 'model') : null) ||
    getQueryParam(request, 'model') ||
    (typeof jsonBody?.model === 'string' && jsonBody.model.trim() ? jsonBody.model.trim() : '') ||
    defaultSttModel

  let model = await resolveModel(requestedModel)
  if (!model) {
    if (resolveModelModality(null, requestedModel) === 'voice') {
      model = buildBuiltinFallbackModel(requestedModel, 'Voice')
    } else {
      return sendOpenAiError(reply, 404, `Model '${requestedModel}' not found`, 'not_found_error')
    }
  }
  if (model.status !== 'active') {
    return sendOpenAiError(reply, 404, `Model '${requestedModel}' not found`, 'not_found_error')
  }
  if (resolveModelModality(model.provider, model.id) !== 'voice' || isVoiceTtsModelId(model.id)) {
    return sendOpenAiError(
      reply,
      400,
      `Model '${requestedModel}' is not a speech-to-text model. Use nova-3 or whisper-1.`,
      'invalid_request_error',
    )
  }

  const freeModel = model.provider.trim().toLowerCase() === 'free'
  const limited = await enforceGatewayRateLimit(
    request,
    reply,
    auth,
    (s, m, t) => sendOpenAiError(reply, s, m, t),
    { keyLimit: RL.gatewayKey.limit, keyWindowMs: RL.gatewayKey.windowMs, scope: 'v1', isPaidModel: !freeModel },
  )
  if (limited) return limited

  const ineligible = await checkPaidOrFreeEligibility(auth, freeModel, reply)
  if (ineligible) return ineligible

  const targets = await selectProviderTargets('apinex')
  if (targets.length === 0) {
    return sendOpenAiError(reply, 503, 'Service temporarily unavailable', 'api_error')
  }

  const audioBytes = isBuffer ? (request.body as Buffer).length : 0
  const estSeconds = Math.max(1, audioBytes > 0 ? Math.ceil(audioBytes / 16_000) : 10)
  const reserveTokens = freeModel ? 0 : estSeconds * VOICE_BILLING_SPEC.sttTokensPerSecond

  const abortController = new AbortController()
  const onClose = () => {
    if (!reply.raw.writableEnded) abortController.abort()
  }
  request.raw.on('close', onClose)
  reply.raw.on('close', onClose)

  const reservation = await tryReserveTokens({
    userId: auth.user.id,
    apiKeyId: auth.key.id,
    amount: reserveTokens,
    modelId: model.id,
    path: `/v1/${preferredUpstreamPath}`,
    allowRestrictedCredits: true,
    signal: abortController.signal,
    freeModel,
    estimatedFreeTokens: freeModel ? estSeconds * VOICE_BILLING_SPEC.sttTokensPerSecond : undefined,
  })
  if (!reservation.ok) {
    request.raw.off('close', onClose)
    reply.raw.off('close', onClose)
    return sendOpenAiError(reply, reservation.status, reservation.error, 'billing_error')
  }

  let settled = false
  let slotAcquired = false
  try {
    const dispatch = await acquireDispatchSlot(auth.user.id, { priority: !freeModel, signal: abortController.signal })
    if (dispatch.timedOut) {
      await releaseReservation(reservation.reservationId)
      settled = true
      return sendOpenAiError(reply, 429, 'Model is busy. Please retry shortly.', 'rate_limit_error')
    }
    slotAcquired = true

    const baseUrls = await baseUrlsForUpstream('apinex')
    const upstreamModelId = (model.upstream_id?.trim() || model.id).trim()
    const queryStr = request.url.includes('?') ? request.url.slice(request.url.indexOf('?')) : ''
    const candidatePaths =
      preferredUpstreamPath === 'tools/voice/stt'
        ? ['tools/voice/stt']
        : [preferredUpstreamPath, 'tools/voice/stt']

    let lastStatus = 502
    let lastError = 'Upstream voice STT request failed'

    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i]!
      const baseUrl = baseUrls[i % baseUrls.length] ?? (await getApinexBaseUrl())
      for (const candidatePath of candidatePaths) {
        try {
          const upstream = await rawUpstreamRequest({
            url: `${baseUrl}/${candidatePath}${queryStr}`,
            method: 'POST',
            providerSecret: target.secret,
            body: isBuffer
              ? (request.body as Buffer)
              : JSON.stringify({ ...jsonBody, model: upstreamModelId }),
            contentType: isBuffer ? contentType : 'application/json',
            accept: 'application/json',
            dispatcher: dispatcherForProxyIndex(target.proxyIndex ?? null),
            signal: abortController.signal,
          })

          if ((upstream.status === 404 || upstream.status === 405) && candidatePath !== 'tools/voice/stt') {
            lastStatus = upstream.status
            continue
          }

          if (!upstream.ok) {
            const errJson = (await upstream.json().catch(() => ({}))) as Record<string, unknown>
            lastStatus = upstream.status
            lastError = extractErrorMessage(errJson, upstream.status)
            if (upstream.status === 401 || upstream.status === 402 || upstream.status === 403) {
              await markProviderSecretFailed(target.secret, lastError, upstream.status)
              break
            }
            if (isUpstreamTransient(upstream.status, lastError) && i < targets.length - 1) break
            await recordUsage({
              userId: auth.user.id,
              apiKeyId: auth.key.id,
              modelId: model.id,
              provider: model.provider,
              inputTokens: 0,
              outputTokens: 0,
              costTokens: 0,
              latencyMs: Date.now() - started,
              status: 'error',
              reservationId: reservation.reservationId,
            })
            settled = true
            return sendOpenAiError(reply, upstream.status, clientSafeUpstreamError(upstream.status, lastError), 'api_error')
          }

          const rawText = await upstream.text()
          let data: Record<string, unknown>
          try {
            data = JSON.parse(rawText) as Record<string, unknown>
          } catch {
            data = { text: rawText }
          }
          stripUpstreamVendorFields(data)

          const seconds = parseSttDurationSeconds(data, audioBytes)
          const billedTokens = freeModel ? 0 : seconds * VOICE_BILLING_SPEC.sttTokensPerSecond
          const transcriptText =
            typeof data.text === 'string'
              ? data.text
              : typeof data.transcript === 'string'
                ? data.transcript
                : ''

          await recordUsage({
            userId: auth.user.id,
            apiKeyId: auth.key.id,
            modelId: model.id,
            provider: model.provider,
            inputTokens: seconds * VOICE_BILLING_SPEC.sttTokensPerSecond,
            outputTokens: Math.max(1, Math.ceil(transcriptText.length / 4)),
            costTokens: billedTokens,
            allowanceWeight: freeModel ? 1 : 0,
            latencyMs: Date.now() - started,
            status: 'ok',
            reservationId: reservation.reservationId,
          })
          settled = true

          return {
            ...data,
            model: requestedModel,
            ...(preferredUpstreamPath.startsWith('audio/') && !('text' in data) && typeof data.transcript === 'string'
              ? { text: data.transcript }
              : {}),
            usage: {
              seconds,
              tokens_per_second: VOICE_BILLING_SPEC.sttTokensPerSecond,
              total_tokens: billedTokens,
            },
          }
        } catch (reason) {
          lastStatus = 502
          lastError = upstreamFailureMessage(reason, jsonBody ?? {}, i < targets.length - 1, 'apinex')
        }
      }
    }

    await recordUsage({
      userId: auth.user.id,
      apiKeyId: auth.key.id,
      modelId: model.id,
      provider: model.provider,
      inputTokens: 0,
      outputTokens: 0,
      costTokens: 0,
      latencyMs: Date.now() - started,
      status: 'error',
      reservationId: reservation.reservationId,
    })
    settled = true
    const finalStatus = lastStatus === 401 || lastStatus === 402 || lastStatus === 403 ? 503 : lastStatus
    return sendOpenAiError(reply, finalStatus, clientSafeUpstreamError(finalStatus, lastError), 'api_error')
  } finally {
    if (slotAcquired) releaseDispatchSlot()
    request.raw.off('close', onClose)
    reply.raw.off('close', onClose)
    if (!settled) {
      await releaseReservation(reservation.reservationId).catch(() => {})
    }
  }
}

async function handleVoiceTtsRoute(input: {
  request: FastifyRequest
  reply: FastifyReply
  preferredUpstreamPath: 'tools/voice/tts' | 'audio/speech'
}) {
  const { request, reply, preferredUpstreamPath } = input
  const started = Date.now()
  const auth = await authenticateApiKey(request)
  if (isAuthFailure(auth)) {
    return sendOpenAiError(reply, auth.status, auth.error, auth.status === 402 ? 'billing_error' : 'authentication_error')
  }

  const body = (request.body ?? {}) as Record<string, unknown>
  if (!body || typeof body !== 'object' || Array.isArray(body) || Buffer.isBuffer(body)) {
    return sendOpenAiError(reply, 400, 'Invalid request body, expected a JSON object', 'invalid_request_error')
  }

  const text = String(body.text ?? body.input ?? '').trim()
  if (!text) {
    return sendOpenAiError(reply, 400, 'text (or input) is required', 'invalid_request_error')
  }
  if (text.length > TTS_MAX_TEXT_LENGTH) {
    return sendOpenAiError(
      reply,
      400,
      `text exceeds maximum length of ${TTS_MAX_TEXT_LENGTH} characters`,
      'invalid_request_error',
    )
  }

  const defaultTtsModel = preferredUpstreamPath === 'audio/speech' ? 'tts-1' : 'aura-2-thalia-en'
  const requestedModel =
    typeof body.model === 'string' && body.model.trim() ? body.model.trim() : defaultTtsModel

  let model = await resolveModel(requestedModel)
  if (!model) {
    if (resolveModelModality(null, requestedModel) === 'voice') {
      model = buildBuiltinFallbackModel(requestedModel, 'Voice')
    } else {
      return sendOpenAiError(reply, 404, `Model '${requestedModel}' not found`, 'not_found_error')
    }
  }
  if (model.status !== 'active') {
    return sendOpenAiError(reply, 404, `Model '${requestedModel}' not found`, 'not_found_error')
  }
  if (resolveModelModality(model.provider, model.id) !== 'voice' || isVoiceSttModelId(model.id)) {
    return sendOpenAiError(
      reply,
      400,
      `Model '${requestedModel}' is not a text-to-speech model. Use aura-2-thalia-en, aura-2-andromeda-en, aura-2-estrella-es, or tts-1.`,
      'invalid_request_error',
    )
  }

  const freeModel = model.provider.trim().toLowerCase() === 'free'
  const limited = await enforceGatewayRateLimit(
    request,
    reply,
    auth,
    (s, m, t) => sendOpenAiError(reply, s, m, t),
    { keyLimit: RL.gatewayKey.limit, keyWindowMs: RL.gatewayKey.windowMs, scope: 'v1', isPaidModel: !freeModel },
  )
  if (limited) return limited

  const ineligible = await checkPaidOrFreeEligibility(auth, freeModel, reply)
  if (ineligible) return ineligible

  const targets = await selectProviderTargets('apinex')
  if (targets.length === 0) {
    return sendOpenAiError(reply, 503, 'Service temporarily unavailable', 'api_error')
  }

  const billedTokens = freeModel ? 0 : text.length * VOICE_BILLING_SPEC.ttsTokensPerChar
  const rawFormat = String(body.response_format ?? '').trim().toLowerCase()
  const wantsBinaryAudio =
    preferredUpstreamPath === 'audio/speech' ? rawFormat !== 'json' : rawFormat === 'audio'

  const encoding =
    typeof body.encoding === 'string' && body.encoding.trim()
      ? body.encoding.trim()
      : rawFormat && rawFormat !== 'json' && rawFormat !== 'audio'
        ? rawFormat
        : 'mp3'
  const { format, contentType } = audioContentTypeFor(
    encoding,
    typeof body.container === 'string' ? body.container : undefined,
  )

  const abortController = new AbortController()
  const onClose = () => {
    if (!reply.raw.writableEnded) abortController.abort()
  }
  request.raw.on('close', onClose)
  reply.raw.on('close', onClose)

  const reservation = await tryReserveTokens({
    userId: auth.user.id,
    apiKeyId: auth.key.id,
    amount: billedTokens,
    modelId: model.id,
    path: `/v1/${preferredUpstreamPath}`,
    allowRestrictedCredits: true,
    signal: abortController.signal,
    freeModel,
    estimatedFreeTokens: freeModel ? text.length * VOICE_BILLING_SPEC.ttsTokensPerChar : undefined,
  })
  if (!reservation.ok) {
    request.raw.off('close', onClose)
    reply.raw.off('close', onClose)
    return sendOpenAiError(reply, reservation.status, reservation.error, 'billing_error')
  }

  let settled = false
  let slotAcquired = false
  try {
    const dispatch = await acquireDispatchSlot(auth.user.id, { priority: !freeModel, signal: abortController.signal })
    if (dispatch.timedOut) {
      await releaseReservation(reservation.reservationId)
      settled = true
      return sendOpenAiError(reply, 429, 'Model is busy. Please retry shortly.', 'rate_limit_error')
    }
    slotAcquired = true

    const baseUrls = await baseUrlsForUpstream('apinex')
    const upstreamModelId = (model.upstream_id?.trim() || model.id).trim()
    const candidatePaths: Array<'tools/voice/tts' | 'audio/speech'> =
      preferredUpstreamPath === 'audio/speech' ? ['audio/speech', 'tools/voice/tts'] : ['tools/voice/tts']

    let lastStatus = 502
    let lastError = 'Upstream voice TTS request failed'

    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i]!
      const baseUrl = baseUrls[i % baseUrls.length] ?? (await getApinexBaseUrl())
      for (const candidatePath of candidatePaths) {
        const upstreamPayload =
          candidatePath === 'tools/voice/tts'
            ? {
                text,
                model: upstreamModelId,
                encoding,
                ...(body.container ? { container: body.container } : {}),
                ...(body.sample_rate ? { sample_rate: body.sample_rate } : {}),
                ...(body.bit_rate ? { bit_rate: body.bit_rate } : {}),
                response_format: wantsBinaryAudio ? 'audio' : 'json',
              }
            : {
                ...body,
                input: text,
                model: upstreamModelId,
              }

        try {
          const upstream = await rawUpstreamRequest({
            url: `${baseUrl}/${candidatePath}`,
            method: 'POST',
            providerSecret: target.secret,
            body: JSON.stringify(upstreamPayload),
            contentType: 'application/json',
            accept: wantsBinaryAudio ? 'audio/mpeg,audio/*,application/json' : 'application/json',
            dispatcher: dispatcherForProxyIndex(target.proxyIndex ?? null),
            signal: abortController.signal,
          })

          if ((upstream.status === 404 || upstream.status === 405) && candidatePath !== 'tools/voice/tts') {
            lastStatus = upstream.status
            continue
          }

          if (!upstream.ok) {
            const errJson = (await upstream.json().catch(() => ({}))) as Record<string, unknown>
            lastStatus = upstream.status
            lastError = extractErrorMessage(errJson, upstream.status)
            if (upstream.status === 401 || upstream.status === 402 || upstream.status === 403) {
              await markProviderSecretFailed(target.secret, lastError, upstream.status)
              break
            }
            if (isUpstreamTransient(upstream.status, lastError) && i < targets.length - 1) break
            await recordUsage({
              userId: auth.user.id,
              apiKeyId: auth.key.id,
              modelId: model.id,
              provider: model.provider,
              inputTokens: 0,
              outputTokens: 0,
              costTokens: 0,
              latencyMs: Date.now() - started,
              status: 'error',
              reservationId: reservation.reservationId,
            })
            settled = true
            return sendOpenAiError(reply, upstream.status, clientSafeUpstreamError(upstream.status, lastError), 'api_error')
          }

          const respCt = (upstream.headers.get('content-type') || '').toLowerCase()
          const isUpstreamJson = respCt.includes('application/json')

          let audioBuffer: Buffer | null = null
          let jsonData: Record<string, unknown> | null = null

          if (isUpstreamJson) {
            jsonData = (await upstream.json()) as Record<string, unknown>
            stripUpstreamVendorFields(jsonData)
            if (typeof jsonData.audio_base64 === 'string' && jsonData.audio_base64) {
              audioBuffer = Buffer.from(jsonData.audio_base64, 'base64')
            }
          } else {
            audioBuffer = Buffer.from(await upstream.arrayBuffer())
          }

          await recordUsage({
            userId: auth.user.id,
            apiKeyId: auth.key.id,
            modelId: model.id,
            provider: model.provider,
            inputTokens: text.length * VOICE_BILLING_SPEC.ttsTokensPerChar,
            outputTokens: Math.max(1, Math.ceil((audioBuffer?.length ?? 1024) / 64)),
            costTokens: billedTokens,
            allowanceWeight: freeModel ? 1 : 0,
            latencyMs: Date.now() - started,
            status: 'ok',
            reservationId: reservation.reservationId,
          })
          settled = true

          if (wantsBinaryAudio && audioBuffer) {
            reply.header('Content-Type', isUpstreamJson ? contentType : respCt || contentType)
            return reply.send(audioBuffer)
          }

          if (jsonData) {
            return {
              object: 'audio',
              format: jsonData.format ?? format,
              content_type: jsonData.content_type ?? contentType,
              audio_base64: jsonData.audio_base64 ?? (audioBuffer ? audioBuffer.toString('base64') : ''),
              model: requestedModel,
              usage: {
                characters: text.length,
                tokens_per_char: VOICE_BILLING_SPEC.ttsTokensPerChar,
                total_tokens: billedTokens,
              },
            }
          }

          return {
            object: 'audio',
            format,
            content_type: respCt || contentType,
            audio_base64: audioBuffer ? audioBuffer.toString('base64') : '',
            model: requestedModel,
            usage: {
              characters: text.length,
              tokens_per_char: VOICE_BILLING_SPEC.ttsTokensPerChar,
              total_tokens: billedTokens,
            },
          }
        } catch (reason) {
          lastStatus = 502
          lastError = upstreamFailureMessage(reason, body, i < targets.length - 1, 'apinex')
        }
      }
    }

    await recordUsage({
      userId: auth.user.id,
      apiKeyId: auth.key.id,
      modelId: model.id,
      provider: model.provider,
      inputTokens: 0,
      outputTokens: 0,
      costTokens: 0,
      latencyMs: Date.now() - started,
      status: 'error',
      reservationId: reservation.reservationId,
    })
    settled = true
    const finalStatus = lastStatus === 401 || lastStatus === 402 || lastStatus === 403 ? 503 : lastStatus
    return sendOpenAiError(reply, finalStatus, clientSafeUpstreamError(finalStatus, lastError), 'api_error')
  } finally {
    if (slotAcquired) releaseDispatchSlot()
    request.raw.off('close', onClose)
    reply.raw.off('close', onClose)
    if (!settled) {
      await releaseReservation(reservation.reservationId).catch(() => {})
    }
  }
}

export async function registerMultimodalGatewayRoutes(app: FastifyInstance) {
  app.get('/v1/tools', async (request, reply) => {
    const auth = await authenticateApiKey(request)
    if (isAuthFailure(auth)) {
      return sendOpenAiError(reply, auth.status, auth.error, 'authentication_error')
    }

    const limited = await enforceGatewayRateLimit(
      request,
      reply,
      auth,
      (status, message, type) => sendOpenAiError(reply, status, message, type),
      { keyLimit: RL.modelsKey.limit, keyWindowMs: RL.modelsKey.windowMs, scope: 'v1-tools' },
    )
    if (limited) return limited

    const data = await listActiveToolsCatalog()
    return {
      object: 'list',
      data,
    }
  })

  // Image Generation, Editing & Variations (APInex + OpenAI paths)
  app.post('/v1/images/generations', MULTIMODAL_ROUTE_OPTIONS, async (request, reply) =>
    handleImageRoute({ request, reply, upstreamSuffix: 'images/generations' }),
  )
  app.post('/v1/images/edits', MULTIMODAL_ROUTE_OPTIONS, async (request, reply) =>
    handleImageRoute({ request, reply, upstreamSuffix: 'images/edits' }),
  )
  app.post('/v1/images/variations', MULTIMODAL_ROUTE_OPTIONS, async (request, reply) =>
    handleImageRoute({ request, reply, upstreamSuffix: 'images/variations' }),
  )

  // Video Generation, Status Polling & Content Download (APInex + OpenAI paths)
  app.post('/v1/videos', MULTIMODAL_ROUTE_OPTIONS, async (request, reply) =>
    handleVideoCreateRoute({ request, reply, preferredUpstreamPath: 'videos' }),
  )
  app.post('/v1/videos/generations', MULTIMODAL_ROUTE_OPTIONS, async (request, reply) =>
    handleVideoCreateRoute({ request, reply, preferredUpstreamPath: 'videos/generations' }),
  )
  app.get<{ Params: { videoId: string } }>('/v1/videos/:videoId', async (request, reply) =>
    handleVideoStatusOrContent({
      request,
      reply,
      videoId: request.params.videoId,
      contentOnly: false,
    }),
  )
  app.get<{ Params: { videoId: string } }>('/v1/videos/:videoId/content', async (request, reply) =>
    handleVideoStatusOrContent({
      request,
      reply,
      videoId: request.params.videoId,
      contentOnly: true,
    }),
  )

  // Voice STT (APInex + OpenAI audio paths)
  app.post('/v1/tools/voice/stt', MULTIMODAL_ROUTE_OPTIONS, async (request, reply) =>
    handleVoiceSttRoute({ request, reply, preferredUpstreamPath: 'tools/voice/stt' }),
  )
  app.post('/v1/audio/transcriptions', MULTIMODAL_ROUTE_OPTIONS, async (request, reply) =>
    handleVoiceSttRoute({ request, reply, preferredUpstreamPath: 'audio/transcriptions' }),
  )
  app.post('/v1/audio/translations', MULTIMODAL_ROUTE_OPTIONS, async (request, reply) =>
    handleVoiceSttRoute({ request, reply, preferredUpstreamPath: 'audio/translations' }),
  )

  // Voice TTS (APInex + OpenAI speech path)
  app.post('/v1/tools/voice/tts', MULTIMODAL_ROUTE_OPTIONS, async (request, reply) =>
    handleVoiceTtsRoute({ request, reply, preferredUpstreamPath: 'tools/voice/tts' }),
  )
  app.post('/v1/audio/speech', MULTIMODAL_ROUTE_OPTIONS, async (request, reply) =>
    handleVoiceTtsRoute({ request, reply, preferredUpstreamPath: 'audio/speech' }),
  )
}
