import { DatabaseConfig } from "../config/index.js";
import { createDatabasePool } from "./connectionOptions.js";
const DEFAULT_POOL_SIZE = 10;
/**
 * Connections the pool may open, from `pool_size` in database.yaml (usually `"%env(DB_POOL_SIZE)%"`)
 * Missing or empty (an unset env variable reads as "") means the default, 10. Any other value must be a positive
 * integer: a wrong value stops the app at startup rather than running with a pool size nobody chose.
 * @param {unknown} value - The configured value (a string from the env, or a YAML number)
 * @returns {number} - The pool's connectionLimit
 * @throws {Error} - If the value isn't a positive integer
 */
export function resolvePoolSize(value) {
    if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
        return DEFAULT_POOL_SIZE;
    }
    const size = typeof value === "number" ? value : typeof value === "string" && /^\s*\d+\s*$/.test(value) ? Number(value) : NaN;
    if (!Number.isSafeInteger(size) || size < 1) {
        throw new Error(`database.pool_size must be a positive integer (got ${JSON.stringify(value)})`);
    }
    return size;
}
const dbConfig = new DatabaseConfig().getConfig();
/**
 * MySQL database connection pool
 * Configured from database.yaml settings with connection pooling enabled (pool_size connections, default 10)
 * Features keep-alive connections and unlimited queue for reliability. socket_path, ssl and
 * allow_public_key_retrieval set how it reaches the server (see createDatabasePool)
 * @example
 * import { db } from '@lyra-js/core'
 * const [rows] = await db.query('SELECT * FROM users WHERE id = ?', [userId])
 */
export const db = createDatabasePool({
    host: dbConfig.host,
    port: dbConfig.port ? Number(dbConfig.port) : 3306,
    user: dbConfig.user,
    password: dbConfig.password,
    database: dbConfig.name,
    waitForConnections: true,
    connectionLimit: resolvePoolSize(dbConfig.pool_size),
    queueLimit: 0,
    enableKeepAlive: true,
    keepAliveInitialDelay: 0
}, dbConfig);
//# sourceMappingURL=Database.js.map