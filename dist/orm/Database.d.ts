/**
 * Connections the pool may open, from `pool_size` in database.yaml (usually `"%env(DB_POOL_SIZE)%"`)
 * Missing or empty (an unset env variable reads as "") means the default, 10. Any other value must be a positive
 * integer: a wrong value stops the app at startup rather than running with a pool size nobody chose.
 * @param {unknown} value - The configured value (a string from the env, or a YAML number)
 * @returns {number} - The pool's connectionLimit
 * @throws {Error} - If the value isn't a positive integer
 */
export declare function resolvePoolSize(value: unknown): number;
/**
 * MySQL database connection pool
 * Configured from database.yaml settings with connection pooling enabled (pool_size connections, default 10)
 * Features keep-alive connections and unlimited queue for reliability. socket_path, ssl and
 * allow_public_key_retrieval set how it reaches the server (see createDatabasePool)
 * @example
 * import { db } from '@lyra-js/core'
 * const [rows] = await db.query('SELECT * FROM users WHERE id = ?', [userId])
 */
export declare const db: import("mysql2/promise").Pool;
