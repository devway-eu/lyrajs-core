import { HTTP_STATUS, HttpException, TooManyRequestsException } from '@/core/errors';
import { logger as loggerSingleton } from '@/core/logger';

import { MemoryRateLimitStore, RateLimitHit, RateLimitStore } from './rateLimitStores';

import { Request, Response, NextFunction } from './serverTypes';

/**
 * What a limiter does when its store fails (Redis unreachable, or slower than storeTimeoutMs)
 * - "memory" (default): counts in memory for the outage (one warning), back to the store when it answers again.
 *   With N API processes, the limit is per process during the outage: up to N times the limit.
 * - "allow": lets requests through uncounted for the outage (one warning): no protection meanwhile
 * - "block": refuses requests with 503: a store outage becomes an outage of the route
 */
export type RateLimitStoreErrorMode = 'memory' | 'allow' | 'block';

export interface RateLimitOptions {
    windowMs: number;      // Time window in milliseconds
    max: number;           // Max requests per window
    message?: string;      // Custom error message
    statusCode?: number;   // HTTP status code (default: 429)
    keyGenerator?: (req: Request) => string; // Custom key generator
    skip?: (req: Request) => boolean; // Skip rate limiting for certain requests
    handler?: (req: Request, res: Response) => void | Response; // Custom handler when limit exceeded
    /** Where counters are kept (default: in memory, per process). See RedisRateLimitStore. rateLimit() only. */
    store?: RateLimitStore;
    /** When the store fails (default "memory"). rateLimit() only. */
    onStoreError?: RateLimitStoreErrorMode;
    /** A store slower than this counts as failed (default 500 ms). rateLimit() only. */
    storeTimeoutMs?: number;
    /** During an outage, how often the store is tried again (default 5000 ms). rateLimit() only. */
    storeRetryMs?: number;
}

/**
 * Default rate limit key: req.ip (set by the server from the trust proxy setting), or the socket address
 * Proxy headers are never read here: a client could set them to escape every limit.
 */
const clientKey = (req: Request): string => req.ip || req.socket?.remoteAddress || 'unknown';

const STORE_ERROR_MODES: RateLimitStoreErrorMode[] = ['memory', 'allow', 'block'];

const withTimeout = <T>(value: T | Promise<T>, ms: number): Promise<T> => {
    if (!(value instanceof Promise)) return Promise.resolve(value);
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
        timer.unref?.();
        value.then(
            (v) => { clearTimeout(timer); resolve(v); },
            (e) => { clearTimeout(timer); reject(e); }
        );
    });
};

/**
 * Builds the error thrown when a limit is exceeded (429 by default, or the configured statusCode)
 */
function limitExceeded(message: string, statusCode: number, retryAfter: number): HttpException {
    const error = new TooManyRequestsException(message, retryAfter);
    if (statusCode !== 429) error.status = statusCode as HttpException['status'];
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
export function rateLimit(options: RateLimitOptions) {
    const {
        windowMs,
        max,
        message = 'Too many requests, please try again later.',
        statusCode = 429,
        // Default: the client address (req.ip, from the trust proxy setting), never a header the client sent
        keyGenerator = clientKey,
        skip = () => false,
        handler,
        onStoreError = 'memory',
        storeTimeoutMs = 500,
        storeRetryMs = 5000
    } = options;

    if (!STORE_ERROR_MODES.includes(onStoreError)) {
        throw new Error(`rateLimit: invalid onStoreError ${JSON.stringify(onStoreError)} ("memory", "allow" or "block")`);
    }

    const store: RateLimitStore = options.store ?? new MemoryRateLimitStore();
    const usesMemoryOnly = store instanceof MemoryRateLimitStore;

    // Outage state: while the store fails, it's only tried again every storeRetryMs
    let outage = false;
    let retryAt = 0;
    let fallback: MemoryRateLimitStore | null = null;

    const count = async (key: string): Promise<RateLimitHit | null> => {
        if (usesMemoryOnly) return store.increment(key, windowMs) as RateLimitHit;

        if (!outage || Date.now() >= retryAt) {
            try {
                const result = await withTimeout(store.increment(key, windowMs), storeTimeoutMs);
                if (outage) {
                    outage = false;
                    fallback?.destroy();
                    fallback = null;
                    loggerSingleton.info('Rate limit: store is back, counting in it again');
                }
                return result;
            } catch (error) {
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

        if (onStoreError === 'allow') return null;
        if (onStoreError === 'block') {
            throw new HttpException('Service temporarily unavailable', HTTP_STATUS.SERVICE_UNAVAILABLE);
        }
        fallback ??= new MemoryRateLimitStore();
        return fallback.increment(key, windowMs);
    };

    const middleware = async (req: Request, res: Response, next: NextFunction) => {
        // Skip if skip function returns true
        if (skip(req)) {
            return next();
        }

        const key = keyGenerator(req);
        const hit = await count(key);
        if (hit === null) return next();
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
    (middleware as any).store = store;
    (middleware as any).resetKey = async (key: string) => {
        fallback?.reset(key);
        await store.reset(key);
    };
    (middleware as any).resetAll = async () => {
        fallback?.resetAll();
        await store.resetAll();
    };

    return middleware;
}

/**
 * Create a rate limiter with sliding window algorithm
 * More accurate but slightly more expensive
 */
export function rateLimitSliding(options: RateLimitOptions) {
    const {
        windowMs,
        max,
        message = 'Too many requests, please try again later.',
        statusCode = 429,
        keyGenerator = clientKey,
        skip = () => false,
        handler
    } = options;

    // Store request timestamps for sliding window
    const store = new Map<string, number[]>();

    const middleware = (req: Request, res: Response, next: NextFunction) => {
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
            } else {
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
            } else {
                store.set(key, validRequests);
            }
        }
    }, windowMs);
    // Doesn't keep a script's process alive (F14)
    cleanupInterval.unref?.();

    // Attach utilities
    (middleware as any).store = store;
    (middleware as any).resetKey = (key: string) => store.delete(key);
    (middleware as any).resetAll = () => store.clear();
    (middleware as any).destroy = () => clearInterval(cleanupInterval);

    return middleware;
}
