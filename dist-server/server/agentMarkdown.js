import { db } from './db.js';
import { buildModelUptime } from './modelUptime.js';
import { isDecisionCatalogModelId } from './providerKeys.js';
import { getSubscriptionSettings } from './subscriptions.js';
import { publicRpmPlans } from './rpmPlans.js';
import { formatTokenCount } from '../shared/billing.js';
import { publicBrand } from '../shared/brand.js';
import { normalizeProviderName } from '../shared/providers.js';
import { resolveRouteSeo } from '../shared/seoRoutes.js';
export const CONTENT_SIGNAL_HEADER = 'search=yes, ai-input=yes, ai-train=no, use=reference';
const PUBLIC_MARKDOWN_ROUTES = new Set([
    '/',
    '/pricing',
    '/models',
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
    '/developers/models/connect',
    '/status',
    '/terms',
    '/privacy',
    '/login',
    '/register',
]);
function normalizePathname(rawUrl) {
    const clean = (rawUrl || '/').split('?')[0].split('#')[0].trim() || '/';
    if (clean.length > 1 && clean.endsWith('/')) {
        return clean.slice(0, -1);
    }
    return clean;
}
export function isPublicMarkdownRoute(rawUrl) {
    return PUBLIC_MARKDOWN_ROUTES.has(normalizePathname(rawUrl));
}
/**
 * RFC 9110 Accept-header preference check.
 * Returns true only when text/markdown is explicitly requested with positive quality
 * and preferred over (or tied with) text/html. Wildcards default to HTML.
 */
export function prefersMarkdown(acceptHeader) {
    if (!acceptHeader)
        return false;
    const raw = Array.isArray(acceptHeader) ? acceptHeader.join(',') : acceptHeader;
    if (!raw.trim())
        return false;
    let mdQ = null;
    let htmlQ = null;
    for (const part of raw.split(',')) {
        const segments = part.trim().split(';').map((s) => s.trim()).filter(Boolean);
        if (segments.length === 0)
            continue;
        const mediaRange = segments[0].toLowerCase();
        let q = 1;
        for (let i = 1; i < segments.length; i += 1) {
            const m = /^q=([0-9]+(?:\.[0-9]+)?)$/i.exec(segments[i]);
            if (m) {
                const parsed = Number(m[1]);
                if (Number.isFinite(parsed)) {
                    q = Math.max(0, Math.min(1, parsed));
                }
            }
        }
        if (mediaRange === 'text/markdown') {
            mdQ = mdQ === null ? q : Math.max(mdQ, q);
        }
        else if (mediaRange === 'text/html' || mediaRange === 'application/xhtml+xml') {
            htmlQ = htmlQ === null ? q : Math.max(htmlQ, q);
        }
    }
    if (mdQ === null || mdQ <= 0)
        return false;
    if (htmlQ === null)
        return true;
    return mdQ >= htmlQ;
}
export function estimateMarkdownTokens(markdown) {
    const charsEstimate = Math.ceil(markdown.length / 4);
    const wordEstimate = Math.ceil((markdown.trim().split(/\s+/).filter(Boolean).length || 1) * 1.35);
    return Math.max(1, Math.round((charsEstimate + wordEstimate) / 2));
}
async function listActiveModels() {
    try {
        const rows = (await db
            .prepare(`SELECT id, provider, name, context_window,
                COALESCE(input_price_micros, 0) AS input_price_micros,
                COALESCE(output_price_micros, 0) AS output_price_micros
         FROM model_catalog
         WHERE status = 'active'
         ORDER BY COALESCE(sort_order, 0) ASC, name ASC`)
            .all());
        return rows.map((row) => {
            const provider = normalizeProviderName(row.provider);
            const isFree = row.provider.trim().toLowerCase() === 'free' || row.id.startsWith('free/');
            if (isFree) {
                return {
                    id: row.id,
                    provider,
                    name: row.name,
                    contextWindow: row.context_window,
                    inputDollarsPer1M: 0,
                    outputDollarsPer1M: 0,
                    isFree: true,
                };
            }
            const input = Math.max(0, Number(row.input_price_micros) || 0) / 1_000_000;
            const storedOut = Math.max(0, Number(row.output_price_micros) || 0) / 1_000_000;
            const isDecision = provider === 'Jev Group' || isDecisionCatalogModelId(row.id);
            const output = storedOut > 0 ? storedOut : isDecision ? 0 : input;
            return {
                id: row.id,
                provider,
                name: row.name,
                contextWindow: row.context_window,
                inputDollarsPer1M: input,
                outputDollarsPer1M: output,
                isFree: false,
            };
        });
    }
    catch {
        return [];
    }
}
function formatUsdRate(value) {
    if (value <= 0)
        return '$0.00 / 1M';
    if (value < 0.01)
        return `$${value.toFixed(4)} / 1M`;
    return `$${value.toFixed(2)} / 1M`;
}
function escapeCell(value) {
    return value.replaceAll('|', '\\|').replace(/\s+/g, ' ').trim();
}
function wrapFrontmatter(title, description, canonicalUrl, body) {
    const safeTitle = title.replaceAll('"', '\\"');
    const safeDesc = description.replaceAll('"', '\\"');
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
    ].join('\n');
}
export async function renderRouteMarkdown(rawUrl) {
    const brand = publicBrand();
    const pathname = normalizePathname(rawUrl);
    const canonicalRoute = pathname === '/developers'
        ? '/docs'
        : pathname.startsWith('/developers/')
            ? `/docs/${pathname.slice('/developers/'.length)}`
            : pathname;
    const seo = resolveRouteSeo(pathname, brand.name, brand.siteUrl);
    const apiBase = brand.apiBaseUrl;
    const apiOrigin = brand.apiOrigin;
    const siteUrl = brand.siteUrl;
    let body = '';
    if (canonicalRoute === '/') {
        const models = await listActiveModels();
        const samplePaid = models.filter((m) => !m.isFree).slice(0, 8);
        const sampleFree = models.filter((m) => m.isFree).slice(0, 4);
        body = [
            `# ${brand.name} — Unified AI Gateway & LLM Gateway (Over 50 AI Models)`,
            '',
            `> ${seo.description}`,
            '',
            `One API key routes requests across **over 50 AI models** (${models.length || 54} active catalog models) from Anthropic, OpenAI, Google Gemini, DeepSeek, xAI Grok, Kimi, GLM, and free-tier endpoints.`,
            '',
            '## Key Capabilities',
            '',
            `- **Unified Multi-Protocol Endpoints**: Drop-in compatibility for OpenAI Chat (\`${apiBase}/chat/completions\`), OpenAI Responses (\`${apiBase}/responses\`), Anthropic Messages (\`${apiBase}/messages\`), Decisions (\`${apiBase}/decisions\`), and Model Discovery (\`${apiBase}/models\`).`,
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
                    '| Model ID | Provider | Context | Input Rate | Output Rate |',
                    '| :--- | :--- | :--- | :--- | :--- |',
                    ...samplePaid.map((m) => `| \`${escapeCell(m.id)}\` | ${escapeCell(m.provider)} | ${escapeCell(m.contextWindow)} | ${formatUsdRate(m.inputDollarsPer1M)} | ${formatUsdRate(m.outputDollarsPer1M)} |`),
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
            `- [Model Catalog (${models.length || 'Over 50'} live models)](${siteUrl}/models)`,
            `- [Pricing & USD Plans](${siteUrl}/pricing)`,
            `- [Developer Reference Docs](${siteUrl}/docs)`,
            `- [Live Status & Uptime](${siteUrl}/status)`,
            `- [LLMs Index](${siteUrl}/llms.txt)`,
            `- [Agent Discovery Manifest](${siteUrl}/.well-known/ard.json)`,
        ].join('\n');
    }
    else if (canonicalRoute === '/models') {
        const models = await listActiveModels();
        body = [
            `# ${brand.name} Model Catalog`,
            '',
            `Over 50 AI models unified behind one AI gateway key. Live active catalog count: **${models.length}** models.`,
            '',
            `- Discovery endpoint: \`GET ${apiBase}/models\``,
            `- Chat endpoint: \`POST ${apiBase}/chat/completions\``,
            `- Anthropic endpoint: \`POST ${apiOrigin}/v1/messages\``,
            '',
            '| Model ID | Name | Provider | Context | Input / 1M | Output / 1M |',
            '| :--- | :--- | :--- | :--- | :--- | :--- |',
            ...models.map((m) => `| \`${escapeCell(m.id)}\` | ${escapeCell(m.name)} | ${escapeCell(m.provider)} | ${escapeCell(m.contextWindow)} | ${formatUsdRate(m.inputDollarsPer1M)} | ${formatUsdRate(m.outputDollarsPer1M)} |`),
        ].join('\n');
    }
    else if (canonicalRoute === '/pricing') {
        const [subs, models, rpmPlans] = await Promise.all([
            getSubscriptionSettings(),
            listActiveModels(),
            publicRpmPlans(),
        ]);
        const plans = subs.plans.filter((p) => p.enabled);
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
            ...plans.map((p) => `| ${escapeCell(p.label)} | ${p.days} day${p.days === 1 ? '' : 's'} | ${p.kind === 'unlimited' ? 'Unlimited' : formatTokenCount(p.tokenLimit)} | $${(p.priceCents / 100).toFixed(2)} |`),
            '',
            '## Concurrency & RPM Plans',
            '',
            '| Tier | Rate Limit | Price |',
            '| :--- | :--- | :--- |',
            ...rpmPlans.map((r) => `| ${escapeCell(r.label)} | ${r.rpm} RPM | ${r.priceUsd > 0 ? `$${r.priceUsd.toFixed(2)}` : 'Included'} |`),
            '',
            '## Pay-As-You-Go Model Rates',
            '',
            '| Model ID | Provider | Context | Input / 1M | Output / 1M |',
            '| :--- | :--- | :--- | :--- | :--- |',
            ...models.slice(0, 60).map((m) => `| \`${escapeCell(m.id)}\` | ${escapeCell(m.provider)} | ${escapeCell(m.contextWindow)} | ${formatUsdRate(m.inputDollarsPer1M)} | ${formatUsdRate(m.outputDollarsPer1M)} |`),
        ].join('\n');
    }
    else if (canonicalRoute === '/status') {
        const uptime = await buildModelUptime();
        const degraded = uptime.models.some((m) => m.state === 'outage' || m.state === 'partial' || m.state === 'degraded');
        const overallStatus = degraded ? 'degraded' : 'operational';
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
                const pct = m.uptimePct === null ? 'No recent traffic' : `${m.uptimePct.toFixed(1)}%`;
                return `| \`${escapeCell(m.id)}\` | ${escapeCell(m.provider)} | ${escapeCell(m.state)} | ${pct} |`;
            }),
        ].join('\n');
    }
    else if (canonicalRoute === '/docs') {
        body = [
            `# ${brand.name} API Reference`,
            '',
            `One API key covers over 50 AI models across the ${brand.name} unified AI gateway and LLM gateway.`,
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
        ].join('\n');
    }
    else if (canonicalRoute === '/docs/auth') {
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
        ].join('\n');
    }
    else if (canonicalRoute === '/docs/balance') {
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
        ].join('\n');
    }
    else if (canonicalRoute === '/docs/subscription') {
        body = [
            `# Subscription & Free Quota API — \`GET ${apiOrigin}/v1/subscription\``,
            '',
            'Inspects active subscription token pools or daily free-tier allowances applied to zero-price (`free/*`) model requests.',
            '',
            '```bash',
            `curl ${apiOrigin}/v1/subscription -H "Authorization: Bearer sk-your_key_here"`,
            '```',
        ].join('\n');
    }
    else if (canonicalRoute === '/docs/rpm') {
        body = [
            `# Rate Limits & RPM API — \`GET ${apiOrigin}/v1/rpm\``,
            '',
            'Returns the active requests-per-minute (RPM) limit, account tier, and rate-limit headers for the authenticated key.',
            '',
            '```bash',
            `curl ${apiOrigin}/v1/rpm -H "Authorization: Bearer sk-your_key_here"`,
            '```',
        ].join('\n');
    }
    else if (canonicalRoute === '/docs/errors') {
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
        ].join('\n');
    }
    else if (canonicalRoute === '/docs/models') {
        const models = await listActiveModels();
        body = [
            `# Model Discovery & Protocol Routing — ${brand.name}`,
            '',
            `Access **over 50 AI models** (${models.length} active models) through one base URL: \`${apiBase}\`.`,
            '',
            `- \`GET ${apiBase}/models\` returns live OpenAI-format model metadata.`,
            `- [Chat Completions (\`/v1/chat/completions\`)](${siteUrl}/docs/models/chat)`,
            `- [OpenAI Responses (\`/v1/responses\`)](${siteUrl}/docs/models/responses)`,
            `- [Anthropic Messages (\`/v1/messages\`)](${siteUrl}/docs/models/messages)`,
            `- [Decisions API (\`/v1/decisions\`)](${siteUrl}/docs/models/decisions)`,
            `- [IDE & SDK Connect Guides](${siteUrl}/docs/models/connect)`,
        ].join('\n');
    }
    else if (canonicalRoute === '/docs/models/chat') {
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
        ].join('\n');
    }
    else if (canonicalRoute === '/docs/models/responses') {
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
        ].join('\n');
    }
    else if (canonicalRoute === '/docs/models/messages') {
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
        ].join('\n');
    }
    else if (canonicalRoute === '/docs/models/decisions') {
        body = [
            `# Decisions API — \`POST ${apiBase}/decisions\``,
            '',
            'Calibrated classification, binary verification, and structured rubric evaluation endpoint for automated agent pipelines.',
        ].join('\n');
    }
    else if (canonicalRoute === '/docs/models/connect') {
        body = [
            `# Connect SDKs, Cursor, Cline & Claude Code — ${brand.name}`,
            '',
            'Point any OpenAI-compatible client to:',
            '',
            `- **OpenAI Base URL**: \`${apiBase}\``,
            `- **Anthropic Base URL**: \`${apiOrigin}\``,
            `- **API Key**: \`sk-your_key_here\` (created at ${siteUrl}/keys)`,
        ].join('\n');
    }
    else if (canonicalRoute === '/terms') {
        body = [
            `# Terms of Service — ${brand.name}`,
            '',
            `Owned and operated by BotVibe AI LLC ([botvibe.ai](https://botvibe.ai)).`,
            '',
            `- Unified multi-protocol AI gateway access requires protecting issued \`sk-\` API keys.`,
            '- Prepaid USD wallet credits and voucher packs are billed in US dollars via PayPal.',
            `- Support inquiries: ${brand.contactEmail}`,
        ].join('\n');
    }
    else if (canonicalRoute === '/privacy') {
        body = [
            `# Privacy Policy — ${brand.name}`,
            '',
            `- Account authentication collects minimal profile metadata (name and email) plus token billing records.`,
            '- Prompts and completions are routed transiently to upstream model providers to fulfill API calls and are not used to train foundation models.',
            `- Contact: ${brand.contactEmail}`,
        ].join('\n');
    }
    else if (canonicalRoute === '/login' || canonicalRoute === '/register') {
        body = [
            `# ${canonicalRoute === '/login' ? 'Sign In' : 'Create Account'} — ${brand.name}`,
            '',
            `Manage gateway API keys, wallet top-ups, and usage logs across over 50 AI models at ${siteUrl}${canonicalRoute}.`,
        ].join('\n');
    }
    else {
        body = [
            `# ${brand.name}`,
            '',
            seo.description,
        ].join('\n');
    }
    const footerBlock = [
        '',
        '---',
        `© 2026 ${brand.name} · Owned and Operated by [BotVibe AI LLC](https://botvibe.ai) · [Terms](${siteUrl}/terms) · [Privacy](${siteUrl}/privacy) · [BotVibe AI Tech Shop](https://botvibe.shop) · [Latenode.shop](https://latenode.shop) · Contact: ${brand.contactEmail}`,
    ].join('\n');
    const markdown = wrapFrontmatter(seo.title, seo.description, seo.canonicalUrl, `${body}${footerBlock}`);
    const tokens = estimateMarkdownTokens(markdown);
    return {
        markdown,
        tokens,
        canonicalUrl: seo.canonicalUrl,
    };
}
