import { IncomingMessage, ServerResponse } from 'http';
import { User } from '@/core/loader';
import { ParsedMultipartData } from './MultipartParser';

/** Supported HTTP methods */
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'OPTIONS';

/** Route methods including middleware */
export type RouteMethod = HttpMethod | 'USE';

/**
 * Next function for middleware chain control
 * @param {any} [err] - Optional error to pass to error handler
 * @returns {void}
 */
export type NextFunction = (err?: any) => void;

/** Route URL parameters extracted from path patterns */
export interface RouteParams {
    [key: string]: string;
}

/** Parsed query string parameters */
export interface ParsedQuery {
    [key: string]: string | string[] | undefined;
}

/** Enhanced HTTP Request with routing capabilities */
export interface Request extends IncomingMessage {
    url: string;
    originalUrl?: string;
    method: string;
    headers: IncomingMessage['headers'];
    params: RouteParams;
    query: ParsedQuery;
    body: any;
    /** The body's bytes as received (JSON, text, XML, urlencoded bodies; not multipart), e.g. to check a signature */
    rawBody?: Buffer;
    /**
     * In an error route (/error/<code>) reached through the error handler: the error thrown, with its message and
     * status (HttpException). Undefined when the route is requested directly. A 500's message can hold internal
     * details: show it only outside production.
     */
    error?: Error & { status?: number };
    cookies: { [key: string]: string };
    /** Client address: the socket's, or the one the trusted proxies forwarded (settings `trust proxy`, `client ip header`) */
    ip?: string;
    user?: typeof User | Partial<typeof User> | null;
    /** The verified token's claims (e.g. claims.sessionId), set with req.user by authentication */
    auth?: { claims: { [key: string]: any } };
    multipartData: ParsedMultipartData;
    _server?: any; // Internal reference to server for error handling
}

/** Enhanced HTTP Response with helper methods */
export interface Response extends ServerResponse {
    statusCode: number;
    setHeader(name: string, value: number | string | readonly string[]): this;
    end(cb?: (() => void) | undefined): this;
    end(chunk: any, cb?: (() => void) | undefined): this;
    end(chunk: any, encoding: BufferEncoding, cb?: (() => void) | undefined): this;
    /**
     * Send JSON response
     * @param {any} data - Data to send as JSON
     * @returns {Response} - The response, as the other answering methods (xml, html, text, send, redirect): a helper
     *   can `return res.status(403).json(...)` and its caller sees a truthy value
     */
    json: (data: any) => Response;
    /**
     * Send XML response
     * @param {any} data - Data to send as XML
     * @returns {Response}
     */
    xml: (data: any) => Response;
    /**
     * Send HTML response
     * @param {any} data - Data to send as HTML
     * @returns {Response}
     */
    html: (data: any) => Response;
    /**
     * Send plain text response
     * @param {any} data - Data to send as plain text
     * @returns {Response}
     */
    text: (data: any) => Response;
    /**
     * Send response data
     * @param {any} data - Data to send
     * @returns {Response}
     */
    send: (data: any) => Response;
    /**
     * Set HTTP status code
     * @param {number} code - HTTP status code
     * @returns {Response} - Response instance for chaining
     */
    status: (code: number) => Response;
    /**
     * Redirect to URL
     * @param {string} url - Target URL
     * @returns {Response} - The response
     */
    redirect(url: string): Response;
    /**
     * Redirect to URL with status code
     * @param {number} statusCode - HTTP redirect status code
     * @param {string} url - Target URL
     * @returns {Response} - The response
     */
    redirect(statusCode: number, url: string): Response;
    /**
     * Sends a stream and resolves when the response finished (Cache-Control: private, no-cache unless cacheControl,
     * maxAge or public are given). A stream error after the headers destroys the connection.
     */
    stream(readable: import('node:stream').Readable, options?: import('./fileResponse').StreamOptions): Promise<void>;
    /**
     * Sends a file and resolves when the response finished: type from the extension, Content-Length, Last-Modified,
     * single byte ranges (206 / 416, If-Range), If-Modified-Since (304), private caching by default. With `root`, a
     * path outside it is refused (403); a missing file is a 404.
     */
    sendFile(filePath: string, options?: import('./fileResponse').SendFileOptions): Promise<void>;
    /**
     * Set cookie
     * @param {string} name - Cookie name
     * @param {string} value - Cookie value
     * @param {CookieOptions} [options] - Cookie options
     * @returns {Response} - Response instance for chaining
     */
    cookie: (name: string, value: string, options?: CookieOptions) => Response;
    /**
     * Clear cookie
     * @param {string} name - Cookie name
     * @param {CookieOptions} [options] - Cookie options
     * @returns {Response} - Response instance for chaining
     */
    clearCookie: (name: string, options?: CookieOptions) => Response;
}

/** Cookie configuration options */
export interface CookieOptions {
    maxAge?: number;
    expires?: Date;
    path?: string;
    domain?: string;
    secure?: boolean;
    httpOnly?: boolean;
    sameSite?: 'Strict' | 'Lax' | 'None';
    partitioned?: boolean;
}

/**
 * What a middleware or route handler may return: nothing, or the response, since the methods that answer return it
 * (res.json(), send()..., the Controller helpers). The value is ignored; a promise is awaited.
 */
export type HandlerResult = void | Response | Promise<void | Response>;

/**
 * Middleware function signature
 * @param {Request} req - HTTP request object
 * @param {Response} res - HTTP response object
 * @param {NextFunction} next - Next middleware function
 * @returns {HandlerResult} - Nothing, or the response it answered with (`return res.status(403).json(...)`)
 */
export type Middleware = (
    req: Request | any,
    res: Response,
    next: NextFunction
) => HandlerResult;

/**
 * Route handler function signature
 * @param {Request} req - HTTP request object
 * @param {Response} res - HTTP response object
 * @param {NextFunction} next - Next function in chain
 * @returns {HandlerResult} - Nothing, or the response it answered with (`return res.json(...)`)
 */
export type RouteHandler = (
    req: Request,
    res: Response,
    next: NextFunction
) => HandlerResult;

/** Internal route structure (not exported to avoid conflict with Route decorator) */
interface Route {
    pattern: RegExp;
    paramNames: string[];
    handlers: RouteHandler[];
    parserType?: 'json' | 'xml' | 'urlencoded' | 'raw';
    upload?: RouteUploadOptions;
}

/** Routes registry organized by HTTP method and path */
export type Routes = Record<HttpMethod, Record<string, Route>>;

/** Matched route result */
export interface MatchedRoute {
    handlers: RouteHandler[];
    params: RouteParams;
    parserType?: 'json' | 'xml' | 'urlencoded' | 'raw';
    upload?: RouteUploadOptions;
}

/**
 * Multipart upload limits and storage. Sizes: bytes or strings ("20mb"); null: no limit.
 * Defaults: settings "upload max size" (50mb), "upload max file size" (20mb), "upload max files" (20).
 */
export interface MultipartUploadOptions {
    /** The whole multipart request */
    maxSize?: number | string | null;
    /** Each file */
    maxFileSize?: number | string | null;
    /** Number of files */
    maxFiles?: number | null;
    /** Number of non-file fields (default 1000) */
    maxFields?: number | null;
    /** Each non-file field's value (default 1mb) */
    maxFieldSize?: number | string | null;
    /**
     * "memory" (default): files[].data is a Buffer. "disk": files[].path is a temporary file (setting "upload dir",
     * default the OS temp folder), removed when the response finishes or the request fails / is aborted
     */
    storage?: 'memory' | 'disk';
}

/**
 * A route's upload option: limits, or a function of the request answering them, run after authentication and before
 * anything is read (e.g. the signed-in user's plan). It may throw an HttpException to refuse before reading.
 */
export type RouteUploadOptions = MultipartUploadOptions | ((req: Request) => MultipartUploadOptions | Promise<MultipartUploadOptions>);

/** Options of app.get / post / put / delete / patch / options (before the handlers) */
export interface AppRouteOptions {
    upload?: RouteUploadOptions;
    parserType?: 'json' | 'xml' | 'urlencoded' | 'raw';
}

/** CORS middleware configuration */
export interface CorsOptions {
    /**
     * Allowed origins: "*" (default, any origin), one origin, a list, or a function answering true (allowed), false
     * (not allowed) or the origin to send. A matching request origin is reflected, with Vary: Origin; no match: no
     * Access-Control-Allow-Origin at all.
     */
    origin?: string | string[] | ((origin: string | undefined, req: Request) => boolean | string);
    /** Access-Control-Allow-Methods (default: GET, POST, PUT, DELETE, PATCH) */
    methods?: string | string[];
    /** Access-Control-Allow-Headers (default: Content-Type, Authorization) */
    headers?: string | string[];
    /** Access-Control-Allow-Credentials (cookies): needs explicit origins, refused with "*" */
    credentials?: boolean;
    /** Access-Control-Max-Age, in seconds: how long a browser keeps a preflight answer */
    maxAge?: number;
    /** Access-Control-Expose-Headers: response headers browser code may read (e.g. Retry-After, X-RateLimit-*) */
    exposedHeaders?: string | string[];
}

/** Where app.use() places a global middleware (one of before, after, first), and its name */
export interface UseOptions {
    /** Name, to place other middlewares around it or remove it (getMiddlewareNames, removeMiddleware) */
    name?: string;
    /** Placed right before the middleware of that name (built-ins: optionsHandler, logger, httpRequestMiddleware,
     *  accessMiddleware, multipartMiddleware) */
    before?: string;
    /** Placed right after the middleware of that name */
    after?: string;
    /** Placed first, before every other global middleware */
    first?: boolean;
}

/** Router interface for modular routing */
export interface IRouter {
    /**
     * Get all routes from this router
     * @returns {RouterRoute[]} - Array of router routes
     */
    getRoutes(): RouterRoute[];
    mountPath?: string;
}

/** Router route definition */
export interface RouterRoute {
    method: RouteMethod;
    path: string;
    handlers: (RouteHandler | IRouter)[];
}

/** Path-specific middleware configuration */
export interface MiddlewareRoute {
    path: string;
    middleware: Middleware;
    /** Name (built-ins and middlewares given one with app.use(mw, { name })) */
    name?: string;
}
