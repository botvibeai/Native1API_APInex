import { getGatewayFairnessSettings } from './gatewayFairness.js';
import { getAccountRpm } from './rpmPlans.js';
function createAbortError(reason) {
    if (reason instanceof Error)
        return reason;
    return new DOMException('The operation was aborted', 'AbortError');
}
const MAX_QUEUE_WAIT_MS = 15_000;
let queue = [];
let activeSlots = 0;
/** Tuned so the queue only matters when the upstream is genuinely saturated. */
const MAX_CONCURRENT = 40;
function drainLocked() {
    while (activeSlots < MAX_CONCURRENT && queue.length > 0) {
        // Priority (subscriber) waiters jump ahead of free waiters. Within the
        // same class, dispatch order is FIFO — first come, first served.
        let index = queue.findIndex((waiter) => waiter.priority);
        if (index === -1)
            index = 0;
        const [waiter] = queue.splice(index, 1);
        activeSlots += 1;
        clearTimeout(waiter.timer);
        waiter.resolve();
    }
}
export async function acquireDispatchSlot(userId, opts) {
    if (opts?.signal?.aborted) {
        throw createAbortError(opts.signal.reason);
    }
    const settings = getGatewayFairnessSettings();
    if (activeSlots < MAX_CONCURRENT && queue.length === 0) {
        activeSlots += 1;
        return { waited: false, timedOut: false };
    }
    const hasPaidRpm = getAccountRpm(userId).source !== 'free';
    const priority = opts?.priority ?? (settings.subscriberPriority ? hasPaidRpm : false);
    return new Promise((resolve, reject) => {
        let timer;
        let onAbort;
        const cleanup = () => {
            if (opts?.signal && onAbort) {
                opts.signal.removeEventListener('abort', onAbort);
                onAbort = undefined;
            }
        };
        if (opts?.signal) {
            if (opts.signal.aborted) {
                return reject(createAbortError(opts.signal.reason));
            }
            onAbort = () => {
                const index = queue.indexOf(waiter);
                if (index !== -1) {
                    queue.splice(index, 1);
                }
                clearTimeout(timer);
                cleanup();
                reject(createAbortError(opts?.signal?.reason));
            };
            opts.signal.addEventListener('abort', onAbort, { once: true });
        }
        const waiter = {
            userId,
            priority,
            resolve: () => {
                cleanup();
                resolve({ waited: true, timedOut: false });
            },
            reject: (reason) => {
                cleanup();
                reject(reason);
            },
            cleanup,
            timer: (timer = setTimeout(() => {
                cleanup();
                const index = queue.indexOf(waiter);
                if (index === -1)
                    return;
                queue.splice(index, 1);
                resolve({ waited: true, timedOut: true });
            }, opts?.waitTimeoutMs ?? MAX_QUEUE_WAIT_MS)),
            enqueuedAt: Date.now(),
        };
        queue.push(waiter);
        // A waiter may have been enqueued behind a drained slot window.
        drainLocked();
    });
}
export function releaseDispatchSlot() {
    if (activeSlots > 0)
        activeSlots -= 1;
    drainLocked();
}
/** Test/ops visibility: current queue depth and split. */
export function dispatchQueueStats() {
    return {
        active: activeSlots,
        maxConcurrent: MAX_CONCURRENT,
        waiting: queue.length,
        waitingPriority: queue.filter((waiter) => waiter.priority).length,
        oldestWaitMs: queue.length > 0 ? Date.now() - queue[0].enqueuedAt : 0,
    };
}
/** Test hook: reset all queue state. */
export function resetDispatchQueueForTests() {
    for (const waiter of queue) {
        clearTimeout(waiter.timer);
        waiter.cleanup?.();
        waiter.reject(new Error('queue reset'));
    }
    queue = [];
    activeSlots = 0;
}
