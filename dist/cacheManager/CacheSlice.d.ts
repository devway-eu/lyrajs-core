import { CacheHookResult, CacheSchemaType, KeyBuilderArgs, SliceConfigType } from "./types.js";
declare class CacheSlice {
    hooks: Record<string, (...keys: string[]) => Promise<CacheHookResult>>;
    schemas: CacheSchemaType;
    private name;
    private keysPrefix;
    private DefaultTTL;
    private accessor;
    constructor(config: SliceConfigType);
    /**
     * Deletes keys as given (not built from a schema: see invalidateEntry)
     * @returns {Promise<number>} - Number of keys deleted
     */
    invalidate(...keys: string[]): Promise<number>;
    /**
     * The full key a schema's hook stores its value under: `[keysPrefix:]<slice name>:<keyBuilder(args)>`
     * (schemas.x.keyBuilder answers only its own part)
     * @param {string} schemaName - Schema name, as in the slice config (e.g. "allPosts" for useAllPostsCache)
     * @param {...(string | number | null | undefined)} args - The hook's arguments
     * @returns {string} - The key, for invalidateCache() or the cache accessor
     * @throws {Error} - If the slice has no such schema
     * @example
     * postSlice.keyOf("byId", 42) // "post:42"
     */
    keyOf(schemaName: string, ...args: KeyBuilderArgs): string;
    /**
     * Deletes the entry a schema's hook stored for these arguments (the same as the hook's invalidateCachedData())
     * @param {string} schemaName - Schema name, as in the slice config
     * @param {...(string | number | null | undefined)} args - The hook's arguments
     * @returns {Promise<number>} - Number of keys deleted (0 or 1; 0 while Redis is unreachable, then replayed)
     * @throws {Error} - If the slice has no such schema
     * @example
     * await postSlice.invalidateEntry("allPosts")
     * await postSlice.invalidateEntry("byId", 42)
     */
    invalidateEntry(schemaName: string, ...args: KeyBuilderArgs): Promise<number>;
    private buildKey;
    private createHook;
}
export declare const createCacheSlice: (config: SliceConfigType) => CacheSlice;
export declare const invalidateCache: (...keys: string[]) => Promise<number>;
export {};
