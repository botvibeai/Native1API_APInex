export type RouteSeoMeta = {
  /** Normalized route path (without trailing slash except '/') */
  path: string
  /** Canonical path (for deduplicating alias routes like /developers -> /docs) */
  canonicalPath: string
  /** Optimal Bing/Google length: 45–62 chars */
  title: string
  /** Optimal Bing/Google length: 125–158 chars */
  description: string
  /** Optional robots directive when a route should not be indexed */
  robots?: string
}

function normalizePath(rawPath: string): string {
  const clean = (rawPath || '/').split('?')[0].split('#')[0].trim() || '/'
  if (clean.length > 1 && clean.endsWith('/')) {
    return clean.slice(0, -1)
  }
  return clean
}

function sanitizeText(value: string, fallback: string): string {
  const trimmed = value.trim()
  return trimmed || fallback
}

export function resolveRouteSeo(
  rawPath: string,
  brandName = 'Native1API',
  siteUrl = 'https://native1api.com',
): RouteSeoMeta & { canonicalUrl: string } {
  const path = normalizePath(rawPath)
  const brand = sanitizeText(brandName, 'Native1API')
  const origin = sanitizeText(siteUrl, 'https://native1api.com').replace(/\/+$/, '')

  const routes: Record<string, Omit<RouteSeoMeta, 'path'>> = {
    '/': {
      canonicalPath: '/',
      title: `${brand} — AI Gateway & LLM Gateway (Over 50 AI Models)`,
      description: `Compare LLM gateways with ${brand}, a unified AI gateway and LLM gateway offering over 50 AI models including Claude, GPT, Gemini, and DeepSeek.`,
    },
    '/pricing': {
      canonicalPath: '/pricing',
      title: `${brand} Pricing — USD Plans & Over 50 AI Models`,
      description: `Pay-as-you-go LLM gateway pricing starting at $5 USD. Save across over 50 AI models with PayPal top-ups and zero idle subscriptions.`,
    },
    '/models': {
      canonicalPath: '/models',
      title: `${brand} Model Catalog — Over 50 AI Models Gateway`,
      description: `Browse over 50 AI models across Claude, GPT, Gemini, DeepSeek, Grok, and Kimi on our unified AI gateway with transparent per-token pricing tiers.`,
    },
    '/docs': {
      canonicalPath: '/docs',
      title: `${brand} Docs — Unified AI Gateway & LLM Gateway Guide`,
      description: `Integrate over 50 AI models in minutes using one AI gateway API. OpenAI Chat, Responses, and Anthropic Messages compatibility with SDK examples.`,
    },
    '/docs/auth': {
      canonicalPath: '/docs/auth',
      title: `${brand} Docs: API Key Authentication & Bearer Tokens`,
      description: `Authenticate requests to the ${brand} LLM gateway using standard Bearer tokens or x-api-key headers across OpenAI and Anthropic client SDKs.`,
    },
    '/docs/balance': {
      canonicalPath: '/docs/balance',
      title: `${brand} Docs: Wallet Balance & Token Accounting API`,
      description: `Check remaining token balances, wallet credits, and real-time account usage on the ${brand} AI gateway via the developer balance REST endpoint.`,
    },
    '/docs/subscription': {
      canonicalPath: '/docs/subscription',
      title: `${brand} Docs: Subscription Token Pools & Reset API`,
      description: `Inspect active daily and monthly free-model token pools, reset schedules, and plan status through the ${brand} LLM gateway API.`,
    },
    '/docs/rpm': {
      canonicalPath: '/docs/rpm',
      title: `${brand} Docs: RPM Rate Limits & Throughput Boosts`,
      description: `Review default requests-per-minute limits, account tier scaling, and high-throughput RPM add-on plans for workloads on the ${brand} AI gateway.`,
    },
    '/docs/errors': {
      canonicalPath: '/docs/errors',
      title: `${brand} Docs: Gateway Error Codes & Troubleshooting`,
      description: `Diagnose HTTP status codes, OpenAI and Anthropic error envelopes, rate limit responses, and fallback behavior on the ${brand} LLM gateway.`,
    },
    '/docs/models': {
      canonicalPath: '/docs/models',
      title: `${brand} Docs: Over 50 AI Models & Endpoint Support`,
      description: `Explore supported endpoints and model routing across over 50 AI models from Anthropic, OpenAI, Google, DeepSeek, and xAI on one AI gateway.`,
    },
    '/docs/models/chat': {
      canonicalPath: '/docs/models/chat',
      title: `${brand} Docs: Chat Completions API for 50+ Models`,
      description: `Send streaming and non-streaming OpenAI-compatible /v1/chat/completions requests across over 50 AI models with tools, vision, and JSON output.`,
    },
    '/docs/models/responses': {
      canonicalPath: '/docs/models/responses',
      title: `${brand} Docs: OpenAI Responses API & Tool Routing`,
      description: `Use the OpenAI /v1/responses endpoint with ${brand} to run stateful tool calls, reasoning models, and over 50 AI models through one AI gateway.`,
    },
    '/docs/models/messages': {
      canonicalPath: '/docs/models/messages',
      title: `${brand} Docs: Anthropic Messages API & Claude Code`,
      description: `Connect Claude Code and Anthropic SDKs to /v1/messages on the ${brand} LLM gateway with extended thinking, prompt caching, and tool support.`,
    },
    '/docs/models/decisions': {
      canonicalPath: '/docs/models/decisions',
      title: `${brand} Docs: Calibrated Decisions API & Scoring`,
      description: `Run structured classification, moderation, and rubric scoring workflows with the ${brand} Decisions endpoint across fast and flagship AI models.`,
    },
    '/docs/models/images': {
      canonicalPath: '/docs/models/images',
      title: `${brand} Docs: Image Generation & Editing API`,
      description: `Generate and edit images via /v1/images/generations using Grok Imagine 2, Gemini Flash Image, Imagen 4, and GPT Image on ${brand}.`,
    },
    '/docs/models/videos': {
      canonicalPath: '/docs/models/videos',
      title: `${brand} Docs: Video Generation & Polling API`,
      description: `Create AI videos via POST /v1/videos and poll job status with Veo 3.1, Sora 2, Kling 2.1, and Grok Imagine Video on ${brand}.`,
    },
    '/docs/tools/voice': {
      canonicalPath: '/docs/tools/voice',
      title: `${brand} Docs: Voice STT Transcription & TTS API`,
      description: `Transcribe audio and synthesize speech via /v1/tools/voice/stt, /v1/tools/voice/tts, and OpenAI /v1/audio/* routes on ${brand}.`,
    },
    '/docs/models/connect': {
      canonicalPath: '/docs/models/connect',
      title: `${brand} Docs: Connect Cursor, Cline & Client SDKs`,
      description: `Drop ${brand} into Cursor, Cline, Claude Code, Roo Code, and OpenAI or Anthropic SDKs in seconds using one base URL and unified AI gateway key.`,
    },
    '/for-ai': {
      canonicalPath: '/for-ai',
      title: `${brand} Agent Discovery — Models & Endpoints Index`,
      description: `Machine-readable AI model directory, llms.txt endpoints, and API documentation links for AI agents and research crawlers on ${brand}.`,
    },
    '/status': {
      canonicalPath: '/status',
      title: `${brand} Status — Live Uptime for Over 50 AI Models`,
      description: `Monitor real-time availability, response latency, and endpoint health across over 50 AI models and upstream providers on the ${brand} LLM gateway.`,
    },
    '/terms': {
      canonicalPath: '/terms',
      title: `${brand} Terms of Service — AI Gateway Usage & Plans`,
      description: `Read the ${brand} Terms of Service covering unified AI gateway API key usage, prepaid USD credits, PayPal billing, and platform terms.`,
    },
    '/privacy': {
      canonicalPath: '/privacy',
      title: `${brand} Privacy Policy — Prompt & Data Security`,
      description: `Learn how ${brand} handles authentication, billing logs, and transient prompt routing across our AI gateway without training on private prompts.`,
    },
    '/login': {
      canonicalPath: '/login',
      title: `Sign In to ${brand} — Unified AI Gateway & API Keys`,
      description: `Sign in to your ${brand} account to manage API keys, monitor wallet balance, view usage metrics, and route requests across over 50 AI models.`,
      robots: 'noindex, nofollow',
    },
    '/register': {
      canonicalPath: '/register',
      title: `Create a ${brand} Account — Access Over 50 AI Models`,
      description: `Create a ${brand} developer account in seconds to get an API key, fund your USD wallet, and access over 50 AI models via one unified gateway.`,
      robots: 'noindex, nofollow',
    },
    '/overview': {
      canonicalPath: '/overview',
      title: `${brand} Console — Workspace Overview & Token Usage`,
      description: `View your ${brand} USD workspace balance, active subscription pools, recent request latency, and API key status across over 50 AI models.`,
      robots: 'noindex, nofollow',
    },
    '/keys': {
      canonicalPath: '/keys',
      title: `${brand} Console — API Key Management & Rate Limits`,
      description: `Create, rotate, and manage ${brand} gateway API keys for Cursor, Cline, Claude Code, and production applications across over 50 AI models.`,
      robots: 'noindex, nofollow',
    },
    '/setup': {
      canonicalPath: '/setup',
      title: `${brand} Console — Quickstart SDK & IDE Connection`,
      description: `Configure Cursor, Cline, Claude Code, and OpenAI or Anthropic SDKs with your ${brand} API key and unified AI gateway endpoint in seconds.`,
      robots: 'noindex, nofollow',
    },
    '/usage': {
      canonicalPath: '/usage',
      title: `${brand} Console — Request Logs & Cost Analytics`,
      description: `Inspect token consumption, model latency, and per-request spend breakdowns across over 50 AI models inside your ${brand} workspace.`,
      robots: 'noindex, nofollow',
    },
    '/subscriptions': {
      canonicalPath: '/subscriptions',
      title: `${brand} Console — Subscription Plans & Quota Pools`,
      description: `Activate or renew prepaid USD subscription plans and track daily and monthly quota reset timers inside your ${brand} AI gateway workspace.`,
      robots: 'noindex, nofollow',
    },
    '/billing': {
      canonicalPath: '/billing',
      title: `${brand} Console — Wallet Top-Ups & Payment History`,
      description: `Add USD wallet credits via PayPal, redeem prepaid voucher codes, and inspect billing receipts inside your ${brand} AI gateway account.`,
      robots: 'noindex, nofollow',
    },
    '/rpm': {
      canonicalPath: '/rpm',
      title: `${brand} Console — Concurrency & RPM Throughput Plans`,
      description: `Upgrade your requests-per-minute tier and check live concurrency allocations for production traffic on the ${brand} LLM gateway.`,
      robots: 'noindex, nofollow',
    },
    '/playground': {
      canonicalPath: '/playground',
      title: `${brand} Playground — Test Over 50 AI Models Live`,
      description: `Test prompts, inspect streaming responses, and compare latency across over 50 AI models directly inside the ${brand} interactive playground.`,
      robots: 'noindex, nofollow',
    },
  }

  // Map /developers* alias routes to the corresponding /docs* metadata & canonical URL
  let lookupPath =
    path === '/developers'
      ? '/docs'
      : path.startsWith('/developers/')
        ? `/docs/${path.slice('/developers/'.length)}`
        : path
  if (lookupPath === '/docs/models/voice' || lookupPath === '/docs/voice') {
    lookupPath = '/docs/tools/voice'
  }

  if (lookupPath.startsWith('/admin')) {
    const adminMeta: Omit<RouteSeoMeta, 'path'> = {
      canonicalPath: path,
      title: `${brand} Admin Console — Platform Operations & Routing`,
      description: `Manage ${brand} providers, models, pricing multipliers, user accounts, and system health from the unified AI gateway operations console.`,
      robots: 'noindex, nofollow',
    }
    return {
      path,
      ...adminMeta,
      canonicalUrl: `${origin}${adminMeta.canonicalPath}`,
    }
  }

  const matched = routes[lookupPath] ?? routes['/']
  const canonicalUrl = matched.canonicalPath === '/' ? `${origin}/` : `${origin}${matched.canonicalPath}`

  return {
    path,
    ...matched,
    canonicalUrl,
  }
}
