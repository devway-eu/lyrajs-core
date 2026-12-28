import { HTTP_STATUS, HttpException, TooManyRequestsException } from '../errors/index.js';
import { logger as loggerSingleton } from '../logger/index.js';
import { MemoryRateLimitStore } from './rateLimitStores.js';
/**
 * Default rate limit key: req.ip (set by the server from the trust proxy setting), or the socket address
 * Proxy headers are never read here: a client could set them to escape every limit.
 */
const clientKey = (req) => { var _a; return req.ip || ((_a = req.socket) === null || _a === void 0 ? void 0 : _a.remoteAddress) || 'unknown'; };
const STORE_ERROR_MODES = ['memory', 'allow', 'block'];
const withTimeout = (value, ms) => {
    if (!(value instanceof Promise))
        return Promise.resolve(value);
    return new Promise((resolve, reject) => {
        var _a;
        const timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
        (_a = timer.unref) === null || _a === void 0 ? void 0 : _a.call(timer);
        value.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
    });
};
/**
 * Builds the error thrown when a limit is exceeded (429 by default, or the configured statusCode)
 */
function limitExceeded(message, statusCode, retryAfter) {
    const error = new TooManyRequestsException(message, retryAfter);
    if (statusCode !== 429)
        error.status = statusCode;
    return error;
}
/**
 * Create a rate limiting middleware (fixed window)
 *
 * @param options - Rate limit configuration options
 * @returns Middleware function that enforces rate limiting
 *
 * @example
 * ```typescript
 * const limiter = rateLimit({
 *   windowMs: 15 * 60 * 1000, // 15 minutes
 *   max: 100, // Limit each IP to 100 requests per windowMs
 *   message: 'Too many requests, please try again later.'
 * });
 *
 * // Counters shared by every API process (Redis through the cache manager)
 * const signIn = rateLimit({ windowMs: 15 * 60 * 1000, max: 5, store: new RedisRateLimitStore({ prefix: 'sign-in' }) });
 *
 * app.use('/api', limiter);
 * ```
 */
export function rateLimit(options) {
    var _a;
    const { windowMs, max, message = 'Too many requests, please try again later.', statusCode = 429, 
    // Default: the client address (req.ip, from the trust proxy setting), never a header the client sent
    keyGenerator = clientKey, skip = () => false, handler, onStoreError = 'memory', storeTimeoutMs = 500, storeRetryMs = 5000 } = options;
    if (!STORE_ERROR_MODES.includes(onStoreError)) {
        throw new Error(`rateLimit: invalid onStoreError ${JSON.stringify(onStoreError)} ("memory", "allow" or "block")`);
    }
    const store = (_a = options.store) !== null && _a !== void 0 ? _a : new MemoryRateLimitStore();
    const usesMemoryOnly = store instanceof MemoryRateLimitStore;
    // Outage state: while the store fails, it's only tried again every storeRetryMs
    let outage = false;
    let retryAt = 0;
    let fallback = null;
    const count = async (key) => {
        if (usesMemoryOnly)
            return store.increment(key, windowMs);
        if (!outage || Date.now() >= retryAt) {
            try {
                const result = await withTimeout(store.increment(key, windowMs), storeTimeoutMs);
                if (outage) {
                    outage = false;
                    fallback === null || fallback === void 0 ? void 0 : fallback.destroy();
                    fallback = null;
                    loggerSingleton.info('Rate limit: store is back, counting in it again');
                }
                return result;
            }
            catch (error) {
                retryAt = Date.now() + storeRetryMs;
                if (!outage) {
                    outage = true;
                    const reason = error instanceof Error ? error.message : String(error);
                    const consequence = onStoreError === 'memory'
                        ? 'counting in-memory (per process) until it answers again'
                        : onStoreError === 'allow'
                            ? 'requests go through uncounted until it answers again'
                            : 'requests are refused (503) until it answers again';
                    loggerSingleton.warn(`Rate limit: store failed (${reason}), ${consequence}`);
                }
            }
        }
        if (onStoreError === 'allow')
            return null;
        if (onStoreError === 'block') {
            throw new HttpException('Service temporarily unavailable', HTTP_STATUS.SERVICE_UNAVAILABLE);
        }
        fallback !== null && fallback !== void 0 ? fallback : (fallback = new MemoryRateLimitStore());
        return fallback.increment(key, windowMs);
    };
    const middleware = async (req, res, next) => {
        // Skip if skip function returns true
        if (skip(req)) {
            return next();
        }
        const key = keyGenerator(req);
        const hit = await count(key);
        if (hit === null)
            return next();
        const { count: hits, resetTime } = hit;
        // Set rate limit headers
        const remaining = Math.max(0, max - hits);
        const resetTimeSeconds = Math.ceil(resetTime / 1000);
        res.setHeader('X-RateLimit-Limit', max.toString());
        res.setHeader('X-RateLimit-Remaining', remaining.toString());
        res.setHeader('X-RateLimit-Reset', resetTimeSeconds.toString());
        if (hits > max) {
            // Limit exceeded
            const retryAfter = Math.max(1, Math.ceil((resetTime - Date.now()) / 1000));
            res.setHeader('Retry-After', retryAfter.toString());
            if (handler) {
                // Custom handler
                return handler(req, res);
            }
            // Default handler: throw, so the route never runs (the error handler answers with retryAfter)
            throw limitExceeded(message, statusCode, retryAfter);
        }
        next();
    };
    // Attach store to middleware for testing/debugging
    middleware.store = store;
    middleware.resetKey = async (key) => {
        fallback === null || fallback === void 0 ? void 0 : fallback.reset(key);
        await store.reset(key);
    };
    middleware.resetAll = async () => {
        fallback === null || fallback === void 0 ? void 0 : fallback.resetAll();
        await store.resetAll();
    };
    return middleware;
}
/**
 * Create a rate limiter with sliding window algorithm
 * More accurate but slightly more expensive
 */
export function rateLimitSliding(options) {
    var _a;
    const { windowMs, max, message = 'Too many requests, please try again later.', statusCode = 429, keyGenerator = clientKey, skip = () => false, handler } = options;
    // Store request timestamps for sliding window
    const store = new Map();
    const middleware = (req, res, next) => {
        if (skip(req)) {
            return next();
        }
        const key = keyGenerator(req);
        const now = Date.now();
        const windowStart = now - windowMs;
        // Get or create request log for this key
        let requests = store.get(key) || [];
        // Remove expired timestamps
        requests = requests.filter(timestamp => timestamp > windowStart);
        // Add current request
        requests.push(now);
        store.set(key, requests);
        const count = requests.length;
        const remaining = Math.max(0, max - count);
        // Set rate limit headers
        res.setHeader('X-RateLimit-Limit', max.toString());
        res.setHeader('X-RateLimit-Remaining', remaining.toString());
        res.setHeader('X-RateLimit-Reset', Math.ceil((now + windowMs) / 1000).toString());
        if (count > max) {
            // Calculate retry after based on oldest request
            const oldestRequest = requests[0];
            const retryAfter = Math.ceil((oldestRequest + windowMs - now) / 1000);
            res.setHeader('Retry-After', retryAfter.toString());
            if (handler) {
                return handler(req, res);
            }
            else {
                // Default handler: throw, so the route never runs (the error handler answers with retryAfter)
                throw limitExceeded(message, statusCode, retryAfter);
            }
        }
        next();
    };
    // Cleanup old entries periodically
    const cleanupInterval = setInterval(() => {
        const now = Date.now();
        const windowStart = now - windowMs;
        for (const [key, requests] of store.entries()) {
            const validRequests = requests.filter(timestamp => timestamp > windowStart);
            if (validRequests.length === 0) {
                store.delete(key);
            }
            else {
                store.set(key, validRequests);
            }
        }
    }, windowMs);
    // Doesn't keep a script's process alive (F14)
    (_a = cleanupInterval.unref) === null || _a === void 0 ? void 0 : _a.call(cleanupInterval);
    // Attach utilities
    middleware.store = store;
    middleware.resetKey = (key) => store.delete(key);
    middleware.resetAll = () => store.clear();
    middleware.destroy = () => clearInterval(cleanupInterval);
    return middleware;
}
//# sourceMappingURL=rateLimit.js.map