import { CacheClient } from "../cacheManager/CacheAccessor.js";
/**
 * Result of counting one hit in a fixed window
 */
export interface RateLimitHit {
    /** Hits in the current window, this one included */
    count: number;
    /** When the current window ends (ms since epoch) */
    resetTime: number;
}
/**
 * Where rateLimit() keeps its counters (fixed window)
 * Methods may answer synchronously or with a promise.
 */
export interface RateLimitStore {
    /** Counts one hit for `key`; the first hit of a window starts it, for `windowMs` */
    increment(key: string, windowMs: number): RateLimitHit | Promise<RateLimitHit>;
    /** Forgets one key */
    reset(key: string): void | Promise<void>;
    /** Forgets every key of this store */
    resetAll(): void | Promise<void>;
}
/**
 * In-memory store (default): counters of one process, lost on restart
 */
export declare class MemoryRateLimitStore implements RateLimitStore {
    private store;
    private cleanupInterval;
    constructor();
    increment(key: string, windowMs: number): RateLimitHit;
    reset(key: string): void;
    resetAll(): void;
    destroy(): void;
}
export interface RedisRateLimitStoreOptions {
    /**
     * Name of this limiter's counters (required, unique): keys are `<namespace><prefix>:<key>`.
     * Several limiters on one Redis keyed on the same thing (an IP) would otherwise add up each other's counts.
     */
    prefix: string;
    /**
     * Redis client (ioredis), or a function answering it. Default: the cache manager's client
     * (app.useCacheManager() and config/redis.yaml), looked up at the first hit.
     */
    client?: CacheClient | (() => CacheClient | null);
    /** Key namespace (default "lyra:ratelimit:"), kept out of the cache manager's clear() */
    namespace?: string;
}
/**
 * Redis store: counters shared by every API process, kept across restarts (as long as Redis keeps them)
 * One atomic script per hit. Pair it with rateLimit's onStoreError for Redis outages.
 * @example
 * const signInLimit = rateLimit({
 *   windowMs: 15 * 60 * 1000,
 *   max: 5,
 *   store: new RedisRateLimitStore({ prefix: "sign-in" })
 * })
 */
export declare class RedisRateLimitStore implements RateLimitStore {
    private readonly keyPrefix;
    private readonly clientSource;
    constructor(options: RedisRateLimitStoreOptions);
    private client;
    increment(key: string, windowMs: number): Promise<RateLimitHit>;
    reset(key: string): Promise<void>;
    resetAll(): Promise<void>;
}
