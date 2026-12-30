import { RateLimitStore } from './rateLimitStores.js';
import { Request, Response, NextFunction } from './serverTypes.js';
/**
 * What a limiter does when its store fails (Redis unreachable, or slower than storeTimeoutMs)
 * - "memory" (default): counts in memory for the outage (one warning), back to the store when it answers again.
 *   With N API processes, the limit is per process during the outage: up to N times the limit.
 * - "allow": lets requests through uncounted for the outage (one warning): no protection meanwhile
 * - "block": refuses requests with 503: a store outage becomes an outage of the route
 */
export type RateLimitStoreErrorMode = 'memory' | 'allow' | 'block';
export interface RateLimitOptions {
    windowMs: number;
    max: number;
    message?: string;
    statusCode?: number;
    keyGenerator?: (req: Request) => string;
    skip?: (req: Request) => boolean;
    handler?: (req: Request, res: Response) => void | Response;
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
export declare function rateLimit(options: RateLimitOptions): (req: Request, res: Response, next: NextFunction) => Promise<void | Response>;
/**
 * Create a rate limiter with sliding window algorithm
 * More accurate but slightly more expensive
 */
export declare function rateLimitSliding(options: RateLimitOptions): (req: Request, res: Response, next: NextFunction) => void | Response;
