/** Marks the middlewares cors() returns: app.use() places them right before optionsHandler */
export const CORS_MIDDLEWARE = Symbol.for('lyra.cors');
const list = (value, fallback) => value === undefined ? fallback : Array.isArray(value) ? value.join(', ') : value;
/** Adds a value to the Vary header, keeping the ones already there */
const addVary = (res, value) => {
    const current = res.getHeader('Vary');
    const values = (Array.isArray(current) ? current.join(',') : String(current !== null && current !== void 0 ? current : ''))
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean);
    if (!values.some((v) => v.toLowerCase() === value.toLowerCase() || v === '*'))
        values.push(value);
    res.setHeader('Vary', values.join(', '));
};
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
export function cors(options = {}) {
    var _a;
    const origin = (_a = options.origin) !== null && _a !== void 0 ? _a : '*';
    if (options.credentials && origin === '*') {
        throw new Error('cors(): credentials can\'t be used with the origin "*" (browsers refuse it): list the allowed origins');
    }
    const methods = list(options.methods, 'GET, POST, PUT, DELETE, PATCH');
    const headers = list(options.headers, 'Content-Type, Authorization');
    const exposed = options.exposedHeaders === undefined ? undefined : list(options.exposedHeaders, '');
    /** The Access-Control-Allow-Origin to send for a request (null: none), and whether it depends on the origin */
    const allowOrigin = (req) => {
        const requestOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
        if (origin === '*')
            return { value: '*', varies: false };
        if (typeof origin === 'function') {
            const answer = origin(requestOrigin, req);
            if (answer === true)
                return { value: requestOrigin !== null && requestOrigin !== void 0 ? requestOrigin : null, varies: true };
            if (typeof answer === 'string' && answer !== '')
                return { value: answer, varies: true };
            return { value: null, varies: true };
        }
        const allowed = Array.isArray(origin) ? origin : [origin];
        return { value: requestOrigin !== undefined && allowed.includes(requestOrigin) ? requestOrigin : null, varies: true };
    };
    const middleware = (req, res, next) => {
        const { value, varies } = allowOrigin(req);
        if (varies)
            addVary(res, 'Origin');
        if (value !== null) {
            res.setHeader('Access-Control-Allow-Origin', value);
            if (options.credentials)
                res.setHeader('Access-Control-Allow-Credentials', 'true');
            if (exposed)
                res.setHeader('Access-Control-Expose-Headers', exposed);
        }
        if (req.method === 'OPTIONS') {
            if (value !== null) {
                res.setHeader('Access-Control-Allow-Methods', methods);
                res.setHeader('Access-Control-Allow-Headers', headers);
                if (options.maxAge !== undefined)
                    res.setHeader('Access-Control-Max-Age', String(options.maxAge));
            }
            res.statusCode = 204;
            res.end();
            return;
        }
        next();
    };
    middleware[CORS_MIDDLEWARE] = true;
    return middleware;
}
//# sourceMappingURL=cors.js.map