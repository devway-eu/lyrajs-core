import 'reflect-metadata';
import * as http from "http";
import { HttpMethod, IRouter, MatchedRoute, Middleware, NextFunction, ParsedQuery, Request, Response, RouteHandler, RouteParams, UseOptions } from '../server/index.js';
import type { AppRouteOptions, RouteUploadOptions } from './serverTypes.js';
import { AuthChecks } from '../security/AccessControl.js';
import { Scheduler, SchedulerOptions } from '../scheduler/index.js';
import { CacheManagerOptions } from "../cacheManager/CacheAccessor.js";
/** Main HTTP server class with routing, middleware, and dependency injection */
declare class LyraServer {
    private routes;
    private middlewares;
    private diContainer;
    private basePath;
    private settings;
    private scheduler?;
    private controllersLoaded;
    private servicesRegistered;
    private schedulerEnabled;
    /** Compiled `trust proxy` setting (see clientIp.ts) */
    private trustProxy;
    /** The HTTP server listen() started, and its open connections (for close()) */
    private httpServer;
    private connections;
    private closing;
    /** The legacy res.send() deprecation is logged once per process */
    private static warnedLegacySend;
    /** Classes warned as injected only because they are exported (once per class) */
    private static warnedDiscovery;
    /** The "proxy header while trust proxy is off" warning is logged once per process */
    private static warnedUntrustedProxyHeader;
    constructor();
    /**
     * Set application setting
     * @param {string} key - Setting key
     * @param {any} value - Setting value
     * @returns {this} - Server instance for chaining
     * @example
     * app.setSetting('trust proxy', 1)              // behind one proxy (nginx): client IP from X-Forwarded-For
     * app.setSetting('trust proxy', 'loopback')     // proxies on this machine
     * app.setSetting('client ip header', 'x-real-ip') // a proxy that sets X-Real-IP instead
     * app.setSetting('request max size', '50mb')
     * app.setSetting('ssr', { engine: 'ejs', templates: './templates' })
     */
    setSetting(key: string, value: any): this;
    /**
     * Get application setting
     * @param {string} key - Setting key
     * @returns {any} - Setting value
     */
    getSetting(key: string): any;
    /**
     * Enable the scheduler system
     * Automatically discovers and runs jobs with @Schedule({ enabled: true })
     * @param {SchedulerOptions} [options] - Scheduler configuration options
     * @returns {this} - Server instance for chaining
     * @example
     * app.enableScheduler()
     * app.enableScheduler({ timezone: 'America/New_York' })
     */
    enableScheduler(options?: SchedulerOptions): this;
    /**
     * Get the scheduler instance (if enabled)
     * @returns {Scheduler | undefined} - Scheduler instance
     */
    getScheduler(): Scheduler | undefined;
    /**
     * Checks applied whenever a token authenticates: requests (inside authentication, so access_control and
     * isAuthenticated see the result), AccessControl.authenticateToken() and authenticateRefreshToken()
     * - isUserActive(user, context): false when the account can't sign in (deleted, banned...)
     * - isSessionActive(claims, user, context): false when the token's session has ended (claims from
     *   AccessControl.getNewToken(user, { sessionId }))
     * A refused token counts as signed out (401 on protected routes). A check that throws answers 503
     * (ServiceUnavailableException, logged once per outage): clients keep their session and retry.
     * isSessionActive runs on every authenticated request (usually one query). LyraJS caches nothing, so a
     * revocation takes effect at once; an app may cache its own answer briefly (see the example).
     * @param {AuthChecks} checks - isUserActive / isSessionActive (sync or async)
     * @returns {this} - Server instance for chaining
     * @example
     * app.useAuthChecks({
     *   isUserActive: (user) => !user.deleted_at,
     *   isSessionActive: (claims, user) => sessionService.isActive(user.id, claims.sessionId)
     * })
     *
     * // Optional: cache the answer for 30 s (a revocation then takes up to 30 s)
     * const recent = new Map<string, number>()
     * app.useAuthChecks({
     *   isSessionActive: async (claims, user) => {
     *     const key = `${user.id}:${claims.sessionId}`
     *     if ((recent.get(key) ?? 0) > Date.now()) return true
     *     const active = await sessionService.isActive(user.id, claims.sessionId)
     *     if (active) recent.set(key, Date.now() + 30_000)
     *     else recent.delete(key)
     *     return active
     *   }
     * })
     */
    useAuthChecks(checks: AuthChecks): this;
    /**
     * Enable the cache manager (Redis)
     * Initializes Redis connection and enables caching functionality
     * When disabled, all cache operations will silently return without error
     * Connection settings come from config/redis.yaml (path or host / port, username, password, db, tls)
     * @param {CacheManagerOptions} [options] - Overrides redis.yaml's cache_prefix, on_reconnect, replay_queue_size
     * @returns {this} - Server instance for chaining
     * @example
     * app.useCacheManager()
     * app.useCacheManager({ onReconnect: "clear" })
     */
    useCacheManager(options?: CacheManagerOptions): this;
    /**
     * Load controllers asynchronously
     * @returns {Promise<void>}
     */
    private loadControllersAsync;
    /**
     * Register a global middleware (optionally for a path) or mount a router
     * Global middlewares run before routing, in order. Without placement options a middleware is appended; the
     * built-in cors() is placed right before optionsHandler, so it answers preflights itself.
     * @param {string | Middleware | IRouter} pathOrHandler - Path, middleware, or router
     * @param {Middleware | IRouter | UseOptions} [handlerOrOptions] - Middleware or router (after a path), or options
     * @param {UseOptions} [options] - name, and one of before / after (a middleware's name) / first
     * @returns {this} - Server instance for chaining
     * @throws {Error} - An unknown before / after name, a name already used, or several placements
     * @example
     * app.use(cors({ origin: ["https://app.example.com"], credentials: true })) // right before optionsHandler
     * app.use(activeSession, { name: "activeSession", after: "accessMiddleware" })
     * app.use("/admin", adminOnly, { before: "multipartMiddleware" })
     */
    use(pathOrHandler: string | Middleware | IRouter, handlerOrOptions?: Middleware | IRouter | UseOptions, options?: UseOptions): this;
    /**
     * Names of the global middlewares, in the order they run ("<anonymous>" for unnamed ones)
     * @returns {string[]} - Names
     */
    getMiddlewareNames(): string[];
    /**
     * Removes a global middleware by name (a built-in, e.g. "optionsHandler", or one named with app.use)
     * @param {string} name - Middleware name
     * @returns {this} - Server instance for chaining
     * @throws {Error} - When no middleware has that name
     */
    removeMiddleware(name: string): this;
    private indexOfMiddleware;
    /**
     * Inserts a global middleware: first, before / after a named one, right before optionsHandler for the built-in
     * cors() without placement options, appended otherwise
     */
    private placeMiddleware;
    /**
     * Serve static files from a directory with security protection against directory traversal
     * @param {string} urlPrefix - URL path prefix (e.g., '/public', '/static', '/assets')
     * @param {object} [options] - Static file serving options
     * @param {string} [options.root='public'] - Root directory to serve files from (relative to project root)
     * @param {number} [options.maxAge=0] - Cache-Control max-age in seconds
     * @param {string[]} [options.allowedExtensions] - Array of allowed file extensions (e.g., ['.css', '.js', '.png'])
     * @param {'allow'|'deny'|'ignore'} [options.dotfiles='deny'] - How to handle dotfiles
     * @returns {this} - Server instance for chaining
     * @example
     * // Basic usage (serves from 'public' folder by default)
     * app.serveStatic('/public')
     *
     * // Custom root directory
     * app.serveStatic('/assets', { root: 'public/assets' })
     *
     * // With caching
     * app.serveStatic('/public', { maxAge: 86400 })
     *
     * // Important: In HTML templates, always use absolute paths with leading slash
     * // Correct:   <link rel="stylesheet" href="/assets/style/app.css" />
     * // Wrong:     <link rel="stylesheet" href="assets/style/app.css" />
     * // Or use <base href="/"> in your HTML head to make relative paths work from root
     */
    serveStatic(urlPrefix: string, options?: {
        root?: string;
        maxAge?: number;
        allowedExtensions?: string[];
        dotfiles?: 'allow' | 'deny' | 'ignore';
    }): this;
    private isRouter;
    private mountRouter;
    /**
     * Register a controller class with decorators
     * @param {Function} controller - Controller class to register
     * @param {string} [basePath=''] - Base path prefix
     * @returns {this} - Server instance for chaining
     */
    registerController(controller: Function, basePath?: string): this;
    getControllersAsync(controllersPath?: string): Promise<void>;
    getControllers(controllersPath?: string): this;
    /**
     * Register a service or repository - Works with single items or arrays
     *
     * For a single class:
     * @example
     * app.register(UserService);
     *
     * For multiple classes (bulk registration):
     * @example
     * app.register([UserService, EmailService, OrderService]);
     * app.register([UserRepository, OrderRepository]);
     *
     * For instances (third-party services, auto-detects name from constructor):
     * @example
     * const stripe = new Stripe(process.env.STRIPE_KEY);
     * app.register(stripe);  // Auto-registered as 'stripe'
     *
     * // Or provide custom name:
     * app.register(stripe, 'stripeService');
     *
     * // Then access in controllers/services:
     * this.stripe.charges.create(...)
     */
    register<T>(classOrInstanceOrArray: (new (...args: any[]) => T) | T | Array<new (...args: any[]) => any>, name?: string, type?: 'service' | 'repository'): this;
    /**
     * Extract property name from instance constructor
     * Stripe instance -> 'stripe', Redis instance -> 'redis'
     */
    private getPropertyNameFromInstance;
    /**
     * Auto-discover and register services and repositories from directories
     * @param {object} [options] - Registration options
     * @param {string} [options.services] - Services directory path (default: 'src/services')
     * @param {string} [options.repositories] - Repositories directory path (default: 'src/repositories')
     * @returns {Promise<this>} - Server instance for chaining
     * @example
     * await app.autoRegister();
     * await app.autoRegister({ services: 'src/services', repositories: 'src/repositories' });
     */
    autoRegister(options?: {
        services?: string;
        repositories?: string;
    }): Promise<this>;
    /**
     * Internal method to discover and register injectables from a directory
     * Convention-based: All classes in src/services are services, all in src/repositories are repositories
     * Decorators are optional but can be used for explicit typing
     */
    /**
     * Warns about routes that differ only by a trailing slash: with "strict routing" false (the default in 3.0) they
     * would match the same requests
     */
    private warnTrailingSlashCollisions;
    /**
     * Stops the app: the HTTP server stops accepting connections, in-flight requests get `timeout` ms to finish, then
     * the remaining connections (slow downloads, open WebSockets) are destroyed; the scheduler is stopped, the cache's
     * Redis connection and the database pool are closed. Idempotent; always resolves.
     * @param {{ timeout?: number }} [options] - timeout for in-flight requests (default 10000 ms)
     */
    close(options?: {
        timeout?: number;
    }): Promise<void>;
    private installSignalHandlers;
    /**
     * A registered service, repository or instance (mailer, logger, third-party libraries), from outside a request
     * Services are registered by listen() (or `await app.autoRegister()`): call it after.
     * @param {string | Function} nameOrClass - Property name ("userService") or class (UserService)
     * @returns {T} - The registered instance
     * @throws {Error} - Before registration, or for a name that isn't registered
     * @example
     * const server = await app.listen(port)
     * app.resolve<RealtimeService>("realtimeService").attach(server)
     */
    resolve<T = any>(nameOrClass: string | (new (...args: any[]) => T)): T;
    /** Legacy discovery: one deprecation warning per class, per process */
    private warnImplicit;
    /**
     * Register GET route
     * @param {string} path - Route path
     * @param {...RouteHandler[]} handlers - Route handlers
     * @returns {this} - Server instance for chaining
     */
    get(path: string, ...handlers: (RouteHandler | AppRouteOptions)[]): this;
    /**
     * Register POST route
     * @param {string} path - Route path
     * @param {...RouteHandler[]} handlers - Route handlers
     * @returns {this} - Server instance for chaining
     */
    post(path: string, ...handlers: (RouteHandler | AppRouteOptions)[]): this;
    /**
     * Register PUT route
     * @param {string} path - Route path
     * @param {...RouteHandler[]} handlers - Route handlers
     * @returns {this} - Server instance for chaining
     */
    put(path: string, ...handlers: (RouteHandler | AppRouteOptions)[]): this;
    /**
     * Register DELETE route
     * @param {string} path - Route path
     * @param {...RouteHandler[]} handlers - Route handlers
     * @returns {this} - Server instance for chaining
     */
    delete(path: string, ...handlers: (RouteHandler | AppRouteOptions)[]): this;
    /**
     * Register PATCH route
     * @param {string} path - Route path
     * @param {...RouteHandler[]} handlers - Route handlers
     * @returns {this} - Server instance for chaining
     */
    patch(path: string, ...handlers: (RouteHandler | AppRouteOptions)[]): this;
    /**
     * Register OPTIONS route
     * @param {string} path - Route path
     * @param {...RouteHandler[]} handlers - Route handlers
     * @returns {this} - Server instance for chaining
     */
    options(path: string, ...handlers: (RouteHandler | AppRouteOptions)[]): this;
    addRoute(method: HttpMethod, path: string, handlers: RouteHandler[], parserType?: 'json' | 'xml' | 'urlencoded' | 'raw', upload?: RouteUploadOptions): void;
    pathToRegex(path: string): RegExp;
    extractParamNames(path: string): string[];
    matchRoute(method: HttpMethod, pathname: string): MatchedRoute | null;
    private parseSizeToBytes;
    /**
     * Reads and parses a request body (JSON, XML, urlencoded, raw text), decoded once as UTF-8, and sets req.rawBody
     * (the bytes received). Multipart bodies are left to multipartMiddleware.
     * @throws {PayloadTooLargeException} - Over "request max size" (from Content-Length, or while reading): 413
     * @throws {ValidationException} - Malformed JSON / XML, or an XML DTD: 400
     */
    parseBody(req: Request, parserType?: 'json' | 'xml' | 'urlencoded' | 'raw'): Promise<any>;
    parseCookies(req: Request): {
        [key: string]: string;
    };
    createRequest(req: Request, params: RouteParams, query: ParsedQuery): Request;
    createResponse(res: Response, req?: Request): Response;
    private matchMiddlewarePath;
    /**
     * Check if a route handler needs parameter resolution
     * Returns true if the route has resolve config or @Param decorators
     */
    private needsParameterResolution;
    /**
     * Wrap a handler with automatic parameter resolution
     * Returns a new handler that resolves parameters before calling the original
     */
    private wrapHandlerWithParameterResolution;
    /**
     * Extract parameter names from a function signature
     * Works with compiled TypeScript code
     */
    private getParameterNames;
    /**
     * Resolve route handler parameters automatically
     * Supports both @Param decorators and route-level resolve configuration
     *
     * @example Using route-level resolve (recommended for compiled code):
     * @Get({ path: '/:user', resolve: { user: User } })
     * async getUser(req, res, next, user) { ... }
     *
     * @example Using @Param decorator (legacy):
     * @Get({ path: '/:userId' })
     * async getUser(req, res, @Param('userId', User) user) { ... }
     */
    private resolveParameters;
    /**
     * Find repository for a given entity type
     * User type → looks for userRepository
     */
    private findRepositoryForEntity;
    /**
     * Tells whether a response was sent (or started) on this request
     * @private
     */
    private isResponseSent;
    /**
     * Runs one step of a chain (global middleware, route middleware or route handler)
     * Resolves "next" when the step called next() and no response was sent, "sent" when the response was sent:
     * the chain must stop there, whatever next() did. next(error) rejects, unless the response was already sent:
     * then nothing can answer the error, so it is logged at debug level and the chain stops.
     * @returns {Promise<'next' | 'sent'>}
     * @private
     */
    private runStep;
    /**
     * Executes the global middlewares matching the path, in order
     * Stops as soon as one of them sends the response (F7)
     * @returns {Promise<boolean>} - True when a middleware sent the response (routing must be skipped)
     */
    executeMiddlewares(req: Request, res: Response, pathname: string): Promise<boolean>;
    /**
     * Executes route handlers (class middlewares, route middlewares, then the controller method), in order
     * Stops as soon as one of them sends the response: a middleware that answered keeps the route from running (F1)
     */
    private executeHandlers;
    /**
     * Client address of a request (`trust proxy`, `client ip header`)
     * Warns once per process when a request carries the proxy header while no proxy is trusted: behind a proxy, every
     * client would then share the proxy's address (one rate limit for all).
     * @private
     */
    private resolveIp;
    handleRequest(req: Request, res: Response, next?: NextFunction): Promise<void>;
    /**
     * Start HTTP server on specified port
     * @param {number|string} port - Port number to listen on
     * @param {(() => void) | ListenOptions} [callbackOrOptions] - Callback when the server starts, or options:
     *   callback, gracefulShutdown (true or { timeout, signals }: app.close() on SIGTERM / SIGINT, then exit)
     * @returns {Promise<http.Server>} - HTTP server instance
     * @example
     * await app.listen(port, { gracefulShutdown: true, callback: () => console.log("ready") })
     */
    listen(port: number | string, callbackOrOptions?: (() => void) | ListenOptions): Promise<http.Server>;
}
/** Options of app.listen() */
export interface ListenOptions {
    /** Called when the server listens */
    callback?: () => void;
    /**
     * app.close() on SIGTERM / SIGINT (container restarts, Ctrl+C), then the process exits. true: defaults
     * (timeout 10 s, SIGTERM and SIGINT)
     */
    gracefulShutdown?: boolean | {
        timeout?: number;
        signals?: NodeJS.Signals[];
    };
}
/**
 * Closes what the core opened (the database pool, the cache's Redis connection), so a script exits by itself
 * Idempotent. For an app, app.close() also stops the server and the scheduler.
 * @example
 * await doTheWork()
 * await shutdown()
 */
export declare function shutdown(): Promise<void>;
export declare function createServer(): LyraServer;
export {};
