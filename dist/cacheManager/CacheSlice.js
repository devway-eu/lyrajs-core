import { capitalize } from "../utils/index.js";
import { cacheAccessor } from "./CacheAccessor.js";
class CacheSlice {
    constructor(config) {
        var _a;
        this.accessor = cacheAccessor;
        this.name = config.name;
        this.keysPrefix = (_a = config.keysPrefix) !== null && _a !== void 0 ? _a : "";
        // TTL strings are checked here, so an invalid one ("2h") fails at startup instead of caching forever
        this.DefaultTTL = typeof config.DefaultTTL === "string" ? this.accessor.strToTTL(config.DefaultTTL) : config.DefaultTTL;
        for (const schema of Object.values(config.schema)) {
            if (typeof schema.ttl === "string")
                this.accessor.strToTTL(schema.ttl);
        }
        this.schemas = Object.fromEntries(Object.entries(config.schema).map(([schemaName, schema]) => [schemaName, schema]));
        this.hooks = Object.fromEntries(Object.entries(config.schema).map(([schemaName, schema]) => {
            const hookName = `use${capitalize(schemaName)}Cache`;
            return [hookName, this.createHook(schema)];
        }));
    }
    /**
     * Deletes keys as given (not built from a schema: see invalidateEntry)
     * @returns {Promise<number>} - Number of keys deleted
     */
    async invalidate(...keys) {
        return await this.accessor.delete(...keys);
    }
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
    keyOf(schemaName, ...args) {
        const schema = this.schemas[schemaName];
        if (!schema) {
            throw new Error(`Cache slice "${this.name}": no schema "${schemaName}" (${Object.keys(this.schemas).join(", ")})`);
        }
        return this.buildKey(schema, args);
    }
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
    async invalidateEntry(schemaName, ...args) {
        return await this.accessor.delete(this.keyOf(schemaName, ...args));
    }
    buildKey(schema, args) {
        return `${this.keysPrefix ? `${this.keysPrefix}:` : ""}${this.name}:${schema.keyBuilder(...args)}`;
    }
    createHook(schema) {
        return async (...args) => {
            var _a;
            const ttl = schema.ttl
                ? typeof schema.ttl === "string"
                    ? this.accessor.strToTTL(schema.ttl)
                    : schema.ttl
                : this.DefaultTTL;
            const key = this.buildKey(schema, args);
            return {
                cachedData: (_a = (await this.accessor.get(key))) !== null && _a !== void 0 ? _a : null,
                dataKey: key,
                setCachedData: async (data) => await this.accessor.set(key, data, ttl),
                invalidateCachedData: async () => await this.accessor.delete(key)
            };
        };
    }
}
export const createCacheSlice = (config) => new CacheSlice(config);
export const invalidateCache = async (...keys) => await cacheAccessor.delete(...keys);
//# sourceMappingURL=CacheSlice.js.map