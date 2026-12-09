import { pickProviderSecrets } from './providerKeys.js';
const CHECK_EVERY_MS = 60_000;
const FAIL_STREAK_ALERT = 2;
let timer = null;
let healthFailStreak = 0;
let lastPoolAlertAt = 0;
async function checkLocalHealth() {
    const port = Number(process.env.PORT) || 3000;
    const host = process.env.HOST === '0.0.0.0' ? '127.0.0.1' : (process.env.HOST ?? '127.0.0.1');
    const started = Date.now();
    try {
        const response = await fetch(`http://${host}:${port}/api/health`, {
            signal: AbortSignal.timeout(5_000),
        });
        const latencyMs = Date.now() - started;
        if (!response.ok) {
            healthFailStreak += 1;
            if (healthFailStreak >= FAIL_STREAK_ALERT) {
                console.warn(`[ops-monitor] Health check failed with status ${response.status} (streak: ${healthFailStreak})`);
            }
            return;
        }
        if (latencyMs > 3_000) {
            console.warn(`[ops-monitor] Health check slow: ${latencyMs}ms`);
        }
        healthFailStreak = 0;
    }
    catch (reason) {
        healthFailStreak += 1;
        if (healthFailStreak >= FAIL_STREAK_ALERT) {
            console.warn(`[ops-monitor] Health check request failed (streak: ${healthFailStreak}):`, reason);
        }
    }
}
async function checkProviderPools() {
    const now = Date.now();
    // Don't spam more than once / 10 min for pool exhaustion.
    if (now - lastPoolAlertAt < 10 * 60_000)
        return;
    const critical = ['apinex'];
    const counts = await Promise.all(critical.map(async (provider) => (await pickProviderSecrets(provider)).length));
    const empty = critical.filter((_, idx) => counts[idx] === 0);
    if (empty.length === 0)
        return;
    lastPoolAlertAt = now;
    console.warn(`[ops-monitor] Critical provider pool empty: ${empty.join(', ')}`);
}
export function startOpsMonitor() {
    if (timer)
        return;
    setTimeout(() => {
        void checkLocalHealth();
        void checkProviderPools();
    }, 15_000).unref?.();
    timer = setInterval(() => {
        void checkLocalHealth();
        void checkProviderPools();
    }, CHECK_EVERY_MS);
    timer.unref?.();
}
