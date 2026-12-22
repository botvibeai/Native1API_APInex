import 'dotenv/config';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import compress from '@fastify/compress';
import cors from '@fastify/cors';
import { registerRoutes } from './routes.js';
import { registerSecurityHeaders } from './securityHeaders.js';
import { startReservationExpiryJob } from './tokenReservations.js';
import { startOpsMonitor } from './opsMonitor.js';
import { startModelStatusPoller } from './modelStatusPoller.js';
import { startProviderBalanceSyncJob } from './providerKeys.js';
import { startPaymentInvoiceExpiryJob } from './paymentExpiry.js';
import { ensureDbBootstrap } from './db.js';
import { sanitizeErrorMessage } from './upstreamFallback.js';
import { publicBrand } from '../shared/brand.js';
import { applySeoToHtml } from './seoHtml.js';
import { CONTENT_SIGNAL_HEADER, isPublicMarkdownRoute, prefersMarkdown, renderRouteMarkdown, } from './agentMarkdown.js';
let appBootstrapPromise = null;
async function ensureAppBootstrapped() {
    if (appBootstrapPromise)
        return appBootstrapPromise;
    appBootstrapPromise = (async () => {
        await ensureDbBootstrap();
        const { seedDatabase } = await import('./seed.js');
        await seedDatabase();
        const { importCatalogFiles } = await import('./catalogImport.js');
        await importCatalogFiles();
    })().catch((err) => {
        appBootstrapPromise = null;
        throw err;
    });
    return appBootstrapPromise;
}
const app = Fastify({
    trustProxy: true,
    logger: {
        serializers: {
            req(request) {
                return {
                    method: request.method,
                    url: request.url,
                };
            },
        },
    },
    bodyLimit: 5 * 1024 * 1024,
});
export function sanitizeJsonControlCharacters(str) {
    if (str.length > 512 * 1024) {
        throw new SyntaxError('JSON string too large for control character sanitization');
    }
    // Fast path: if there are no raw control characters at all, return str as-is.
    // eslint-disable-next-line no-control-regex
    if (!/[\u0000-\u001f]/.test(str)) {
        return str;
    }
    const chunks = [];
    let lastSlice = 0;
    let inString = false;
    let escaped = false;
    const len = str.length;
    for (let i = 0; i < len; i += 1) {
        const code = str.charCodeAt(i);
        if (inString) {
            if (escaped) {
                escaped = false;
            }
            else if (code === 0x5c /* \ */) {
                escaped = true;
            }
            else if (code === 0x22 /* " */) {
                inString = false;
            }
            else if (code < 0x20) {
                if (i > lastSlice) {
                    chunks.push(str.slice(lastSlice, i));
                }
                if (code === 0x0a /* \n */) {
                    chunks.push('\\n');
                }
                else if (code === 0x0d /* \r */) {
                    chunks.push('\\r');
                }
                else if (code === 0x09 /* \t */) {
                    chunks.push('\\t');
                }
                else {
                    chunks.push(`\\u${code.toString(16).padStart(4, '0')}`);
                }
                lastSlice = i + 1;
            }
        }
        else {
            if (code === 0x22 /* " */) {
                inString = true;
            }
        }
    }
    if (lastSlice === 0) {
        return str;
    }
    if (lastSlice < len) {
        chunks.push(str.slice(lastSlice));
    }
    return chunks.join('');
}
app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    const raw = !body ? '' : body;
    if (!raw) {
        done(null, {});
        return;
    }
    try {
        done(null, JSON.parse(raw));
    }
    catch (initialError) {
        // Lenient recovery for literal unescaped newlines/tabs pasted into curl -d.
        if (raw.length > 512 * 1024) {
            done(initialError, undefined);
            return;
        }
        try {
            done(null, JSON.parse(sanitizeJsonControlCharacters(raw)));
        }
        catch {
            done(initialError, undefined);
        }
    }
});
app.setErrorHandler((error, request, reply) => {
    const err = error;
    const isSyntax = error instanceof SyntaxError ||
        err.name === 'SyntaxError' ||
        err.statusCode === 400;
    const isJsonError = isSyntax &&
        (/JSON|position|character/i.test(err.message || '') || err.statusCode === 400);
    if (isJsonError) {
        if (request.url.startsWith('/v1/')) {
            return reply.code(400).send({
                error: {
                    message: err.message || 'Invalid JSON in request body',
                    type: 'invalid_request_error',
                    param: null,
                    code: 400,
                },
            });
        }
        return reply.code(400).send({
            statusCode: 400,
            error: 'Bad Request',
            message: err.message,
        });
    }
    const statusCode = typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 600
        ? err.statusCode
        : 500;
    if (statusCode >= 500) {
        request.log.error(error);
    }
    const message = statusCode >= 500
        ? 'Internal Server Error'
        : sanitizeErrorMessage(err.message || 'An error occurred');
    if (request.url.startsWith('/v1/')) {
        return reply.code(statusCode).send({
            error: {
                message,
                type: statusCode >= 500 ? 'api_error' : 'invalid_request_error',
                param: null,
                code: statusCode,
            },
        });
    }
    return reply.code(statusCode).send({
        statusCode,
        error: err.name || 'Internal Server Error',
        message,
    });
});
// Raw audio / binary bodies for Voice STT uploads (and passthrough). Kept as Buffer.
const binaryAudioTypes = [
    'application/octet-stream',
    'audio/mpeg',
    'audio/mp3',
    'audio/mp4',
    'audio/m4a',
    'audio/wav',
    'audio/x-wav',
    'audio/wave',
    'audio/webm',
    'audio/ogg',
    'audio/ogg; codecs=opus',
    'application/ogg',
    'audio/opus',
    'audio/vorbis',
    'audio/flac',
    'audio/aac',
    'video/mp4',
    'video/webm',
    'video/ogg',
];
for (const type of binaryAudioTypes) {
    app.addContentTypeParser(type, { parseAs: 'buffer' }, (_request, body, done) => {
        done(null, body);
    });
}
// Multipart form uploads (image editing, image variations, binary files)
app.addContentTypeParser('multipart/form-data', { parseAs: 'buffer' }, (_request, body, done) => {
    done(null, body);
});
function normalizeCorsOrigin(raw) {
    const trimmed = (raw ?? '').trim().replace(/\/+$/, '');
    if (!trimmed || trimmed === 'MY_APP_URL')
        return '';
    try {
        return new URL(trimmed).origin.toLowerCase();
    }
    catch {
        return trimmed.toLowerCase();
    }
}
const defaultLocalOrigins = [
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:8787',
    'http://127.0.0.1:8787',
    'https://native1api.com',
    'https://www.native1api.com',
    'https://admin.native1api.com',
];
const corsOrigins = (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((item) => normalizeCorsOrigin(item))
    .filter(Boolean);
const envOrigins = [process.env.SITE_URL, process.env.APP_URL, process.env.API_ORIGIN]
    .map((item) => normalizeCorsOrigin(item))
    .filter(Boolean);
const trustedApiOrigins = Array.from(new Set([...(corsOrigins.length > 0 ? corsOrigins : defaultLocalOrigins), ...envOrigins]));
await app.register(cors, {
    delegator: (req, cb) => {
        const url = req.url || '';
        const isV1 = url === '/v1' || url.startsWith('/v1/') || url.startsWith('/v1?');
        if (isV1) {
            // Public LLM gateway endpoints (/v1/*): allow any origin without credentials (OpenAI/OpenRouter/Groq standard)
            cb(null, {
                origin: true,
                credentials: false,
                methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
                allowedHeaders: [
                    'Authorization',
                    'Content-Type',
                    'Accept',
                    'X-API-Key',
                    'x-api-key',
                    'User-Agent',
                    'X-Requested-With',
                    'openai-organization',
                    'openai-project',
                    'anthropic-version',
                ],
            });
        }
        else {
            // Internal dashboard & session endpoints (/api/*): trusted origin list or same-origin with credentials
            const requestHost = String(req.headers.host ?? '').trim().toLowerCase();
            cb(null, {
                origin: (origin, originCb) => {
                    if (!origin) {
                        originCb(null, true);
                        return;
                    }
                    const normalizedOrigin = normalizeCorsOrigin(origin);
                    if (normalizedOrigin && trustedApiOrigins.includes(normalizedOrigin)) {
                        originCb(null, true);
                        return;
                    }
                    try {
                        if (requestHost && new URL(origin).host.toLowerCase() === requestHost) {
                            originCb(null, true);
                            return;
                        }
                    }
                    catch {
                        // ignore invalid origin header
                    }
                    originCb(null, false);
                },
                credentials: true,
                methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
                allowedHeaders: [
                    'Authorization',
                    'Content-Type',
                    'Accept',
                    'X-API-Key',
                    'X-Session-Id',
                ],
            });
        }
    },
});
await app.register(cookie);
await app.register(compress, {
    global: true,
    threshold: 1024,
    encodings: ['br', 'gzip', 'deflate'],
});
registerSecurityHeaders(app);
app.get('/health', async () => ({ ok: true, status: 'healthy', ts: new Date().toISOString() }));
app.get('/healthz', async () => ({ ok: true, status: 'healthy', ts: new Date().toISOString() }));
const { resolve } = await import('node:path');
const { existsSync, readFileSync } = await import('node:fs');
const distDir = resolve(process.cwd(), 'dist');
const hasDist = existsSync(distDir);
const isCompiledBuild = import.meta.url.includes('dist-server') ||
    Boolean(process.argv[1]?.includes('dist-server'));
const isProd = process.env.NODE_ENV === 'production' || (isCompiledBuild && hasDist);
// In dev mode (Vite middleware) or when dist/ is missing, serve sitemap.xml and robots.txt directly.
// In prod mode with dist/, @fastify/static serves them directly from dist/ (copied from public/ during vite build).
if (!isProd || !hasDist) {
    app.get('/sitemap.xml', async (_req, reply) => {
        const p = resolve(process.cwd(), 'public/sitemap.xml');
        if (existsSync(p)) {
            reply.type('application/xml');
            return reply.send(readFileSync(p, 'utf-8'));
        }
        return reply.code(404).send('Not Found');
    });
    app.get('/robots.txt', async (_req, reply) => {
        const p = resolve(process.cwd(), 'public/robots.txt');
        if (existsSync(p)) {
            reply.type('text/plain; charset=utf-8');
            return reply.send(readFileSync(p, 'utf-8'));
        }
        return reply.code(404).send('Not Found');
    });
    app.get('/llms.txt', async (_req, reply) => {
        const p = resolve(process.cwd(), 'public/llms.txt');
        if (existsSync(p)) {
            reply.type('text/plain; charset=utf-8');
            return reply.send(readFileSync(p, 'utf-8'));
        }
        return reply.code(404).send('Not Found');
    });
    app.get('/llms-full.txt', async (_req, reply) => {
        const p = resolve(process.cwd(), 'public/llms-full.txt');
        if (existsSync(p)) {
            reply.type('text/plain; charset=utf-8');
            return reply.send(readFileSync(p, 'utf-8'));
        }
        return reply.code(404).send('Not Found');
    });
}
app.get('/.well-known/ard.json', async (_req, reply) => {
    const p = resolve(process.cwd(), 'public/.well-known/ard.json');
    if (existsSync(p)) {
        reply.type('application/json');
        return reply.send(readFileSync(p, 'utf-8'));
    }
    return reply.code(404).send('Not Found');
});
app.get('/.well-known/ai-plugin.json', async (_req, reply) => {
    const p = resolve(process.cwd(), 'public/.well-known/ard.json');
    if (existsSync(p)) {
        reply.type('application/json');
        return reply.send(readFileSync(p, 'utf-8'));
    }
    return reply.code(404).send('Not Found');
});
app.addHook('onRequest', async (request) => {
    const url = request.url || '';
    if (url === '/health' || url === '/healthz' || url === '/api/health')
        return;
    if (url === '/i' ||
        url.startsWith('/i?') ||
        url.startsWith('/api/') ||
        url.startsWith('/v1/')) {
        await ensureAppBootstrapped();
    }
});
await registerRoutes(app);
const sendAgentMarkdownIfRequested = async (request, reply) => {
    if (request.method !== 'GET' && request.method !== 'HEAD')
        return null;
    const url = request.url || '/';
    if (!isPublicMarkdownRoute(url))
        return null;
    if (!prefersMarkdown(request.headers.accept))
        return null;
    await ensureAppBootstrapped();
    const { markdown, tokens } = await renderRouteMarkdown(url);
    reply.header('Vary', 'Accept');
    reply.header('x-markdown-tokens', String(tokens));
    reply.header('Content-Signal', CONTENT_SIGNAL_HEADER);
    reply.header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    reply.type('text/markdown; charset=utf-8');
    return reply.send(request.method === 'HEAD' ? '' : markdown);
};
if (isProd) {
    const { default: fastifyStatic } = await import('@fastify/static');
    if (hasDist) {
        const distIndexPath = resolve(distDir, 'index.html');
        const distIndexTemplate = existsSync(distIndexPath) ? readFileSync(distIndexPath, 'utf-8') : '';
        const sendProdSpaHtml = (url, method, reply) => {
            if (!distIndexTemplate) {
                return reply.code(404).send('Not Found');
            }
            const brand = publicBrand();
            const html = applySeoToHtml(distIndexTemplate, url, brand.name, brand.siteUrl);
            reply.header('Vary', 'Accept');
            reply.header('Content-Signal', CONTENT_SIGNAL_HEADER);
            reply.header('Cache-Control', 'public, max-age=0, must-revalidate');
            reply.type('text/html; charset=utf-8');
            return reply.send(method === 'HEAD' ? '' : html);
        };
        await app.register(fastifyStatic, {
            root: distDir,
            prefix: '/',
            index: false,
            wildcard: false,
            dotfiles: 'allow',
            setHeaders: (res, pathName) => {
                if (pathName.includes('/assets/') || /workbox-[^/]+\.js$/i.test(pathName)) {
                    res.header('Cache-Control', 'public, max-age=31536000, immutable');
                }
                else if (pathName.endsWith('sw.js') || pathName.endsWith('registerSW.js') || pathName.endsWith('.html')) {
                    res.header('Cache-Control', 'public, max-age=0, must-revalidate');
                }
                else if (pathName.endsWith('.webmanifest')) {
                    res.header('Content-Type', 'application/manifest+json; charset=utf-8');
                    res.header('Cache-Control', 'public, max-age=3600');
                }
                else {
                    res.header('Cache-Control', 'public, max-age=86400');
                }
            },
        });
        app.get('/', async (request, reply) => {
            const md = await sendAgentMarkdownIfRequested(request, reply);
            if (md)
                return md;
            return sendProdSpaHtml(request.url || '/', request.method, reply);
        });
        app.setNotFoundHandler(async (request, reply) => {
            const url = request.url || '';
            if (url === '/sitemap.xml' || url.startsWith('/sitemap.xml?')) {
                const p = resolve(process.cwd(), 'public/sitemap.xml');
                if (existsSync(p)) {
                    reply.type('application/xml');
                    return reply.send(readFileSync(p, 'utf-8'));
                }
            }
            if (url === '/robots.txt' || url.startsWith('/robots.txt?')) {
                const p = resolve(process.cwd(), 'public/robots.txt');
                if (existsSync(p)) {
                    reply.type('text/plain; charset=utf-8');
                    return reply.send(readFileSync(p, 'utf-8'));
                }
            }
            if (url === '/v1' || url.startsWith('/v1/') || url.startsWith('/v1?')) {
                return reply.code(404).send({
                    error: {
                        message: `Not found: ${url}`,
                        type: 'invalid_request_error',
                        param: null,
                        code: 404,
                    },
                });
            }
            if (url === '/api' || url.startsWith('/api/') || url.startsWith('/api?')) {
                return reply.code(404).send({ statusCode: 404, error: 'Not Found', message: 'Not Found' });
            }
            if (request.method === 'GET' || request.method === 'HEAD') {
                const md = await sendAgentMarkdownIfRequested(request, reply);
                if (md)
                    return md;
                return sendProdSpaHtml(url, request.method, reply);
            }
            return reply.code(404).send({ statusCode: 404, error: 'Not Found', message: 'Not Found' });
        });
    }
}
else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
        server: {
            middlewareMode: true,
            hmr: process.env.DISABLE_HMR !== 'true',
            watch: process.env.DISABLE_HMR === 'true' ? null : {},
        },
        appType: 'spa',
    });
    app.setNotFoundHandler(async (request, reply) => {
        const url = request.url || '/';
        if (url === '/v1' || url.startsWith('/v1/') || url.startsWith('/v1?')) {
            return reply.code(404).send({
                error: {
                    message: `Not found: ${url}`,
                    type: 'invalid_request_error',
                    param: null,
                    code: 404,
                },
            });
        }
        if (url === '/api' || url.startsWith('/api/') || url.startsWith('/api?')) {
            return reply.code(404).send({ statusCode: 404, error: 'Not Found', message: 'Not Found' });
        }
        const md = await sendAgentMarkdownIfRequested(request, reply);
        if (md)
            return md;
        const reqPath = url.split('?')[0] || '/';
        const isAssetOrModule = reqPath.startsWith('/@') ||
            reqPath.startsWith('/src/') ||
            reqPath.startsWith('/node_modules/') ||
            reqPath.startsWith('/assets/') ||
            reqPath.startsWith('/brand/') ||
            reqPath.startsWith('/fonts/') ||
            reqPath === '/manifest.webmanifest' ||
            reqPath === '/sw.js' ||
            reqPath === '/registerSW.js' ||
            /\.[a-z0-9]{1,16}$/i.test(reqPath);
        const accept = String(request.headers.accept ?? '*/*').toLowerCase();
        const wantsHtml = accept.includes('text/html') || accept.includes('*/*');
        if ((request.method === 'GET' || request.method === 'HEAD') && !isAssetOrModule && wantsHtml) {
            try {
                const indexPath = resolve(process.cwd(), 'index.html');
                const rawTemplate = readFileSync(indexPath, 'utf-8');
                const transformed = await vite.transformIndexHtml(url, rawTemplate);
                const brand = publicBrand();
                const html = applySeoToHtml(transformed, url, brand.name, brand.siteUrl);
                reply.header('Vary', 'Accept');
                reply.header('Content-Signal', CONTENT_SIGNAL_HEADER);
                reply.header('Cache-Control', 'no-cache');
                reply.type('text/html; charset=utf-8');
                return reply.send(request.method === 'HEAD' ? '' : html);
            }
            catch (err) {
                vite.ssrFixStacktrace(err);
                request.log.error(err);
            }
        }
        reply.hijack();
        vite.middlewares(request.raw, reply.raw, (err) => {
            if (reply.raw.writableEnded)
                return;
            if (err) {
                reply.raw.statusCode = 500;
                reply.raw.end('Internal Server Error');
                return;
            }
            reply.raw.statusCode = 404;
            reply.raw.end('Not Found');
        });
    });
}
const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '0.0.0.0';
await app.listen({ port, host });
console.log(`Native1API server listening on http://${host}:${port}`);
void ensureAppBootstrapped().catch((err) => {
    console.error('[bootstrap] initial lazy seed failed (will retry on request):', err);
});
startReservationExpiryJob();
startOpsMonitor();
startModelStatusPoller();
startProviderBalanceSyncJob();
startPaymentInvoiceExpiryJob();
try {
    const { startActivityLogMaintenance } = await import('./userActivityLog.js');
    startActivityLogMaintenance();
}
catch (error) {
    console.error('[activity-log] failed to start maintenance', error);
}
try {
    const { startSubscriptionNotificationJob } = await import('./subscriptions.js');
    startSubscriptionNotificationJob();
    console.log('Subscription expiry reminder job started');
}
catch (reason) {
    console.warn('Subscription expiry reminder job skipped', reason);
}
