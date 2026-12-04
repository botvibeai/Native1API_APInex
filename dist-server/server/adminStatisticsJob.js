import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { dbPath } from './db.js';
const FRESH_MS = 60_000;
const STALE_MAX_MS = 10 * 60 * 1000;
export const WORKER_TIMEOUT_MS = 20_000;
const cache = new Map();
const inflight = new Map();
let statsChain = Promise.resolve();
function workerUrl() {
    const js = new URL('./adminStatistics.worker.js', import.meta.url);
    if (existsSync(fileURLToPath(js)))
        return js;
    return new URL('./adminStatistics.worker.ts', import.meta.url);
}
function runWorker(kind, input, timeoutMs = WORKER_TIMEOUT_MS, onTimeout) {
    const url = workerUrl();
    const execArgv = url.pathname.endsWith('.ts') ? ['--import', 'tsx'] : [];
    return new Promise((resolve, reject) => {
        const worker = new Worker(url, {
            workerData: { kind, input },
            execArgv,
            env: { ...process.env, DB_PATH: dbPath, STATS_WORKER: '1' },
        });
        let settled = false;
        const timer = setTimeout(() => {
            onTimeout?.();
            finish(new Error(`Statistics worker execution timed out after ${Math.round(timeoutMs / 1000)}s`));
        }, timeoutMs);
        if (typeof timer.unref === 'function') {
            timer.unref();
        }
        const finish = (error, data) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            void worker.terminate();
            if (error)
                reject(error);
            else
                resolve(data);
        };
        worker.once('message', (message) => {
            if (message?.ok)
                finish(undefined, message.data);
            else
                finish(new Error(message?.error || 'Could not load statistics'));
        });
        worker.once('error', (error) => finish(error));
        worker.once('exit', (code) => {
            if (!settled && code !== 0)
                finish(new Error(`Statistics worker exited with code ${code}`));
        });
    });
}
function triggerBackgroundRefresh(kind, input, key) {
    if (inflight.has(key))
        return;
    const job = new Promise((resolve, reject) => {
        statsChain = statsChain
            .catch(() => undefined)
            .then(() => runWorker(kind, input, WORKER_TIMEOUT_MS, () => inflight.delete(key)))
            .then(resolve, reject);
    })
        .then((data) => {
        const now = Date.now();
        cache.set(key, { data, freshUntil: now + FRESH_MS, staleUntil: now + STALE_MAX_MS });
        return data;
    })
        .finally(() => {
        inflight.delete(key);
    });
    inflight.set(key, job);
}
function cached(kind, input) {
    const key = `${kind}:${JSON.stringify(input ?? {})}`;
    const now = Date.now();
    const hit = cache.get(key);
    if (hit) {
        if (now < hit.freshUntil) {
            return Promise.resolve(hit.data);
        }
        if (now < hit.staleUntil) {
            triggerBackgroundRefresh(kind, input, key);
            return Promise.resolve(hit.data);
        }
    }
    const pending = inflight.get(key);
    if (pending)
        return pending;
    triggerBackgroundRefresh(kind, input, key);
    return inflight.get(key);
}
/** Heavy statistics scans run off the API thread and never take a write lock. */
export function buildAdminStatisticsOffThread(input) {
    return cached('overview', input);
}
export function buildModelUsageStatsOffThread(input) {
    return cached('models', input);
}
