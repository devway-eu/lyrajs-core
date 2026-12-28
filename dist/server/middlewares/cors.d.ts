import { CorsOptions, Middleware } from '../serverTypes.js';
/** Marks the middlewares cors() returns: app.use() places them right before optionsHandler */
export declare const CORS_MIDDLEWARE: unique symbol;
/**
 * CORS middleware
 * Placed right before optionsHandler by app.use() (unless a placement is given), so it answers preflights itself.
 * Sets its headers on every response, error answers included (the error handler keeps them).
 * @param {CorsOptions} options - origin (string, list or function; a matching origin is reflected with Vary: Origin,
 *   no match sends nothing), methods, headers, credentials, maxAge, exposedHeaders
 * @throws {Error} - credentials with the origin "*" (browsers refuse it)
 * @example
 * app.use(cors({
 *   origin: ["https://app.example.com", "https://admin.example.com"],
 *   credentials: true,
 *   exposedHeaders: ["Retry-After", "X-RateLimit-Limit", "X-RateLimit-Remaining"]
 * }))
 */
export declare function cors(options?: CorsOptions): Middleware;
