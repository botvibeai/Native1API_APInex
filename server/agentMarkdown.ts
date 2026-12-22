import { db } from './db.js'
import { buildModelUptime } from './modelUptime.js'
import { isDecisionCatalogModelId } from './providerKeys.js'
import { getSubscriptionSettings } from './subscriptions.js'
import { publicRpmPlans } from './rpmPlans.js'
import { formatTokenCount } from '../shared/billing.js'
import { publicBrand } from '../shared/brand.js'
import { VOICE_BILLING_SPEC, primaryEndpointForModel, resolveModelModality } from '../shared/modalities.js'
import { normalizeProviderName } from '../shared/providers.js'
import { resolveRouteSeo } from '../shared/seoRoutes.js'

export const CONTENT_SIGNAL_HEADER = 'search=yes, ai-input=yes, ai-train=no, use=reference'

const PUBLIC_MARKDOWN_ROUTES = new Set([
  '/',
  '/pricing',
  '/models',
  '/for-ai',
  '/docs',
  '/docs/auth',
  '/docs/balance',
  '/docs/subscription',
  '/docs/rpm',
  '/docs/errors',
  '/docs/models',
  '/docs/models/chat',
  '/docs/models/responses',
  '/docs/models/messages',
  '/docs/models/decisions',
  '/docs/models/images',
  '/docs/models/videos',
  '/docs/models/voice',
  '/docs/tools/voice',
  '/docs/models/connect',
  '/developers',
  '/developers/auth',
  '/developers/balance',
  '/developers/subscription',
  '/developers/rpm',
  '/developers/errors',
  '/developers/models',
  '/developers/models/chat',
  '/developers/models/responses',
  '/developers/models/messages',
  '/developers/models/decisions',
  '/developers/models/images',
  '/developers/models/videos',
  '/developers/models/voice',
  '/developers/tools/voice',
  '/developers/models/connect',
  '/status',
  '/terms',
  '/privacy',
  '/login',
  '/register',
])

export function normalizeMarkdownRequestPath(rawUrl: string): string {
  const clean = (rawUrl || '/').split('?')[0].split('#')[0].trim() || '/'
  const noTrail = clean.length > 1 && clean.endsWith('/') ? clean.slice(0, -1) : clean
  if (noTrail.endsWith('.md')) {
    const stripped = noTrail.slice(0, -3) || '/'
    return stripped === '/index' ? '/' : stripped
  }
  return noTrail
}

function normalizePathname(rawUrl: string): string {
  return normalizeMarkdownRequestPath(rawUrl)
}

export function isPublicMarkdownRoute(rawUrl: string): boolean {
  return PUBLIC_MARKDOWN_ROUTES.has(normalizePathname(rawUrl))
}

/**
 * RFC 9110 Accept-header preference check.
 * Returns true only when text/markdown is explicitly requested with positive quality
 * and preferred over (or tied with) text/html. Wildcards default to HTML.
 */
export function prefersMarkdown(acceptHeader: string | string[] | undefined): boolean {
  if (!acceptHeader) return false
  const raw = Array.isArray(acceptHeader) ? acceptHeader.join(',') : acceptHeader
  if (!raw.trim()) return false

  let mdQ: number | null = null
  let htmlQ: number | null = null

  for (const part of raw.split(',')) {
    const segments = part.trim().split(';').map((s) => s.trim()).filter(Boolean)
    if (segments.length === 0) continue
    const mediaRange = segments[0].toLowerCase()
    let q = 1
    for (let i = 1; i < segments.length; i += 1) {
      const m = /^q=([0-9]+(?:\.[0-9]+)?)$/i.exec(segments[i])
      if (m) {
        const parsed = Number(m[1])
        if (Number.isFinite(parsed)) {
          q = Math.max(0, Math.min(1, parsed))
        }
      }
    }
    if (mediaRange === 'text/markdown') {
      mdQ = mdQ === null ? q : Math.max(mdQ, q)
    } else if (mediaRange === 'text/html' || mediaRange === 'application/xhtml+xml') {
      htmlQ = htmlQ === null ? q : Math.max(htmlQ, q)
    }
  }

  if (mdQ === null || mdQ <= 0) return false
  if (htmlQ === null) return true
  return mdQ >= htmlQ
}

export function estimateMarkdownTokens(markdown: string): number {
  const charsEstimate = Math.ceil(markdown.length / 4)
  const wordEstimate = Math.ceil((markdown.trim().split(/\s+/).filter(Boolean).length || 1) * 1.35)
  return Math.max(1, Math.round((charsEstimate + wordEstimate) / 2))
}

type CatalogModelRow = {
  id: string
  provider: string
  name: string
  context_window: string
  input_price_micros: number
  output_price_micros: number
}

async function listActiveModels(): Promise<
  Array<{
    id: string
    provider: string
    modality: string
    endpoint: string
    name: string
    contextWindow: string
    inputDollarsPer1M: number
    outputDollarsPer1M: number
    isFree: boolean
  }>
> {
  try {
    const rows = (await db
      .prepare(
        `SELECT id, provider, name, context_window,
                COALESCE(input_price_micros, 0) AS input_price_micros,
                COALESCE(output_price_micros, 0) AS output_price_micros
         FROM model_catalog
         WHERE status = 'active'
         ORDER BY COALESCE(sort_order, 0) ASC, name ASC`,
      )
      .all()) as CatalogModelRow[]

    return rows.map((row) => {
      const provider = normalizeProviderName(row.provider)
      const modality = resolveModelModality(provider, row.id)
      const endpoint = primaryEndpointForModel(provider, row.id)
      const isFree =
        row.provider.trim().toLowerCase() === 'free' || row.id.startsWith('free/')
      if (isFree) {
        return {
          id: row.id,
          provider,
          modality,
          endpoint,
          name: row.name,
          contextWindow: row.context_window,
          inputDollarsPer1M: 0,
          outputDollarsPer1M: 0,
          isFree: true,
        }
      }
      const input = Math.max(0, Number(row.input_price_micros) || 0) / 1_000_000
      const storedOut = Math.max(0, Number(row.output_price_micros) || 0) / 1_000_000
      const isDecision =
        provider === 'Jev Group' || isDecisionCatalogModelId(row.id)
      const output = storedOut > 0 ? storedOut : isDecision ? 0 : input
      return {
        id: row.id,
        provider,
        modality,
        endpoint,
        name: row.name,
        contextWindow: row.context_window,
        inputDollarsPer1M: input,
        outputDollarsPer1M: output,
        isFree: false,
      }
    })
  } catch {
    return []
  }
}

function formatUsdRate(value: number): string {
  if (value <= 0) return '$0.00 / 1M'
  if (value < 0.01) return `$${value.toFixed(4)} / 1M`
  return `$${value.toFixed(2)} / 1M`
}

function escapeCell(value: string): string {
  return value.replaceAll('|', '\\|').replace(/\s+/g, ' ').trim()
}

function wrapFrontmatter(
  title: string,
  description: string,
  canonicalUrl: string,
  body: string,
): string {
  const safeTitle = title.replaceAll('"', '\\"')
  const safeDesc = description.replaceAll('"', '\\"')
  return [
    '---',
    `title: "${safeTitle}"`,
    `description: "${safeDesc}"`,
    `canonical_url: "${canonicalUrl}"`,
    `content_signal: "${CONTENT_SIGNAL_HEADER}"`,
    '---',
    '',
    body.trim(),
    '',
  ].join('\n')
}

export async function renderRouteMarkdown(rawUrl: string): Promise<{
  markdown: string
  tokens: number
  canonicalUrl: string
}> {
  const brand = publicBrand()
  const pathname = normalizePathname(rawUrl)
  const canonicalRoute =
    pathname === '/developers'
      ? '/docs'
      : pathname.startsWith('/developers/')
        ? `/docs/${pathname.slice('/developers/'.length)}`
        : pathname

  const normalizedCanonical =
    canonicalRoute === '/docs/models/voice' || canonicalRoute === '/docs/voice'
      ? '/docs/tools/voice'
      : canonicalRoute

  const seo = resolveRouteSeo(pathname, brand.name, brand.siteUrl)
  const apiBase = brand.apiBaseUrl
  const apiOrigin = brand.apiOrigin
  const siteUrl = brand.siteUrl

  let body = ''

  if (normalizedCanonical === '/') {
    const models = await listActiveModels()
    const samplePaid = models.filter((m) => !m.isFree).slice(0, 12)
    const sampleFree = models.filter((m) => m.isFree).slice(0, 6)

    body = [
      `# ${brand.name} — Unified AI Gateway & LLM Gateway (Over 65 AI Models)`,
      '',
      `> ${seo.description}`,
      '',
      `One API key routes requests across **over 65 AI models** (${models.length || 65} active catalog models) from Anthropic, OpenAI, Google Gemini, DeepSeek, xAI Grok, Kimi, GLM, Image, Video, Voice (STT & TTS), and free-tier endpoints.`,
      '',
      '## Key Capabilities',
      '',
      `- **Unified Multi-Protocol Endpoints**: OpenAI Chat (\`${apiBase}/chat/completions\`), OpenAI Responses (\`${apiBase}/responses\`), Anthropic Messages (\`${apiBase}/messages\`), Decisions (\`${apiBase}/decisions\`), Images (\`${apiBase}/images/generations\`), Videos (\`${apiBase}/videos\`), Voice (\`${apiBase}/tools/voice/stt\`, \`${apiBase}/tools/voice/tts\`), and Discovery (\`${apiBase}/models\`, \`${apiBase}/tools\`).`,
      '- **Transparent Prepaid USD Wallet & Plans**: Pay-as-you-go USD token pricing with zero idle monthly fees, plus timed free-model token pools and a free daily allowance for `free/*` models.',
      '- **IDE & Agent Ready**: Native compatibility with Cursor, Claude Code, Cline, Codex, OpenCode, and standard OpenAI / Anthropic SDKs.',
      '',
      '## Quickstart Example',
      '',
      '```bash',
      `curl ${apiBase}/chat/completions \\`,
      '  -H "Authorization: Bearer sk-your_key_here" \\',
      '  -H "Content-Type: application/json" \\',
      '  -d \'{"model": "free/glm-5.3-flash", "messages": [{"role": "user", "content": "Hello"}]}\'',
      '```',
      '',
      ...(samplePaid.length > 0
        ? [
            '## Featured Flagship Models',
            '',
            '| Model ID | Provider | Modality | Context | Input Rate | Output Rate |',
            '| :--- | :--- | :--- | :--- | :--- | :--- |',
            ...samplePaid.map(
              (m) =>
                `| \`${escapeCell(m.id)}\` | ${escapeCell(m.provider)} | ${escapeCell(m.modality)} | ${escapeCell(m.contextWindow)} | ${formatUsdRate(m.inputDollarsPer1M)} | ${formatUsdRate(m.outputDollarsPer1M)} |`,
            ),
            '',
          ]
        : []),
      ...(sampleFree.length > 0
        ? [
            '## Featured Free-Tier Routes',
            '',
            ...sampleFree.map((m) => `- \`${m.id}\` (${m.provider}, context: ${m.contextWindow})`),
            '',
          ]
        : []),
      '## Public Navigation & Agent Discovery',
      '',
      `- [Model Catalog (${models.length || 'Over 65'} live models)](${siteUrl}/models)`,
      `- [Public Unauthenticated Models JSON](${siteUrl}/api/public/models)`,
      `- [Full LLMs Catalog & Docs](${siteUrl}/llms-full.txt)`,
      `- [Pricing & USD Plans](${siteUrl}/pricing)`,
      `- [Developer Reference Docs](${siteUrl}/docs)`,
      `- [Live Status & Uptime](${siteUrl}/status)`,
      `- [LLMs Index](${siteUrl}/llms.txt)`,
      `- [Agent Discovery Directory](${siteUrl}/for-ai.md)`,
      `- [Agent Discovery Manifest](${siteUrl}/.well-known/ard.json)`,
    ].join('\n')
  } else if (normalizedCanonical === '/models') {
    const models = await listActiveModels()
    body = [
      `# ${brand.name} Model Catalog`,
      '',
      `Over 65 AI models unified behind one AI gateway key across chat, reasoning, decisions, images, video, and voice. Live active catalog count: **${models.length}** models.`,
      '',
      `- Public JSON catalog: \`GET ${siteUrl}/api/public/models\``,
      `- Discovery endpoint: \`GET ${apiBase}/models\``,
      `- Chat endpoint: \`POST ${apiBase}/chat/completions\``,
      `- Anthropic endpoint: \`POST ${apiOrigin}/v1/messages\``,
      `- Image endpoint: \`POST ${apiBase}/images/generations\``,
      `- Video endpoint: \`POST ${apiBase}/videos\``,
      `- Voice endpoints: \`POST ${apiBase}/tools/voice/stt\`, \`POST ${apiBase}/tools/voice/tts\``,
      '',
      '| Model ID | Name | Provider | Modality | Primary Endpoint | Context | Input / 1M | Output / 1M |',
      '| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
      ...models.map(
        (m) =>
          `| \`${escapeCell(m.id)}\` | ${escapeCell(m.name)} | ${escapeCell(m.provider)} | ${escapeCell(m.modality)} | \`${escapeCell(m.endpoint)}\` | ${escapeCell(m.contextWindow)} | ${formatUsdRate(m.inputDollarsPer1M)} | ${formatUsdRate(m.outputDollarsPer1M)} |`,
      ),
    ].join('\n')
  } else if (canonicalRoute === '/pricing') {
    const [subs, models, rpmPlans] = await Promise.all([
      getSubscriptionSettings(),
      listActiveModels(),
      publicRpmPlans(),
    ])
    const plans = subs.plans.filter((p) => p.enabled)
    body = [
      `# ${brand.name} Pricing & USD Plans`,
      '',
      `Pay-as-you-go LLM gateway pricing across over 50 AI models (${models.length} active models), plus timed subscription pools for \`free/*\` routes.`,
      '',
      '## Timed Subscription Pools (Zero-Price `free/*` Models)',
      '',
      `- **Default Daily Free Allowance**: ${formatTokenCount(subs.freeDailyTokens)} tokens / day`,
      '',
      '| Plan | Duration | Token Pool | Price (USD) |',
      '| :--- | :--- | :--- | :--- |',
      ...plans.map(
        (p) =>
          `| ${escapeCell(p.label)} | ${p.days} day${p.days === 1 ? '' : 's'} | ${p.kind === 'unlimited' ? 'Unlimited' : formatTokenCount(p.tokenLimit)} | $${(p.priceCents / 100).toFixed(2)} |`,
      ),
      '',
      '## Concurrency & RPM Plans',
      '',
      '| Tier | Rate Limit | Price |',
      '| :--- | :--- | :--- |',
      ...rpmPlans.map(
        (r) =>
          `| ${escapeCell(r.label)} | ${r.rpm} RPM | ${r.priceUsd > 0 ? `$${r.priceUsd.toFixed(2)}` : 'Included'} |`,
      ),
      '',
      '## Pay-As-You-Go Model Rates',
      '',
      '| Model ID | Provider | Context | Input / 1M | Output / 1M |',
      '| :--- | :--- | :--- | :--- | :--- |',
      ...models.slice(0, 60).map(
        (m) =>
          `| \`${escapeCell(m.id)}\` | ${escapeCell(m.provider)} | ${escapeCell(m.contextWindow)} | ${formatUsdRate(m.inputDollarsPer1M)} | ${formatUsdRate(m.outputDollarsPer1M)} |`,
      ),
    ].join('\n')
  } else if (canonicalRoute === '/status') {
    const uptime = await buildModelUptime()
    const degraded = uptime.models.some((m) => m.state === 'outage' || m.state === 'partial' || m.state === 'degraded')
    const overallStatus = degraded ? 'degraded' : 'operational'
    body = [
      `# ${brand.name} Live Gateway Status`,
      '',
      `Real-time availability and telemetry across over 50 AI models (${uptime.models.length} tracked catalog routes).`,
      '',
      `- **Overall Status**: ${overallStatus}`,
      `- **Window**: ${uptime.windowHours}h`,
      `- **Tracked Models**: ${uptime.models.length}`,
      '',
      '| Model | Provider | State | 7d Uptime |',
      '| :--- | :--- | :--- | :--- |',
      ...uptime.models.map((m) => {
        const pct = m.uptimePct === null ? 'No recent traffic' : `${m.uptimePct.toFixed(1)}%`
        return `| \`${escapeCell(m.id)}\` | ${escapeCell(m.provider)} | ${escapeCell(m.state)} | ${pct} |`
      }),
    ].join('\n')
  } else if (normalizedCanonical === '/docs') {
    body = [
      `# ${brand.name} API Reference`,
      '',
      `One API key covers over 65 AI models across text, decisions, images, video, and voice on the ${brand.name} unified AI gateway.`,
      '',
      `- **Base URL**: \`${apiBase}\``,
      `- **Authorization**: \`Authorization: Bearer sk-your_key_here\` or \`x-api-key: sk-your_key_here\``,
      '',
      '## Core HTTP Endpoints',
      '',
      `| Method & Path | Purpose | Docs |`,
      `| :--- | :--- | :--- |`,
      `| \`POST /v1/chat/completions\` | OpenAI-compatible chat, vision, streaming & tool calls | [Chat Docs](${siteUrl}/docs/models/chat) |`,
      `| \`POST /v1/responses\` | Stateful OpenAI Responses API & reasoning loops | [Responses Docs](${siteUrl}/docs/models/responses) |`,
      `| \`POST /v1/messages\` | Anthropic Messages API (Claude Code & SDK compatible) | [Messages Docs](${siteUrl}/docs/models/messages) |`,
      `| \`POST /v1/decisions\` | Calibrated classification & rubric scoring | [Decisions Docs](${siteUrl}/docs/models/decisions) |`,
      `| \`POST /v1/images/generations\` | Image generation, edits & variations | [Images Docs](${siteUrl}/docs/models/images) |`,
      `| \`POST /v1/videos\` | AI video generation & polling | [Videos Docs](${siteUrl}/docs/models/videos) |`,
      `| \`POST /v1/tools/voice/stt\` | Speech-to-text transcription (plus OpenAI \`/v1/audio/transcriptions\`) | [Voice Docs](${siteUrl}/docs/tools/voice) |`,
      `| \`POST /v1/tools/voice/tts\` | Text-to-speech synthesis (plus OpenAI \`/v1/audio/speech\`) | [Voice Docs](${siteUrl}/docs/tools/voice) |`,
      `| \`GET /v1/tools\` | List supported Voice, Image & Video tool schemas | [Voice Docs](${siteUrl}/docs/tools/voice) |`,
      `| \`GET /v1/models\` | List active models available on your key | [Models Docs](${siteUrl}/docs/models) |`,
      `| \`GET /v1/balance\` | Prepaid USD wallet balance, holds & key caps | [Balance Docs](${siteUrl}/docs/balance) |`,
      `| \`GET /v1/subscription\` | Timed token pool & daily free quota status | [Subscription Docs](${siteUrl}/docs/subscription) |`,
      `| \`GET /v1/rpm\` | Account requests-per-minute throughput ceiling | [RPM Docs](${siteUrl}/docs/rpm) |`,
      '',
      '## Reference Guides',
      '',
      `- [Authentication](${siteUrl}/docs/auth)`,
      `- [Error Codes & Envelopes](${siteUrl}/docs/errors)`,
      `- [IDE & SDK Integration (Cursor, Cline, Claude Code)](${siteUrl}/docs/models/connect)`,
    ].join('\n')
  } else if (canonicalRoute === '/docs/auth') {
    body = [
      `# Authentication — ${brand.name} API`,
      '',
      'Gateway `/v1/*` endpoints accept only dashboard API keys starting with `sk-`. Browser sessions do not authorize `/v1/*`.',
      '',
      '## Supported Headers',
      '',
      '- **Bearer Token (OpenAI SDKs)**: `Authorization: Bearer sk-your_key_here`',
      '- **API Key Header (Anthropic SDKs)**: `x-api-key: sk-your_key_here`',
      '',
      `Manage API keys at ${siteUrl}/keys after signing in at ${siteUrl}/login.`,
    ].join('\n')
  } else if (canonicalRoute === '/docs/balance') {
    body = [
      `# Wallet Balance API — \`GET ${apiOrigin}/v1/balance\``,
      '',
      'Returns spendable prepaid USD balance, active in-flight reservation holds, and calling API key spend limits.',
      '',
      '```bash',
      `curl ${apiOrigin}/v1/balance -H "Authorization: Bearer sk-your_key_here"`,
      '```',
      '',
      '- `balance_usd`: Dollars immediately spendable by the next paid request (holds already excluded).',
      '- `reserved_usd`: Dollars temporarily held by open in-flight requests (auto-expires after 15 minutes).',
      '- `api_key`: Per-key lifetime cap (`spend_limit_usd`), settled spend (`spent_usd`), and remaining cap.',
    ].join('\n')
  } else if (canonicalRoute === '/docs/subscription') {
    body = [
      `# Subscription & Free Quota API — \`GET ${apiOrigin}/v1/subscription\``,
      '',
      'Inspects active subscription token pools or daily free-tier allowances applied to zero-price (`free/*`) model requests.',
      '',
      '```bash',
      `curl ${apiOrigin}/v1/subscription -H "Authorization: Bearer sk-your_key_here"`,
      '```',
    ].join('\n')
  } else if (canonicalRoute === '/docs/rpm') {
    body = [
      `# Rate Limits & RPM API — \`GET ${apiOrigin}/v1/rpm\``,
      '',
      'Returns the active requests-per-minute (RPM) limit, account tier, and rate-limit headers for the authenticated key.',
      '',
      '```bash',
      `curl ${apiOrigin}/v1/rpm -H "Authorization: Bearer sk-your_key_here"`,
      '```',
    ].join('\n')
  } else if (canonicalRoute === '/docs/errors') {
    body = [
      `# Gateway Error Codes — ${brand.name}`,
      '',
      'Unified HTTP status and JSON error envelopes across OpenAI (`/v1/chat/completions`, `/v1/responses`) and Anthropic (`/v1/messages`) routes:',
      '',
      '- `400 invalid_request_error`: Malformed JSON body or unsupported parameter.',
      '- `401 authentication_error`: Missing or invalid `sk-` API key.',
      '- `402 payment_required`: Insufficient prepaid wallet balance, key cap reached, or exhausted free quota.',
      '- `429 rate_limit_error`: RPM ceiling reached; retry after `Retry-After` seconds.',
      '- `502 / 503 upstream_error`: Upstream provider transient failure; reserved funds are automatically released.',
    ].join('\n')
  } else if (normalizedCanonical === '/docs/models') {
    const models = await listActiveModels()
    body = [
      `# Model Discovery & Protocol Routing — ${brand.name}`,
      '',
      `Access **over 65 AI models** (${models.length} active models) through one base URL: \`${apiBase}\`.`,
      '',
      `- \`GET ${apiBase}/models\` returns live OpenAI-format model metadata.`,
      `- \`GET ${siteUrl}/api/public/models\` returns the full unauthenticated catalog with pricing.`,
      `- [Chat Completions (\`/v1/chat/completions\`)](${siteUrl}/docs/models/chat)`,
      `- [OpenAI Responses (\`/v1/responses\`)](${siteUrl}/docs/models/responses)`,
      `- [Anthropic Messages (\`/v1/messages\`)](${siteUrl}/docs/models/messages)`,
      `- [Decisions API (\`/v1/decisions\`)](${siteUrl}/docs/models/decisions)`,
      `- [Image Generation & Editing (\`/v1/images/generations\`)](${siteUrl}/docs/models/images)`,
      `- [Video Generation & Polling (\`/v1/videos\`)](${siteUrl}/docs/models/videos)`,
      `- [Voice STT & TTS (\`/v1/tools/voice/*\`, \`/v1/audio/*\`)](${siteUrl}/docs/tools/voice)`,
      `- [IDE & SDK Connect Guides](${siteUrl}/docs/models/connect)`,
    ].join('\n')
  } else if (canonicalRoute === '/docs/models/chat') {
    body = [
      `# Chat Completions API — \`POST ${apiBase}/chat/completions\``,
      '',
      'OpenAI-compatible chat completions supporting streaming (`stream: true`), function tool calling, structured JSON output, and vision inputs across over 50 AI models.',
      '',
      '```bash',
      `curl ${apiBase}/chat/completions \\`,
      '  -H "Authorization: Bearer sk-your_key_here" \\',
      '  -H "Content-Type: application/json" \\',
      '  -d \'{"model": "deepseek/deepseek-chat", "messages": [{"role": "user", "content": "Summarize HTTP Accept headers"}]}\'',
      '```',
    ].join('\n')
  } else if (canonicalRoute === '/docs/models/responses') {
    body = [
      `# Responses API — \`POST ${apiBase}/responses\``,
      '',
      'OpenAI Responses API endpoint supporting reasoning models, tool orchestration, and multi-turn response chaining across supported models.',
      '',
      '```bash',
      `curl ${apiBase}/responses \\`,
      '  -H "Authorization: Bearer sk-your_key_here" \\',
      '  -H "Content-Type: application/json" \\',
      '  -d \'{"model": "openai/gpt-4.1-mini", "input": "Explain content negotiation in one paragraph."}\'',
      '```',
    ].join('\n')
  } else if (canonicalRoute === '/docs/models/messages') {
    body = [
      `# Anthropic Messages API — \`POST ${apiOrigin}/v1/messages\``,
      '',
      'Anthropic-native `/v1/messages` compatibility for Claude Code, Anthropic SDKs, extended thinking, prompt caching, and tool calling.',
      '',
      '```bash',
      `curl ${apiOrigin}/v1/messages \\`,
      '  -H "x-api-key: sk-your_key_here" \\',
      '  -H "anthropic-version: 2023-06-01" \\',
      '  -H "Content-Type: application/json" \\',
      '  -d \'{"model": "anthropic/claude-sonnet-4", "max_tokens": 512, "messages": [{"role": "user", "content": "Hello"}]}\'',
      '```',
    ].join('\n')
  } else if (normalizedCanonical === '/docs/models/decisions') {
    body = [
      `# Decisions API — \`POST ${apiBase}/decisions\``,
      '',
      'Calibrated classification, binary verification, and structured rubric evaluation endpoint for automated agent pipelines.',
    ].join('\n')
  } else if (normalizedCanonical === '/docs/models/images') {
    const imageModels = (await listActiveModels()).filter((m) => m.modality === 'image')
    body = [
      `# Image Generation & Editing API — \`POST ${apiBase}/images/generations\``,
      '',
      `OpenAI-compatible image generation, inpainting/edits (\`POST ${apiBase}/images/edits\`), and variations (\`POST ${apiBase}/images/variations\`). Accepts both JSON and \`multipart/form-data\` uploads.`,
      '',
      '## Supported Models',
      '',
      ...(imageModels.length > 0
        ? imageModels.map((m) => `- \`${m.id}\` — ${m.name} (${formatUsdRate(m.inputDollarsPer1M)})`)
        : [
            '- `grok-imagine-2` — Grok Imagine 2',
            '- `gemini-3.1-flash-image` — Gemini 3.1 Flash Image',
            '- `gpt-image-1` — GPT Image 1',
            '- `imagen-4` — Imagen 4',
            '- `flux-2-pro` — Flux 2 Pro',
          ]),
      '',
      '## Generate Example',
      '',
      '```bash',
      `curl ${apiBase}/images/generations \\`,
      '  -H "Authorization: Bearer sk-your_key_here" \\',
      '  -H "Content-Type: application/json" \\',
      '  -d \'{"model": "grok-imagine-2", "prompt": "Isometric obsidian microchip glowing cyan", "size": "1024x1024", "response_format": "b64_json"}\'',
      '```',
      '',
      '## Edit Image (`POST /v1/images/edits`)',
      '',
      '```bash',
      `curl ${apiBase}/images/edits \\`,
      '  -H "Authorization: Bearer sk-your_key_here" \\',
      '  -F "model=grok-imagine-2" \\',
      '  -F "image=@input.png" \\',
      '  -F "prompt=Replace background with minimalist studio lighting"',
      '```',
    ].join('\n')
  } else if (normalizedCanonical === '/docs/models/videos') {
    const videoModels = (await listActiveModels()).filter((m) => m.modality === 'video')
    body = [
      `# Video Generation & Polling API — \`POST ${apiBase}/videos\``,
      '',
      `Asynchronous video creation (\`POST ${apiBase}/videos\` or \`POST ${apiBase}/videos/generations\`), job status polling (\`GET ${apiBase}/videos/:videoId\`), and binary MP4 retrieval (\`GET ${apiBase}/videos/:videoId/content\`).`,
      '',
      '## Supported Models',
      '',
      ...(videoModels.length > 0
        ? videoModels.map((m) => `- \`${m.id}\` — ${m.name} (${m.contextWindow})`)
        : ['- `veo-3.1`', '- `sora-2`', '- `kling-2.1`', '- `grok-imagine-video`']),
      '',
      '## Create Video Job',
      '',
      '```bash',
      `curl ${apiBase}/videos \\`,
      '  -H "Authorization: Bearer sk-your_key_here" \\',
      '  -H "Content-Type: application/json" \\',
      '  -d \'{"model": "veo-3.1", "prompt": "Slow drone flyover above mist-covered redwood trees at dawn", "seconds": 8}\'',
      '```',
      '',
      '## Poll Status & Download MP4',
      '',
      '```bash',
      `curl ${apiBase}/videos/vid_123 -H "Authorization: Bearer sk-your_key_here"`,
      `curl -L ${apiBase}/videos/vid_123/content -H "Authorization: Bearer sk-your_key_here" -o output.mp4`,
      '```',
    ].join('\n')
  } else if (normalizedCanonical === '/docs/tools/voice') {
    body = [
      `# Voice STT & TTS API — ${brand.name}`,
      '',
      'Native APInex Voice Tool endpoints plus OpenAI `/v1/audio/*` compatibility routes billed from your USD wallet balance.',
      '',
      '## Speech-to-Text (`POST /v1/tools/voice/stt` or `POST /v1/audio/transcriptions`)',
      '',
      `- **Models**: \`nova-3\`, \`whisper-1\``,
      `- **Billing**: **${VOICE_BILLING_SPEC.sttTokensPerSecond} tokens per second** ($0.024 / minute, minimum 1s rounded up)`,
      '- **Input modes**: JSON `{ "url": "https://...", "model": "nova-3" }`, raw binary audio (`Content-Type: audio/ogg` / `audio/mpeg` / `audio/wav`), or `multipart/form-data`.',
      '',
      '```bash',
      `curl ${apiBase}/tools/voice/stt \\`,
      '  -H "Authorization: Bearer sk-your_key_here" \\',
      '  -H "Content-Type: application/json" \\',
      '  -d \'{"url": "https://example.com/sample.mp3", "model": "nova-3", "smart_format": true, "punctuate": true}\'',
      '```',
      '',
      '## Text-to-Speech (`POST /v1/tools/voice/tts` or `POST /v1/audio/speech`)',
      '',
      '- **Models**: `aura-2-thalia-en`, `aura-2-andromeda-en`, `aura-2-estrella-es`, `tts-1`, `tts-1-hd`',
      `- **Billing**: **${VOICE_BILLING_SPEC.ttsTokensPerChar} tokens per character** ($0.06 per 1,000 characters, max 20,000 chars)`,
      '- **Output formats**: JSON `{ object: "audio", audio_base64, usage }` (default on `/v1/tools/voice/tts`) or raw audio binary (`response_format: "audio"` or `/v1/audio/speech`).',
      '',
      '```bash',
      `curl ${apiBase}/tools/voice/tts \\`,
      '  -H "Authorization: Bearer sk-your_key_here" \\',
      '  -H "Content-Type: application/json" \\',
      '  -d \'{"text": "Welcome to Native1API Voice.", "model": "aura-2-thalia-en", "encoding": "mp3", "response_format": "json"}\'',
      '```',
    ].join('\n')
  } else if (normalizedCanonical === '/for-ai') {
    const models = await listActiveModels()
    body = [
      `# ${brand.name} — AI Agent & Deep Research Discovery Directory`,
      '',
      `Live active catalog count: **${models.length} models** across chat, responses, Anthropic messages, decisions, images, video, and voice.`,
      '',
      '## Machine-Readable Catalog Endpoints (No Auth Required)',
      '',
      `- **Full JSON Catalog & Pricing**: \`${siteUrl}/api/public/models\``,
      `- **LLMs Compact Index**: \`${siteUrl}/llms.txt\``,
      `- **LLMs Full Model & Spec Dump**: \`${siteUrl}/llms-full.txt\``,
      `- **Models Markdown Table**: \`${siteUrl}/models.md\``,
      `- **Pricing Markdown Table**: \`${siteUrl}/pricing.md\``,
      `- **ARD / OpenAPI Manifest**: \`${siteUrl}/.well-known/ard.json\``,
      `- **Per-Model Spec**: \`${siteUrl}/models/{model_id}/llms.txt\``,
      '',
      '## All Active Model IDs',
      '',
      ...models.map((m) => `- \`${m.id}\` (${m.provider} · ${m.modality} · \`POST ${m.endpoint}\`)`),
    ].join('\n')
  } else if (normalizedCanonical === '/docs/models/connect') {
    body = [
      `# Connect SDKs, Cursor, Cline & Claude Code — ${brand.name}`,
      '',
      'Point any OpenAI-compatible client to:',
      '',
      `- **OpenAI Base URL**: \`${apiBase}\``,
      `- **Anthropic Base URL**: \`${apiOrigin}\``,
      `- **API Key**: \`sk-your_key_here\` (created at ${siteUrl}/keys)`,
    ].join('\n')
  } else if (canonicalRoute === '/terms') {
    body = [
      `# Terms of Service — ${brand.name}`,
      '',
      `Owned and operated by BotVibe AI LLC ([botvibe.ai](https://botvibe.ai)).`,
      '',
      `- Unified multi-protocol AI gateway access requires protecting issued \`sk-\` API keys.`,
      '- Prepaid USD wallet credits and voucher packs are billed in US dollars via PayPal.',
      `- Support inquiries: ${brand.contactEmail}`,
    ].join('\n')
  } else if (canonicalRoute === '/privacy') {
    body = [
      `# Privacy Policy — ${brand.name}`,
      '',
      `- Account authentication collects minimal profile metadata (name and email) plus token billing records.`,
      '- Prompts and completions are routed transiently to upstream model providers to fulfill API calls and are not used to train foundation models.',
      `- Contact: ${brand.contactEmail}`,
    ].join('\n')
  } else if (canonicalRoute === '/login' || canonicalRoute === '/register') {
    body = [
      `# ${canonicalRoute === '/login' ? 'Sign In' : 'Create Account'} — ${brand.name}`,
      '',
      `Manage gateway API keys, wallet top-ups, and usage logs across over 50 AI models at ${siteUrl}${canonicalRoute}.`,
    ].join('\n')
  } else {
    body = [
      `# ${brand.name}`,
      '',
      seo.description,
    ].join('\n')
  }

  const footerBlock = [
    '',
    '---',
    `© 2026 ${brand.name} · Owned and Operated by [BotVibe AI LLC](https://botvibe.ai) · [Terms](${siteUrl}/terms) · [Privacy](${siteUrl}/privacy) · [BotVibe AI Tech Shop](https://botvibe.shop) · [Latenode.shop](https://latenode.shop) · Contact: ${brand.contactEmail}`,
  ].join('\n')

  const markdown = wrapFrontmatter(seo.title, seo.description, seo.canonicalUrl, `${body}${footerBlock}`)
  const tokens = estimateMarkdownTokens(markdown)
  return {
    markdown,
    tokens,
    canonicalUrl: seo.canonicalUrl,
  }
}

export async function renderLlmsTxt(full: boolean): Promise<string> {
  const brand = publicBrand()
  const models = await listActiveModels()
  const apiBase = brand.apiBaseUrl
  const siteUrl = brand.siteUrl

  if (!full) {
    const groups = new Map<string, string[]>()
    for (const m of models) {
      const key = `${m.provider} (${m.modality})`
      const list = groups.get(key) ?? []
      list.push(m.id)
      groups.set(key, list)
    }

    return [
      `# ${brand.name}`,
      '',
      `> Unified multi-protocol AI gateway offering ${models.length} live AI models across text chat, reasoning, calibrated decisions, image generation, video generation, and voice STT/TTS through one API key.`,
      '',
      '## Machine-Readable Catalog & Docs',
      `- [Public Unauthenticated Models JSON](${siteUrl}/api/public/models): Full live model IDs, modalities, context windows, and USD pricing.`,
      `- [Full Catalog & Specification](${siteUrl}/llms-full.txt): Complete tables of all ${models.length} active models, plans, and request examples.`,
      `- [AI Discovery Directory](${siteUrl}/for-ai.md): Direct markdown links for crawlers and Deep Research agents.`,
      `- [Developer Docs](${siteUrl}/docs.md): Auth, balances, chat, responses, messages, decisions, images, videos, and voice.`,
      '',
      '## Gateway Endpoints',
      `- Chat Completions: \`POST ${apiBase}/chat/completions\``,
      `- OpenAI Responses: \`POST ${apiBase}/responses\``,
      `- Anthropic Messages: \`POST ${brand.apiOrigin}/v1/messages\``,
      `- Decisions: \`POST ${apiBase}/decisions\``,
      `- Images: \`POST ${apiBase}/images/generations\`, \`POST ${apiBase}/images/edits\`, \`POST ${apiBase}/images/variations\``,
      `- Videos: \`POST ${apiBase}/videos\`, \`POST ${apiBase}/videos/generations\`, \`GET ${apiBase}/videos/:videoId\`, \`GET ${apiBase}/videos/:videoId/content\``,
      `- Voice: \`POST ${apiBase}/tools/voice/stt\`, \`POST ${apiBase}/tools/voice/tts\`, \`POST ${apiBase}/audio/transcriptions\`, \`POST ${apiBase}/audio/speech\`, \`GET ${apiBase}/tools\``,
      `- Discovery & Account: \`GET ${apiBase}/models\`, \`GET ${apiBase}/balance\`, \`GET ${apiBase}/subscription\`, \`GET ${apiBase}/rpm\``,
      '',
      `## Active Model IDs (${models.length} Total)`,
      ...Array.from(groups.entries()).map(([group, ids]) => `- **${group}**: ${ids.map((i) => `\`${i}\``).join(', ')}`),
      '',
    ].join('\n')
  }

  const [subs, rpmPlans] = await Promise.all([getSubscriptionSettings(), publicRpmPlans()])
  const plans = subs.plans.filter((p) => p.enabled)

  return [
    `# ${brand.name} — Full Specification, Endpoints & Complete Model Catalog (${models.length} Models)`,
    '',
    `${brand.name} (\`${siteUrl}\`) is a unified multi-protocol AI gateway providing OpenAI, Anthropic, Decision, Image, Video, and Voice routing across **${models.length} active models** from one API key and shared USD wallet.`,
    '',
    '## Authentication',
    `- OpenAI / Multimodal SDKs: \`Authorization: Bearer sk-...\` with \`base_url="${apiBase}"\``,
    `- Anthropic / Claude Code SDKs: \`x-api-key: sk-...\` with \`base_url="${brand.apiOrigin}"\``,
    '',
    '## Endpoints',
    `1. \`POST ${apiBase}/chat/completions\` — Chat, streaming SSE, tool calling, JSON mode, vision.`,
    `2. \`POST ${apiBase}/responses\` — OpenAI Responses API for stateful tool and reasoning loops.`,
    `3. \`POST ${brand.apiOrigin}/v1/messages\` — Anthropic Messages API for Claude Code & Anthropic SDKs.`,
    `4. \`POST ${apiBase}/decisions\` — Typed classification, predicates, and rubric scoring.`,
    `5. \`POST ${apiBase}/images/generations\` (\`/edits\`, \`/variations\`) — Image generation & editing (JSON + multipart).`,
    `6. \`POST ${apiBase}/videos\` (\`/generations\`, \`GET /videos/:videoId\`, \`GET /videos/:videoId/content\`) — Video generation & MP4 polling.`,
    `7. \`POST ${apiBase}/tools/voice/stt\` (\`/audio/transcriptions\`, \`/audio/translations\`) — Speech-to-Text (${VOICE_BILLING_SPEC.sttTokensPerSecond} tokens/sec).`,
    `8. \`POST ${apiBase}/tools/voice/tts\` (\`/audio/speech\`) — Text-to-Speech (${VOICE_BILLING_SPEC.ttsTokensPerChar} tokens/char).`,
    `9. \`GET ${apiBase}/models\`, \`GET ${apiBase}/tools\`, \`GET ${apiBase}/balance\`, \`GET ${apiBase}/subscription\`, \`GET ${apiBase}/rpm\`.`,
    '',
    `## Complete Active Model Catalog (${models.length} Models)`,
    '',
    '| Model ID | Name | Provider | Modality | Endpoint | Context | Input / 1M | Output / 1M |',
    '| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
    ...models.map(
      (m) =>
        `| \`${escapeCell(m.id)}\` | ${escapeCell(m.name)} | ${escapeCell(m.provider)} | ${escapeCell(m.modality)} | \`${escapeCell(m.endpoint)}\` | ${escapeCell(m.contextWindow)} | ${formatUsdRate(m.inputDollarsPer1M)} | ${formatUsdRate(m.outputDollarsPer1M)} |`,
    ),
    '',
    '## Free-Model Subscription Pools & Daily Allowance',
    `- Default daily free-model allowance: ${formatTokenCount(subs.freeDailyTokens)} tokens/day`,
    ...plans.map(
      (p) =>
        `- **${p.label}** (${p.days}d): ${p.kind === 'unlimited' ? 'Unlimited' : formatTokenCount(p.tokenLimit)} tokens — $${(p.priceCents / 100).toFixed(2)} USD`,
    ),
    '',
    '## Rate Limits (RPM Tiers)',
    ...rpmPlans.map(
      (r) => `- **${r.label}**: ${r.rpm} RPM (${r.priceUsd > 0 ? `$${r.priceUsd.toFixed(2)} USD` : 'Included free'})`,
    ),
    '',
  ].join('\n')
}

export async function renderModelLlmsTxt(rawSlug: string): Promise<string | null> {
  const brand = publicBrand()
  const slug = decodeURIComponent(rawSlug).trim()
  if (!slug) return null
  const models = await listActiveModels()
  const lower = slug.toLowerCase()
  const altSlash = lower.includes('-') ? lower.replace('-', '/') : lower
  const altDash = lower.includes('/') ? lower.replace('/', '-') : lower
  const model = models.find(
    (m) =>
      m.id.toLowerCase() === lower ||
      m.id.toLowerCase() === altSlash ||
      m.id.toLowerCase() === altDash,
  )
  if (!model) return null

  const apiBase = brand.apiBaseUrl
  const endpointUrl = model.endpoint === '/v1/messages' ? `${brand.apiOrigin}/v1/messages` : `${brand.apiOrigin}${model.endpoint}`
  let sampleCurl = ''
  if (model.modality === 'image') {
    sampleCurl = `curl ${endpointUrl} \\\n  -H "Authorization: Bearer sk-your_key_here" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model": "${model.id}", "prompt": "Futuristic server rack photography", "response_format": "b64_json"}'`
  } else if (model.modality === 'video') {
    sampleCurl = `curl ${endpointUrl} \\\n  -H "Authorization: Bearer sk-your_key_here" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model": "${model.id}", "prompt": "Aerial timelapse over ocean cliffs at sunset", "seconds": 8}'`
  } else if (model.modality === 'voice') {
    sampleCurl = model.endpoint.includes('/stt')
      ? `curl ${endpointUrl} \\\n  -H "Authorization: Bearer sk-your_key_here" \\\n  -H "Content-Type: application/json" \\\n  -d '{"url": "https://example.com/audio.mp3", "model": "${model.id}", "smart_format": true}'`
      : `curl ${endpointUrl} \\\n  -H "Authorization: Bearer sk-your_key_here" \\\n  -H "Content-Type: application/json" \\\n  -d '{"text": "Hello from ${brand.name}", "model": "${model.id}", "encoding": "mp3", "response_format": "json"}'`
  } else if (model.modality === 'decision') {
    sampleCurl = `curl ${endpointUrl} \\\n  -H "Authorization: Bearer sk-your_key_here" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model": "${model.id}", "state": "Verify prompt safety", "questions": {"safe": {"type": "noul", "instructions": "Is it safe?"}}}'`
  } else {
    sampleCurl = `curl ${apiBase}/chat/completions \\\n  -H "Authorization: Bearer sk-your_key_here" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model": "${model.id}", "messages": [{"role": "user", "content": "Hello"}]}'`
  }

  return [
    `# ${model.name} (${model.id}) — ${brand.name}`,
    '',
    `- **Model ID**: \`${model.id}\``,
    `- **Provider**: ${model.provider}`,
    `- **Modality**: ${model.modality}`,
    `- **Primary Endpoint**: \`POST ${model.endpoint}\``,
    `- **Context / Spec**: ${model.contextWindow}`,
    `- **Pricing**: ${model.isFree ? 'Free daily allowance / Timed pool' : `${formatUsdRate(model.inputDollarsPer1M)} input · ${formatUsdRate(model.outputDollarsPer1M)} output`}`,
    '',
    '## Example Request',
    '',
    '```bash',
    sampleCurl,
    '```',
    '',
  ].join('\n')
}
