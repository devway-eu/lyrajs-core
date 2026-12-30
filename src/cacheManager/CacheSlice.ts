import { capitalize } from "@/core/utils"

import { cacheAccessor } from "./CacheAccessor"
import { CacheHookResult, CacheSchemaEntry, CacheSchemaType, KeyBuilderArgs, SliceConfigType } from "./types"

class CacheSlice {
  hooks: Record<string, (...keys: string[]) => Promise<CacheHookResult>>
  schemas: CacheSchemaType
  private name: string
  private keysPrefix: string
  private DefaultTTL: number
  private accessor = cacheAccessor

  constructor(config: SliceConfigType) {
    this.name = config.name
    this.keysPrefix = config.keysPrefix ?? ""
    // TTL strings are checked here, so an invalid one ("2h") fails at startup instead of caching forever
    this.DefaultTTL = typeof config.DefaultTTL === "string" ? this.accessor.strToTTL(config.DefaultTTL) : config.DefaultTTL
    for (const schema of Object.values(config.schema)) {
      if (typeof schema.ttl === "string") this.accessor.strToTTL(schema.ttl)
    }
    this.schemas = Object.fromEntries(Object.entries(config.schema).map(([schemaName, schema]) => [schemaName, schema]))
    this.hooks = Object.fromEntries(
      Object.entries(config.schema).map(([schemaName, schema]) => {
        const hookName = `use${capitalize(schemaName)}Cache`
        return [hookName, this.createHook(schema)]
      })
    )
  }

  /**
   * Deletes keys as given (not built from a schema: see invalidateEntry)
   * @returns {Promise<number>} - Number of keys deleted
   */
  public async invalidate(...keys: string[]) {
    return await this.accessor.delete(...keys)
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
  public keyOf(schemaName: string, ...args: KeyBuilderArgs): string {
    const schema = this.schemas[schemaName]
    if (!schema) {
      throw new Error(`Cache slice "${this.name}": no schema "${schemaName}" (${Object.keys(this.schemas).join(", ")})`)
    }
    return this.buildKey(schema, args)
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
  public async invalidateEntry(schemaName: string, ...args: KeyBuilderArgs): Promise<number> {
    return await this.accessor.delete(this.keyOf(schemaName, ...args))
  }

  private buildKey(schema: CacheSchemaEntry, args: KeyBuilderArgs): string {
    return `${this.keysPrefix ? `${this.keysPrefix}:` : ""}${this.name}:${schema.keyBuilder(...args)}`
  }

  private createHook(schema: CacheSchemaEntry) {
    return async (...args: (string | number)[]) => {
      const ttl = schema.ttl
        ? typeof schema.ttl === "string"
          ? this.accessor.strToTTL(schema.ttl)
          : schema.ttl
        : this.DefaultTTL
      const key = this.buildKey(schema, args)
      return {
        cachedData: (await this.accessor.get(key)) ?? null,
        dataKey: key,
        setCachedData: async (data: any) => await this.accessor.set(key, data, ttl),
        invalidateCachedData: async () => await this.accessor.delete(key)
      }
    }
  }
}

export const createCacheSlice = (config: SliceConfigType) => new CacheSlice(config)
export const invalidateCache = async (...keys: string[]) => await cacheAccessor.delete(...keys)
