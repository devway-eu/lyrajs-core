import 'reflect-metadata';
import * as http from "http";
import * as fs from "fs";
import * as path from "path";
import {accessMiddleware, errorHandler, httpRequestMiddleware} from "@/core/middlewares"
import {Config} from "@/core/config"
import {
  Controller,
  CookieOptions,
  DIContainer,
  getParamMetadata,
  getRoutePrefix,
  getRoutes,
  HttpMethod,
  IRouter,
  logger,
  MatchedRoute,
  Middleware,
  MiddlewareRoute,
  multipartMiddleware,
  NextFunction,
  optionsHandler,
  ParamMetadata,
  ParsedQuery,
  Request,
  Response,
  RouteHandler,
  RouteParams,
  Routes,
  Service,
  UseOptions
} from '@/core/server';
import type {AppRouteOptions, RouteUploadOptions} from './serverTypes';
import {db} from '@/core/orm/Database';
import {CORS_MIDDLEWARE} from './middlewares/cors';
import {MIME_TYPES as SHARED_MIME_TYPES, sendFile as sendFileResponse, streamResponse} from './fileResponse';
import {PayloadTooLargeException, ValidationException} from '@/core/errors';
import {AccessControl, AuthChecks} from '@/core/security/AccessControl';
import {Repository as RepositoryBase} from '@/core/orm';
import {SSRConfig, TemplateRenderer} from '@/core/ssr';
import {parseXML, serializeToXML, XmlDtdError} from './xmlParser';
import {Scheduler, SchedulerOptions} from '@/core/scheduler';
import {logger as loggerSingleton} from '@/core/logger';
import {compileTrust, resolveClientIp, TrustFunction, TrustProxySetting} from './clientIp';
import {DiDiscovery, diDiscoveryFromConfig, discoverInjectables, ImplicitInjectable, registerBuiltIns} from './injectableDiscovery';
import {CacheAccessor, cacheAccessor, CacheManagerOptions} from "@/core/cacheManager/CacheAccessor";
import {LyraConsole} from "@/core/console/LyraConsole";

/** Main HTTP server class with routing, middleware, and dependency injection */
class LyraServer {

    private routes: Routes;
    private middlewares: MiddlewareRoute[];
    private diContainer: DIContainer;
    private basePath: string;
    private settings: Map<string, any>;
    private scheduler?: Scheduler;

    private controllersLoaded: boolean = false;
    private servicesRegistered: boolean = false;
    private schedulerEnabled: boolean = false;

    /** Compiled `trust proxy` setting (see clientIp.ts) */
    private trustProxy: TrustFunction = compileTrust(false);
    /** The HTTP server listen() started, and its open connections (for close()) */
    private httpServer: http.Server | null = null;
    private connections = new Set<import('net').Socket>();
    private closing: Promise<void> | null = null;
    /** The legacy res.send() deprecation is logged once per process */
    private static warnedLegacySend = false;
    /** Classes warned as injected only because they are exported (once per class) */
    private static warnedDiscovery = new Set<Function>();
    /** The "proxy header while trust proxy is off" warning is logged once per process */
    private static warnedUntrustedProxyHeader = false;

    constructor() {
        this.diContainer = new DIContainer();
        this.routes = {
            GET: {},
            POST: {},
            PUT: {},
            DELETE: {},
            PATCH: {},
            OPTIONS: {}
        };
        this.middlewares = [];
        this.settings = new Map();

        // Read base path from config
        try {
            this.basePath = new Config().get("router.base_path") || '';
        } catch (error) {
            this.basePath = '';
        }

        // Default settings
        this.settings.set('trust proxy', false);
        this.settings.set('client ip header', 'x-forwarded-for');
        // config/parameters.yaml di_discovery (read by fixtures:load too), else the 2.6 default
        this.settings.set('di discovery', diDiscoveryFromConfig() ?? 'legacy');
        this.settings.set('strict routing', true);
        this.settings.set('send', 'legacy');
        this.settings.set('upload max size', '50mb');
        this.settings.set('upload max file size', '20mb');
        this.settings.set('upload max files', 20);
        this.settings.set('request max size', '10mb');

        // Register global middlewares (run before routing)
        // Named, so apps can place their own around them (app.use(mw, { after: "accessMiddleware" }))
        this.middlewares.push({ path: '', middleware: optionsHandler(), name: 'optionsHandler' });
        this.middlewares.push({ path: '', middleware: logger, name: 'logger' });
        this.middlewares.push({ path: '', middleware: httpRequestMiddleware as Middleware, name: 'httpRequestMiddleware' });
        this.middlewares.push({ path: '', middleware: accessMiddleware as Middleware, name: 'accessMiddleware' });
        this.middlewares.push({ path: '', middleware: multipartMiddleware as Middleware, name: 'multipartMiddleware' });
    }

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
    setSetting(key: string, value: any): this {
        // Checked here, so a wrong value fails at startup instead of on the first request
        if (key === 'trust proxy') {
            this.trustProxy = compileTrust(value as TrustProxySetting);
        }
        if (key === 'send' && value !== 'legacy' && value !== 'standard') {
            throw new Error(`Invalid "send" setting ${JSON.stringify(value)}: "legacy" (default in 2.6) or "standard"`);
        }
        if (key === 'strict routing' && typeof value !== 'boolean') {
            throw new Error(`Invalid "strict routing" setting ${JSON.stringify(value)}: true (default in 2.6) or false`);
        }
        if (key === 'di discovery' && value !== 'legacy' && value !== 'strict') {
            throw new Error(`Invalid "di discovery" setting ${JSON.stringify(value)}: "legacy" (default in 2.6) or "strict"`);
        }
        if (key === 'client ip header') {
            if (typeof value !== 'string' || !/^[A-Za-z0-9-]+$/.test(value)) {
                throw new Error(`Invalid "client ip header" setting ${JSON.stringify(value)}: a header name, e.g. "x-forwarded-for" or "x-real-ip"`);
            }
            value = value.toLowerCase();
        }
        this.settings.set(key, value);

        // Configure SSR if setting is 'ssr'
        if (key === 'ssr') {
            const renderer = TemplateRenderer.getInstance();
            renderer.configure(value as SSRConfig);
        }

        return this;
    }

    /**
     * Get application setting
     * @param {string} key - Setting key
     * @returns {any} - Setting value
     */
    getSetting(key: string): any {
        return this.settings.get(key);
    }

    /**
     * Enable the scheduler system
     * Automatically discovers and runs jobs with @Schedule({ enabled: true })
     * @param {SchedulerOptions} [options] - Scheduler configuration options
     * @returns {this} - Server instance for chaining
     * @example
     * app.enableScheduler()
     * app.enableScheduler({ timezone: 'America/New_York' })
     */
    enableScheduler(options?: SchedulerOptions): this {
        this.scheduler = new Scheduler(this.diContainer, options);
        this.schedulerEnabled = true;
        return this;
    }

    /**
     * Get the scheduler instance (if enabled)
     * @returns {Scheduler | undefined} - Scheduler instance
     */
    getScheduler(): Scheduler | undefined {
        return this.scheduler;
    }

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
    useAuthChecks(checks: AuthChecks): this {
        AccessControl.setAuthChecks(checks);
        return this;
    }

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
    useCacheManager(options: CacheManagerOptions = {}): this {
        CacheAccessor.enable(options);
        return this;
    }

    /**
     * Load controllers asynchronously
     * @returns {Promise<void>}
     */
    private async loadControllersAsync(): Promise<void> {
        try {
            await this.getControllersAsync();
            this.controllersLoaded = true;
        } catch (error) {
            console.error('Error loading controllers:', error);
        }
    }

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
    use(pathOrHandler: string | Middleware | IRouter, handlerOrOptions?: Middleware | IRouter | UseOptions, options?: UseOptions): this {
        const isOptions = (value: unknown): value is UseOptions =>
            !!value && typeof value === 'object' && !this.isRouter(value);

        if (typeof pathOrHandler === 'string') {
            const handler = isOptions(handlerOrOptions) ? undefined : handlerOrOptions;
            const placement = isOptions(handlerOrOptions) ? handlerOrOptions : options;
            if (handler) {
                if (this.isRouter(handler)) {
                    // Router with path - prepend basePath
                    this.mountRouter(this.basePath + pathOrHandler, handler);
                } else {
                    // Path-specific middleware - prepend basePath
                    this.placeMiddleware({ path: this.basePath + pathOrHandler, middleware: handler as Middleware }, placement);
                }
            }
        } else if (this.isRouter(pathOrHandler)) {
            // Router without explicit path - use basePath
            this.mountRouter(this.basePath, pathOrHandler);
        } else {
            // Global middleware - no basePath (matches all)
            const placement = isOptions(handlerOrOptions) ? handlerOrOptions : options;
            this.placeMiddleware({ path: '', middleware: pathOrHandler as Middleware }, placement);
        }
        return this;
    }

    /**
     * Names of the global middlewares, in the order they run ("<anonymous>" for unnamed ones)
     * @returns {string[]} - Names
     */
    getMiddlewareNames(): string[] {
        return this.middlewares.map(mw => mw.name ?? '<anonymous>');
    }

    /**
     * Removes a global middleware by name (a built-in, e.g. "optionsHandler", or one named with app.use)
     * @param {string} name - Middleware name
     * @returns {this} - Server instance for chaining
     * @throws {Error} - When no middleware has that name
     */
    removeMiddleware(name: string): this {
        const index = this.indexOfMiddleware(name, 'removeMiddleware()');
        this.middlewares.splice(index, 1);
        return this;
    }

    private indexOfMiddleware(name: string, caller: string): number {
        const index = this.middlewares.findIndex(mw => mw.name === name);
        if (index === -1) {
            const known = this.middlewares.map(mw => mw.name).filter(Boolean).join(', ');
            throw new Error(`${caller}: no middleware named "${name}" (known: ${known})`);
        }
        return index;
    }

    /**
     * Inserts a global middleware: first, before / after a named one, right before optionsHandler for the built-in
     * cors() without placement options, appended otherwise
     */
    private placeMiddleware(entry: MiddlewareRoute, options: UseOptions = {}): void {
        const placements = [options.before !== undefined, options.after !== undefined, options.first === true].filter(Boolean).length;
        if (placements > 1) throw new Error('app.use(): give only one of before, after, first');

        const isCors = (entry.middleware as any)[CORS_MIDDLEWARE] === true;
        let name = options.name;
        if (name === undefined && isCors && !this.middlewares.some(mw => mw.name === 'cors')) name = 'cors';
        if (name !== undefined) {
            if (this.middlewares.some(mw => mw.name === name)) throw new Error(`app.use(): the name "${name}" is already used`);
            entry.name = name;
        }

        let index = this.middlewares.length;
        if (options.first) index = 0;
        else if (options.before !== undefined) index = this.indexOfMiddleware(options.before, 'app.use()');
        else if (options.after !== undefined) index = this.indexOfMiddleware(options.after, 'app.use()') + 1;
        else if (isCors) {
            // CORS must answer preflights before optionsHandler's fallback (and before access control)
            const fallback = this.middlewares.findIndex(mw => mw.name === 'optionsHandler');
            if (fallback !== -1) index = fallback;
        }
        this.middlewares.splice(index, 0, entry);
    }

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
    serveStatic(urlPrefix: string, options: {
        root?: string;
        maxAge?: number;
        allowedExtensions?: string[];
        dotfiles?: 'allow' | 'deny' | 'ignore';
    } = {}): this {
        const {
            root = 'public',
            maxAge = 0,
            allowedExtensions,
            dotfiles = 'deny'
        } = options;

        // MIME type mapping (shared with res.sendFile)
        const MIME_TYPES: Record<string, string> = SHARED_MIME_TYPES;

        // Normalize URL prefix
        const normalizedPrefix = urlPrefix.endsWith('/') ? urlPrefix.slice(0, -1) : urlPrefix;

        // Resolve root directory to absolute path
        const rootDir = path.resolve(process.cwd(), root);

        // Create middleware for static file serving
        const staticMiddleware: Middleware = (req: Request, res: Response, next: NextFunction) => {
            // Only handle requests matching the prefix
            if (!req.url?.startsWith(normalizedPrefix)) {
                return next();
            }

            // Extract the file path after the prefix
            let requestedPath = req.url.slice(normalizedPrefix.length);

            // Remove query string
            const queryIndex = requestedPath.indexOf('?');
            if (queryIndex !== -1) {
                requestedPath = requestedPath.slice(0, queryIndex);
            }

            // Default to index.html for directory requests
            if (requestedPath === '' || requestedPath === '/') {
                requestedPath = '/index.html';
            }

            // SECURITY: Prevent directory traversal
            // Replace all occurrences of ../ and ..\
            const sanitizedPath = requestedPath
                .replace(/\.\./g, '') // Remove all ..
                .replace(/\/\//g, '/') // Remove double slashes
                .replace(/\\/g, '/'); // Normalize backslashes to forward slashes

            // Check for dotfiles
            const pathSegments = sanitizedPath.split('/').filter(Boolean);
            if (dotfiles === 'deny' || dotfiles === 'ignore') {
                for (const segment of pathSegments) {
                    if (segment.startsWith('.')) {
                        if (dotfiles === 'deny') {
                            res.statusCode = 403;
                            res.end('403 Forbidden');
                            return;
                        } else {
                            // ignore: treat as not found
                            return next();
                        }
                    }
                }
            }

            // Build absolute file path
            const filePath = path.join(rootDir, sanitizedPath);

            // SECURITY: Ensure the resolved path is still within rootDir
            const normalizedFilePath = path.normalize(filePath);
            const normalizedRootDir = path.normalize(rootDir);

            if (!normalizedFilePath.startsWith(normalizedRootDir)) {
                res.statusCode = 403;
                res.end('403 Forbidden');
                return;
            }

            // Check if file exists
            if (!fs.existsSync(filePath)) {
                return next();
            }

            // Check if it's a file (not a directory)
            const stats = fs.statSync(filePath);
            if (!stats.isFile()) {
                return next();
            }

            // Get file extension
            const ext = path.extname(filePath).toLowerCase();

            // Check if extension is allowed
            if (allowedExtensions && !allowedExtensions.includes(ext)) {
                res.statusCode = 403;
                res.end('403 Forbidden');
                return;
            }

            // Get MIME type
            const mimeType = MIME_TYPES[ext] || 'application/octet-stream';

            // Set response headers
            res.setHeader('Content-Type', mimeType);

            if (maxAge > 0) {
                res.setHeader('Cache-Control', `public, max-age=${maxAge}`);
            } else {
                res.setHeader('Cache-Control', 'no-cache');
            }

            // Set content length
            res.setHeader('Content-Length', stats.size);

            // Read and send file
            const fileStream = fs.createReadStream(filePath);

            fileStream.on('error', (error) => {
                console.error('Error reading file:', error);
                res.statusCode = 500;
                res.end('500 Internal Server Error');
            });

            fileStream.pipe(res);
        };

        // Register as a GET route with wildcard parameter
        // Use :filepath* notation for wildcard that matches all remaining path segments
        const wildcardPath = normalizedPrefix + '/:filepath*';

        // Create route handler wrapper that properly handles the static file logic
        const routeHandler: RouteHandler = async (req: Request, res: Response) => {
            // Call the static middleware directly
            return new Promise<void>((resolve, reject) => {
                staticMiddleware(req, res, (error?: any) => {
                    if (error) {
                        reject(error);
                    } else {
                        // If next() was called (file not found), send 404
                        if (!res.writableEnded) {
                            res.statusCode = 404;
                            res.end('404 Not Found');
                        }
                        resolve();
                    }
                });
            });
        };

        // Add metadata for show:routes command
        (routeHandler as any).__isStaticRoute__ = true;
        (routeHandler as any).__staticRoot__ = root;

        // Use addRoute to properly register with pattern matching
        this.addRoute('GET', wildcardPath, [routeHandler]);

        return this;
    }

    // Check if handler is a router
    private isRouter(handler: any): handler is IRouter {
        return handler && typeof handler.getRoutes === 'function';
    }

    // Mount a router with optional path prefix
    private mountRouter(basePath: string, router: IRouter): void {
        const routes = router.getRoutes();

        routes.forEach(route => {
            const fullPath = basePath + route.path;

            route.handlers.forEach(handler => {
                if (this.isRouter(handler)) {
                    // Nested router - recursively mount it
                    this.mountRouter(fullPath, handler);
                } else {
                    // Regular handler
                    if (route.method === 'USE') {
                        // Middleware - add with the correct path prefix
                        // If route.path is empty, use basePath, otherwise combine them
                        const middlewarePath = route.path ? fullPath : basePath;
                        this.middlewares.push({ path: middlewarePath, middleware: handler as Middleware });
                    } else {
                        // Route handler
                        this.addRoute(route.method as HttpMethod, fullPath, [handler as RouteHandler]);
                    }
                }
            });
        });
    }

    /**
     * Register a controller class with decorators
     * @param {Function} controller - Controller class to register
     * @param {string} [basePath=''] - Base path prefix
     * @returns {this} - Server instance for chaining
     */
    registerController(controller: Function, basePath: string = ''): this {
        const prefix = getRoutePrefix(controller);
        const routes = getRoutes(controller);


        // Get class-level middlewares if any
        const classMiddlewares: Middleware[] = Reflect.getMetadata('routeClassMiddlewares', controller) || [];

        // Check if controller extends Controller base class (for DI support)
        const extendsController = this.diContainer.extendsClass(controller, Controller);
        let controllerInstance: any = null;

        if (extendsController) {
            // Create controller instance with DI
            controllerInstance = new (controller as any)();

            // Inject services and repositories
            this.diContainer.injectIntoController(controllerInstance);
        }

        routes.forEach(route => {
            const fullPath = this.basePath + basePath + prefix + route.path;
            const methodName = route.methodName;

            let handler: RouteHandler;

            // Check if the method is static (exists on the class) or instance (exists on prototype)
            const isStaticMethod = typeof (controller as any)[methodName] === 'function';
            const isInstanceMethod = controllerInstance && typeof controllerInstance[methodName] === 'function';

            if (isInstanceMethod && !isStaticMethod) {
                // Instance method (DI-enabled controller)
                const originalHandler = controllerInstance[methodName];

                if (!originalHandler || typeof originalHandler !== 'function') {
                    throw new Error(
                        `Method ${methodName} not found on controller ${controller.name}.`
                    );
                }

                // Check if parameter resolution is needed
                const needsParameterResolution = this.needsParameterResolution(route, controllerInstance, methodName);

                if (needsParameterResolution) {
                    // Wrap handler with parameter resolution
                    handler = this.wrapHandlerWithParameterResolution(
                        originalHandler,
                        controllerInstance,
                        methodName
                    );
                } else {
                    // No parameter resolution needed - create request-scoped context
                    handler = async (req: Request, res: Response, next: NextFunction) => {
                        // Create a request-scoped context that inherits from controller instance
                        // This prevents concurrent requests from overwriting each other's req/res/next
                        const requestContext = Object.create(controllerInstance);
                        requestContext.req = req;
                        requestContext.res = res;
                        requestContext.next = next;

                        // Call original handler with request-scoped context
                        return await originalHandler.call(requestContext);
                    };
                }
            } else if (isStaticMethod) {
                // Static method (traditional controller or static method on DI controller)
                handler = (controller as any)[methodName];

                if (!handler || typeof handler !== 'function') {
                    throw new Error(
                        `Method ${methodName} not found on controller ${controller.name}. ` +
                        `Make sure the method is static.`
                    );
                }
            } else {
                throw new Error(
                    `Method ${methodName} not found on controller ${controller.name}.`
                );
            }

            // Combine class middlewares, route middlewares, and the handler
            const handlers: RouteHandler[] = [
                ...classMiddlewares as RouteHandler[],
                ...(route.middlewares || []) as RouteHandler[],
                handler as RouteHandler
            ];

            // Register the route based on HTTP method
            this.addRoute(route.method, fullPath, handlers, route.parserType, route.upload);
        });

        return this;
    }

    // Async version - Automatically discover and register controllers from a directory
    async getControllersAsync(controllersPath: string = 'src/controller'): Promise<void> {
        // Resolve the absolute path
        const absolutePath = path.resolve(process.cwd(), controllersPath);

        if (!fs.existsSync(absolutePath)) {
            return;
        }

        // Read all files in the directory
        const files = fs.readdirSync(absolutePath);

        for (const file of files) {
            // Only process .ts and .js files
            if (file.endsWith('.ts') || file.endsWith('.js')) {
                const filePath = path.join(absolutePath, file);

                try {
                    // Import the controller file using dynamic import for ES modules
                    const fileUrl = `file:///${filePath.replace(/\\/g, '/')}`;
                    const module = await import(fileUrl);

                // Find all exported classes in the module
                    for (const key of Object.keys(module)) {
                        const exportedItem = module[key];

                        // Check if it's a class/function (potential controller)
                        if (typeof exportedItem === 'function') {
                            // Check if it has route metadata (decorated controller)
                            const routes = getRoutes(exportedItem);

                            if (routes && routes.length > 0) {
                                this.registerController(exportedItem);
                            }
                        }
                    }
                } catch (error) {
                    console.error(`Error loading controller from ${file}:`, error);
                }
            }
        }
    }

    // Synchronous version (kept for backward compatibility)
    getControllers(controllersPath: string = 'src/controller'): this {
        return this;
    }

    // ============================================
    // Dependency Injection Methods
    // ============================================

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
    register<T>(
        classOrInstanceOrArray: (new (...args: any[]) => T) | T | Array<new (...args: any[]) => any>,
        name?: string,
        type?: 'service' | 'repository'
    ): this {
        // Check if it's an array - bulk registration
        if (Array.isArray(classOrInstanceOrArray)) {
            for (const item of classOrInstanceOrArray) {
                if (typeof item === 'function' && item.prototype) {
                    // It's a class - register it
                    this.diContainer.register(item);
                } else {
                    throw new Error('Array registration only supports classes. Use individual registration for instances.');
                }
            }
            return this;
        }

        // Single item registration
        // Check if it's a class (constructor function) or an instance
        if (typeof classOrInstanceOrArray === 'function' && classOrInstanceOrArray.prototype) {
            // It's a class - register it normally
            this.diContainer.register(classOrInstanceOrArray as new (...args: any[]) => T);
        } else {
            // It's an instance - auto-detect name from constructor if not provided
            const propertyName = name || this.getPropertyNameFromInstance(classOrInstanceOrArray);
            this.diContainer.registerInstance(propertyName, classOrInstanceOrArray, type || 'service');
        }
        return this;
    }

    /**
     * Extract property name from instance constructor
     * Stripe instance -> 'stripe', Redis instance -> 'redis'
     */
    private getPropertyNameFromInstance(instance: any): string {
        const constructorName = instance.constructor?.name;
        if (!constructorName || constructorName === 'Object') {
            throw new Error(
                'Cannot auto-detect property name for instance. ' +
                'Please provide a name parameter: app.register(instance, "propertyName")'
            );
        }
        // Convert to camelCase: Stripe -> stripe, Redis -> redis
        return constructorName.charAt(0).toLowerCase() + constructorName.slice(1);
    }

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
    async autoRegister(options?: {
        services?: string;
        repositories?: string;
    }): Promise<this> {
        const servicesPath = options?.services || 'src/services';
        const repositoriesPath = options?.repositories || 'src/repository';

        // Shared with fixtures:load (same rule, same built-ins, same import warnings)
        const discovery = { mode: this.getSetting('di discovery') as DiDiscovery, onImplicit: (i: ImplicitInjectable) => this.warnImplicit(i) };
        await discoverInjectables(this.diContainer, servicesPath, 'service', discovery);
        await discoverInjectables(this.diContainer, repositoriesPath, 'repository', discovery);

        // Built-ins, before injecting: services and repositories get them too (F19). A name the app registered
        // itself (app.register(myLogger, "logger")) is kept.
        registerBuiltIns(this.diContainer);

        // Inject dependencies into all registered services and repositories
        this.diContainer.injectAll();

        this.servicesRegistered = true;
        return this;
    }

    /**
     * Internal method to discover and register injectables from a directory
     * Convention-based: All classes in src/services are services, all in src/repositories are repositories
     * Decorators are optional but can be used for explicit typing
     */
    /**
     * Warns about routes that differ only by a trailing slash: with "strict routing" false (the default in 3.0) they
     * would match the same requests
     */
    private warnTrailingSlashCollisions(): void {
        for (const [method, routes] of Object.entries(this.routes)) {
            const byPath = new Map<string, string[]>();
            for (const routePath of Object.keys(routes)) {
                const key = routePath.length > 1 && routePath.endsWith('/') ? routePath.slice(0, -1) : routePath;
                byPath.set(key, [...(byPath.get(key) ?? []), routePath]);
            }
            for (const paths of byPath.values()) {
                if (paths.length < 2) continue;
                const [a, b] = [...paths].sort((x, y) => x.length - y.length);
                loggerSingleton.warn(
                    `Routes ${method} ${a} and ${b} differ only by a trailing slash: with app.setSetting("strict routing", false) ` +
                    `(the default in 3.0) they would match the same requests`
                );
            }
        }
    }

    /**
     * Stops the app: the HTTP server stops accepting connections, in-flight requests get `timeout` ms to finish, then
     * the remaining connections (slow downloads, open WebSockets) are destroyed; the scheduler is stopped, the cache's
     * Redis connection and the database pool are closed. Idempotent; always resolves.
     * @param {{ timeout?: number }} [options] - timeout for in-flight requests (default 10000 ms)
     */
    close(options: { timeout?: number } = {}): Promise<void> {
        this.closing ??= (async () => {
            const timeout = options.timeout ?? 10000;
            const server = this.httpServer;
            if (server) {
                const closed = new Promise<void>((resolve) => server.close(() => resolve()));
                (server as any).closeIdleConnections?.();
                const timer = setTimeout(() => {
                    for (const socket of this.connections) socket.destroy();
                }, timeout);
                timer.unref();
                await closed;
                clearTimeout(timer);
            }
            if (this.scheduler) this.scheduler.stop();
            await shutdown();
        })();
        return this.closing;
    }

    private installSignalHandlers(config: true | { timeout?: number; signals?: NodeJS.Signals[] }): void {
        const { timeout = 10000, signals = ['SIGTERM', 'SIGINT'] as NodeJS.Signals[] } = config === true ? {} : config;
        const onSignal = (signal: NodeJS.Signals) => {
            for (const s of signals) process.removeListener(s, onSignal);
            loggerSingleton.info(`${signal}: closing (in-flight requests get ${timeout} ms)`);
            // Exits even if something keeps the event loop busy
            setTimeout(() => process.exit(0), timeout + 5000).unref();
            this.close({ timeout }).then(() => process.exit(0), () => process.exit(1));
        };
        for (const s of signals) process.on(s, onSignal);
    }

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
    resolve<T = any>(nameOrClass: string | (new (...args: any[]) => T)): T {
        if (!this.servicesRegistered) {
            throw new Error('app.resolve(): services are registered by listen() (or await app.autoRegister()): call it after');
        }
        const name = typeof nameOrClass === 'string' ? nameOrClass : DIContainer.propertyNameOf(nameOrClass);
        if (!this.diContainer.has(name)) {
            throw new Error(`app.resolve(): "${name}" is not registered`);
        }
        return this.diContainer.get(name) as T;
    }

    /** Legacy discovery: one deprecation warning per class, per process */
    private warnImplicit({ ClassType, file, type }: ImplicitInjectable): void {
        if (LyraServer.warnedDiscovery.has(ClassType)) return;
        LyraServer.warnedDiscovery.add(ClassType);
        loggerSingleton.warn(
            `${ClassType.name} (${file}) is injected as "${DIContainer.propertyNameOf(ClassType)}" ` +
            `only because the file exports it (deprecated). app.setSetting("di discovery", "strict") injects ` +
            `only classes named after their file, extending ${type === 'service' ? 'Service' : 'Repository'} ` +
            `or marked @Injectable(); 3.0 will make it the default.`
        );
    }

    // ============================================
    // Route registration methods
    // ============================================
    /**
     * Register GET route
     * @param {string} path - Route path
     * @param {...RouteHandler[]} handlers - Route handlers
     * @returns {this} - Server instance for chaining
     */
    get(path: string, ...handlers: (RouteHandler | AppRouteOptions)[]): this {
        const { routeHandlers, options } = splitRouteArgs(handlers);
        this.addRoute('GET', path, routeHandlers, options.parserType, options.upload);
        return this;
    }

    /**
     * Register POST route
     * @param {string} path - Route path
     * @param {...RouteHandler[]} handlers - Route handlers
     * @returns {this} - Server instance for chaining
     */
    post(path: string, ...handlers: (RouteHandler | AppRouteOptions)[]): this {
        const { routeHandlers, options } = splitRouteArgs(handlers);
        this.addRoute('POST', path, routeHandlers, options.parserType, options.upload);
        return this;
    }

    /**
     * Register PUT route
     * @param {string} path - Route path
     * @param {...RouteHandler[]} handlers - Route handlers
     * @returns {this} - Server instance for chaining
     */
    put(path: string, ...handlers: (RouteHandler | AppRouteOptions)[]): this {
        const { routeHandlers, options } = splitRouteArgs(handlers);
        this.addRoute('PUT', path, routeHandlers, options.parserType, options.upload);
        return this;
    }

    /**
     * Register DELETE route
     * @param {string} path - Route path
     * @param {...RouteHandler[]} handlers - Route handlers
     * @returns {this} - Server instance for chaining
     */
    delete(path: string, ...handlers: (RouteHandler | AppRouteOptions)[]): this {
        const { routeHandlers, options } = splitRouteArgs(handlers);
        this.addRoute('DELETE', path, routeHandlers, options.parserType, options.upload);
        return this;
    }

    /**
     * Register PATCH route
     * @param {string} path - Route path
     * @param {...RouteHandler[]} handlers - Route handlers
     * @returns {this} - Server instance for chaining
     */
    patch(path: string, ...handlers: (RouteHandler | AppRouteOptions)[]): this {
        const { routeHandlers, options } = splitRouteArgs(handlers);
        this.addRoute('PATCH', path, routeHandlers, options.parserType, options.upload);
        return this;
    }

    /**
     * Register OPTIONS route
     * @param {string} path - Route path
     * @param {...RouteHandler[]} handlers - Route handlers
     * @returns {this} - Server instance for chaining
     */
    options(path: string, ...handlers: (RouteHandler | AppRouteOptions)[]): this {
        const { routeHandlers, options } = splitRouteArgs(handlers);
        this.addRoute('OPTIONS', path, routeHandlers, options.parserType, options.upload);
        return this;
    }

    addRoute(method: HttpMethod, path: string, handlers: RouteHandler[], parserType?: 'json' | 'xml' | 'urlencoded' | 'raw', upload?: RouteUploadOptions): void {
        const pattern = this.pathToRegex(path);
        const paramNames = this.extractParamNames(path);

        this.routes[method][path] = {
            pattern,
            paramNames,
            handlers,
            parserType,
            upload
        };
    }

    // Convert route path to regex (e.g., /users/:id -> regex)
    // Supports :param for single segment and :param* for wildcard (multiple segments)
    pathToRegex(path: string): RegExp {
        const pattern = path
            .replace(/\//g, '\\/')
            .replace(/:(\w+)\*/g, '(.+)') // :param* matches everything (including /)
            .replace(/:(\w+)/g, '([^/]+)'); // :param matches single segment
        return new RegExp(`^${pattern}$`);
    }

    // Extract parameter names from path
    // Handles both :param and :param* syntax
    extractParamNames(path: string): string[] {
        const matches = path.match(/:(\w+)\*?/g);
        return matches ? matches.map(m => m.slice(1).replace('*', '')) : [];
    }

    // Match incoming request to route
    matchRoute(method: HttpMethod, pathname: string): MatchedRoute | null {
        const methodRoutes = this.routes[method];
        // "strict routing" false: /note and /note/ are the same path (F11)
        const alternative = this.getSetting('strict routing') === false && pathname !== '/'
            ? (pathname.endsWith('/') ? pathname.slice(0, -1) : pathname + '/')
            : null;

        for (const [path, route] of Object.entries(methodRoutes)) {
            const match = pathname.match(route.pattern) ?? (alternative !== null ? alternative.match(route.pattern) : null);

            if (match) {
                const params: RouteParams = {};
                route.paramNames.forEach((name, index) => {
                    params[name] = match[index + 1];
                });

                return { handlers: route.handlers, params, parserType: route.parserType, upload: route.upload };
            }
        }

        return null;
    }

    // Parse size string (e.g., "10mb", "1kb") to bytes
    private parseSizeToBytes(size: string): number {
        const units: { [key: string]: number } = {
            b: 1,
            kb: 1024,
            mb: 1024 * 1024,
            gb: 1024 * 1024 * 1024
        };

        const match = size.toLowerCase().match(/^(\d+(?:\.\d+)?)\s*([a-z]+)$/);
        if (!match) return 10 * 1024 * 1024; // Default 10MB

        const value = parseFloat(match[1]);
        const unit = match[2];

        return value * (units[unit] || 1);
    }

    // Parse request body
    /**
     * Reads and parses a request body (JSON, XML, urlencoded, raw text), decoded once as UTF-8, and sets req.rawBody
     * (the bytes received). Multipart bodies are left to multipartMiddleware.
     * @throws {PayloadTooLargeException} - Over "request max size" (from Content-Length, or while reading): 413
     * @throws {ValidationException} - Malformed JSON / XML, or an XML DTD: 400
     */
    async parseBody(req: Request, parserType?: 'json' | 'xml' | 'urlencoded' | 'raw'): Promise<any> {
        const maxSize = this.parseSizeToBytes(this.getSetting('request max size') || '10mb');
        const tooLarge = () => new PayloadTooLargeException(`Request body too large. Maximum size is ${this.getSetting('request max size') || '10mb'}`);

        const declared = Number(req.headers['content-length']);
        if (Number.isFinite(declared) && declared > maxSize) throw tooLarge();

        const buffer = await new Promise<Buffer>((resolve, reject) => {
            const chunks: Buffer[] = [];
            let receivedBytes = 0;
            req.on('data', (chunk: Buffer) => {
                receivedBytes += chunk.length;
                if (receivedBytes > maxSize) {
                    req.removeAllListeners('data');
                    req.resume();
                    reject(tooLarge());
                    return;
                }
                chunks.push(chunk);
            });
            req.on('end', () => resolve(Buffer.concat(chunks)));
            req.on('error', reject);
        });

        // Decoded once: a multi-byte character split between two chunks stays intact (F17)
        req.rawBody = buffer;
        const body = buffer.toString('utf8');

        const contentType = req.headers['content-type'] || '';
        const globalParserType = this.getSetting('parserType') || 'json';
        let detectedType = parserType || globalParserType;
        if (!parserType && !this.getSetting('parserType')) {
            if (contentType.includes('application/json')) detectedType = 'json';
            else if (contentType.includes('application/xml') || contentType.includes('text/xml')) detectedType = 'xml';
            else if (contentType.includes('application/x-www-form-urlencoded')) detectedType = 'urlencoded';
            else if (contentType.startsWith('text/')) detectedType = 'raw';
        }

        switch (detectedType) {
            case 'json':
                try {
                    return body ? JSON.parse(body) : {};
                } catch {
                    throw new ValidationException('Malformed JSON body');
                }
            case 'xml':
                try {
                    return body ? parseXML(body) : {};
                } catch (error) {
                    throw new ValidationException(error instanceof XmlDtdError ? error.message : 'Malformed XML body');
                }
            case 'urlencoded': {
                const parsed: Record<string, string> = {};
                new URLSearchParams(body).forEach((value, key) => {
                    parsed[key] = value;
                });
                return parsed;
            }
            case 'raw':
            default:
                return body;
        }
    }

    // Parse MultipartFormData
    // async parseMultipartFormData(req: Request): Promise<ParsedMultipartData> {
    //   const multipartParser = new MultipartParser();
    //   const { fields, files } = await multipartParser.parse(req)
    //   return {
    //     fields
    //   }
    // }

    // Parse cookies from request headers
    parseCookies(req: Request): { [key: string]: string } {
        const cookieHeader = req.headers.cookie;
        const cookies: { [key: string]: string } = {};

        if (!cookieHeader) {
            return cookies;
        }

        // Parse cookie header: "name1=value1; name2=value2"
        cookieHeader.split(';').forEach(cookie => {
            const parts = cookie.trim().split('=');
            if (parts.length === 2) {
                const name = decodeURIComponent(parts[0]);
                const value = decodeURIComponent(parts[1]);
                cookies[name] = value;
            }
        });

        return cookies;
    }

    // Enhanced request object
    createRequest(req: Request, params: RouteParams, query: ParsedQuery): Request {
        req.params = params;
        req.query = query;

        return req;
    }

    // Enhanced response object
    createResponse(res: Response, req?: Request): Response {
        // Add explicit tracking flag for response state
        (res as any)._responseSent = false;

        // Store original end method
        const originalEnd = res.end.bind(res);
        res.end = function (this: Response, ...args: any[]): any {
            (this as any)._responseSent = true;
            return originalEnd(...args);
        };

        // JSON response
        res.json = (data) => {
            if (res.headersSent) {
                return res;
            }
            (res as any)._responseSent = true;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(data));
            return res;
        };

        // XML response
        res.xml = (data) => {
            if (res.headersSent) {
                return res;
            }
            (res as any)._responseSent = true;
            res.setHeader('Content-Type', 'application/xml');
            res.end(serializeToXML(data));
            return res;
        };

        // HTML response
        res.html = (data) => {
            if (res.headersSent) {
                return res;
            }
            (res as any)._responseSent = true;
            res.setHeader('Content-Type', 'text/html');
            res.end(String(data));
            return res;
        };

        // Text response
        res.text = (data) => {
            if (res.headersSent) {
                return res;
            }
            (res as any)._responseSent = true;
            res.setHeader('Content-Type', 'text/plain');
            res.end(String(data));
            return res;
        };

        // Send response
        res.send = (data) => {
            if (res.headersSent) {
                return res;
            }
            (res as any)._responseSent = true;
            const isBytes = Buffer.isBuffer(data) || data instanceof Uint8Array;

            if (this.getSetting('send') === 'standard') {
                // Bytes as bytes, a Content-Type already set kept (F15 / F20)
                if (data === null || data === undefined) {
                    res.end();
                } else if (isBytes) {
                    if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/octet-stream');
                    res.end(data);
                } else if (typeof data === 'object') {
                    res.json(data);
                } else {
                    if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'text/html');
                    res.end(String(data));
                }
                return res;
            }

            const replacedType = typeof data !== 'object' && res.getHeader('Content-Type') !== undefined &&
                !String(res.getHeader('Content-Type')).startsWith('text/html');
            if ((isBytes || replacedType) && !LyraServer.warnedLegacySend) {
                LyraServer.warnedLegacySend = true;
                loggerSingleton.warn(
                    'res.send() sent ' + (isBytes ? 'a Buffer as JSON' : 'a string as text/html over the Content-Type set') +
                    ' (legacy). app.setSetting("send", "standard") sends bytes as bytes and keeps the Content-Type set; ' +
                    '3.0 will make it the default.'
                );
            }
            if (typeof data === 'object') {
                res.json(data);
            } else {
                res.setHeader('Content-Type', 'text/html');
                res.end(String(data));
            }
            return res;
        };

        // A stream piped into the response has started it (F9): pipe() emits "pipe" on the destination
        res.on('pipe', () => {
            (res as any)._responseSent = true;
        });

        res.stream = (readable, options) => streamResponse(res, readable, options);
        res.sendFile = (filePath, options) => sendFileResponse(req ?? ({ headers: {}, method: 'GET' } as Request), res, filePath, options);

        // Set status code
        res.status = (code) => {
            res.statusCode = code;
            return res;
        };

        // Redirect
        res.redirect = (statusCodeOrUrl: number | string, url?: string) => {
            (res as any)._responseSent = true;
            if (typeof statusCodeOrUrl === 'number') {
                // Called with statusCode and url
                res.statusCode = statusCodeOrUrl;
                res.setHeader('Location', url!);
            } else {
                // Called with only url
                res.statusCode = 302;
                res.setHeader('Location', statusCodeOrUrl);
            }
            res.end();
            return res;
        };

        // Set cookie
        res.cookie = (name: string, value: string, options?: CookieOptions) => {
            let cookieString = `${encodeURIComponent(name)}=${encodeURIComponent(value)}`;

            if (options) {
                if (options.maxAge) {
                    // Convert milliseconds to seconds (Express uses ms, but Set-Cookie expects seconds)
                    const maxAgeInSeconds = Math.floor(options.maxAge / 1000);
                    cookieString += `; Max-Age=${maxAgeInSeconds}`;
                }
                if (options.expires) {
                    cookieString += `; Expires=${options.expires.toUTCString()}`;
                }
                // Default path to "/" if not specified
                cookieString += `; Path=${options.path || '/'}`;
                if (options.domain) {
                    cookieString += `; Domain=${options.domain}`;
                }
                if (options.secure) {
                    cookieString += `; Secure`;
                }
                if (options.httpOnly) {
                    cookieString += `; HttpOnly`;
                }
                if (options.sameSite) {
                    cookieString += `; SameSite=${options.sameSite}`;
                }
                if (options.partitioned) {
                    cookieString += `; Partitioned`;
                }
            } else {
                // No options provided, default path to "/"
                cookieString += `; Path=/`;
            }

            // Get existing Set-Cookie headers
            const existingCookies = res.getHeader('Set-Cookie');

            if (existingCookies) {
                // Append to existing cookies
                if (Array.isArray(existingCookies)) {
                    res.setHeader('Set-Cookie', [...existingCookies, cookieString]);
                } else {
                    res.setHeader('Set-Cookie', [existingCookies as string, cookieString]);
                }
            } else {
                res.setHeader('Set-Cookie', cookieString);
            }

            return res;
        };

        // Clear cookie
        res.clearCookie = (name: string, options?: CookieOptions) => {
            // To clear a cookie, set it with an expiration date in the past
            const clearOptions: CookieOptions = {
                path: '/', // Default to "/" to match cookie setting
                ...options,
                expires: new Date(0), // Set to epoch time (Jan 1, 1970)
                maxAge: 0
            };

            return res.cookie(name, '', clearOptions);
        };

        return res;
    }

    // Check if a pathname matches a middleware path
    private matchMiddlewarePath(middlewarePath: string, requestPath: string): boolean {
        // Empty path means global middleware - matches everything
        if (middlewarePath === '') {
            return true;
        }

        // Exact match
        if (middlewarePath === requestPath) {
            return true;
        }

        // Check if request path starts with middleware path
        // e.g., middleware path '/api' should match '/api', '/api/', '/api/users', etc.
        const normalizedMiddlewarePath = middlewarePath.endsWith('/') ? middlewarePath : middlewarePath + '/';
        const normalizedRequestPath = requestPath.endsWith('/') ? requestPath : requestPath + '/';

        return normalizedRequestPath.startsWith(normalizedMiddlewarePath) || requestPath === middlewarePath;
    }

    /**
     * Check if a route handler needs parameter resolution
     * Returns true if the route has resolve config or @Param decorators
     */
    private needsParameterResolution(route: any, controllerInstance: any, methodName: string): boolean {
        // Check if route has resolve configuration
        if (route.resolve && Object.keys(route.resolve).length > 0) {
            return true;
        }

        // Check if method has @Param decorator metadata
        const proto = Object.getPrototypeOf(controllerInstance);
        const paramMetadata: ParamMetadata[] = getParamMetadata(proto, methodName);

        if (paramMetadata && paramMetadata.length > 0) {
            return true;
        }

        return false;
    }

    /**
     * Wrap a handler with automatic parameter resolution
     * Returns a new handler that resolves parameters before calling the original
     */
    private wrapHandlerWithParameterResolution(
        originalHandler: Function,
        controllerInstance: any,
        methodName: string
    ): RouteHandler {
        const self = this;

        return async function wrappedHandler(req: Request, res: Response, next: NextFunction) {
            // Create a request-scoped context that inherits from controller instance
            // This prevents concurrent requests from overwriting each other's req/res/next
            const requestContext = Object.create(controllerInstance);
            requestContext.req = req;
            requestContext.res = res;
            requestContext.next = next;

            // Resolve parameters using metadata
            const resolvedParams = await self.resolveParameters(
                methodName,
                requestContext,
                req,
                res,
                next
            );

            // Call original handler with request-scoped context
            return originalHandler.apply(requestContext, resolvedParams);
        };
    }

    /**
     * Extract parameter names from a function signature
     * Works with compiled TypeScript code
     */
    private getParameterNames(method: Function): string[] {
        const fnStr = method.toString();
        const match = fnStr.match(/\(([^)]*)\)/);
        if (!match) return [];

        return match[1]
            .split(',')
            .map(param => {
                // Extract just the parameter name, ignoring type annotations and default values
                const trimmed = param.trim();
                if (!trimmed) return '';
                // Match the parameter name before : or = or whitespace
                const nameMatch = trimmed.match(/^([a-zA-Z_$][a-zA-Z0-9_$]*)/);
                return nameMatch ? nameMatch[1] : '';
            })
            .filter(Boolean);
    }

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
    private async resolveParameters(
        methodName: string,
        target: any,
        req: Request,
        res: Response,
        next: NextFunction
    ): Promise<any[]> {
        // Start with req, res, next
        const resolvedParams: any[] = [req, res, next];

        // Get route metadata for this method
        const constructor = target.constructor;
        const routes = getRoutes(constructor);
        const routeMetadata = routes.find(r => r.methodName === methodName);

        // Approach 1: Use route-level resolve configuration (new approach)
        if (routeMetadata?.resolve && Object.keys(routeMetadata.resolve).length > 0) {
            // Get parameter names from the method
            const method = target[methodName];
            const paramNames = this.getParameterNames(method);

            // Resolve each entity specified in the resolve config
            for (const [routeParamName, EntityType] of Object.entries(routeMetadata.resolve)) {
                // Find which parameter position this should go to
                const paramIndex = paramNames.indexOf(routeParamName);

                if (paramIndex >= 0) {
                    // Get the route parameter value
                    const paramValue = req.params?.[routeParamName];

                    if (paramValue) {
                        // Find repository for this entity type
                        const repository = this.findRepositoryForEntity(target, EntityType);

                        if (repository) {
                            // Resolve entity using repository.find()
                            const entity = await repository.find(paramValue);

                            // Ensure array is large enough
                            while (resolvedParams.length <= paramIndex) {
                                resolvedParams.push(undefined);
                            }

                            resolvedParams[paramIndex] = entity;
                        }
                    }
                }
            }

            return resolvedParams;
        }

        // Approach 2: Fall back to @Param decorator metadata (legacy)
        const proto = Object.getPrototypeOf(target);
        const paramMetadata: ParamMetadata[] = getParamMetadata(proto, methodName);

        if (paramMetadata.length === 0) {
            return resolvedParams;
        }

        // Sort by parameter index to maintain order
        paramMetadata.sort((a, b) => a.parameterIndex - b.parameterIndex);

        // Resolve each decorated parameter
        for (const metadata of paramMetadata) {
            const { routeParamName, entityType, parameterIndex } = metadata;

            // Fill in any gaps with undefined (for req, res, next, etc.)
            while (resolvedParams.length < parameterIndex) {
                resolvedParams.push(undefined);
            }

            // Get the route parameter value
            const paramValue = req.params?.[routeParamName];

            if (paramValue) {
                // Find repository for this entity type
                const repository = this.findRepositoryForEntity(target, entityType);

                if (repository) {
                    // Resolve entity using repository.find()
                    const entity = await repository.find(paramValue);
                    resolvedParams[parameterIndex] = entity;
                } else {
                    resolvedParams[parameterIndex] = undefined;
                }
            } else {
                resolvedParams[parameterIndex] = undefined;
            }
        }

        return resolvedParams;
    }

    /**
     * Find repository for a given entity type
     * User type → looks for userRepository
     */
    private findRepositoryForEntity(target: any, entityType: any): any {
        if (!entityType || !entityType.name) {
            return null;
        }

        const entityName = entityType.name;  // e.g., "User"
        const repositoryPropertyName = entityName.charAt(0).toLowerCase() + entityName.slice(1) + 'Repository';  // "userRepository"

        // Check if repository exists as a direct property on the controller
        const repository = (target as any)[repositoryPropertyName];

        return repository || null;
    }

    /**
     * Tells whether a response was sent (or started) on this request
     * @private
     */
    private isResponseSent(res: Response): boolean {
        return Boolean((res as any)._responseSent || res.writableEnded || res.headersSent);
    }

    /**
     * Runs one step of a chain (global middleware, route middleware or route handler)
     * Resolves "next" when the step called next() and no response was sent, "sent" when the response was sent:
     * the chain must stop there, whatever next() did. next(error) rejects, unless the response was already sent:
     * then nothing can answer the error, so it is logged at debug level and the chain stops.
     * @returns {Promise<'next' | 'sent'>}
     * @private
     */
    private runStep(step: Middleware | RouteHandler, req: Request, res: Response): Promise<'next' | 'sent'> {
        return new Promise<'next' | 'sent'>((resolve, reject) => {
            let settled = false;

            const settle = (error?: unknown) => {
                if (settled) return;
                settled = true;

                if (this.isResponseSent(res)) {
                    if (error) {
                        const message = error instanceof Error ? error.message : String(error);
                        loggerSingleton.debug(`next(error) after the response was sent, ignored: ${message}`);
                    }
                    resolve('sent');
                } else if (error) {
                    reject(error);
                } else {
                    resolve('next');
                }
            };

            const next: NextFunction = (err) => settle(err);

            // Called when the step returned (sync) or its promise resolved without next()
            const onReturn = () => {
                if (settled) return;
                if (this.isResponseSent(res)) {
                    settle();
                } else {
                    settled = true;
                    reject(new Error('Middleware or handler completed without calling next() or sending a response'));
                }
            };

            try {
                const result = (step as any)(req, res, next);

                if (result instanceof Promise) {
                    result.then(onReturn, (error) => {
                        if (settled) {
                            // Rejected after next() was called: the chain already moved on, it can't answer this error
                            const message = error instanceof Error ? error.message : String(error);
                            loggerSingleton.error(`Middleware or handler failed after calling next(): ${message}`);
                            return;
                        }
                        settle(error ?? new Error('Middleware or handler rejected'));
                    });
                } else {
                    // Synchronous step: give it a tick to call next() or answer
                    setImmediate(onReturn);
                }
            } catch (error) {
                if (!settled) settle(error ?? new Error('Middleware or handler threw'));
            }
        });
    }

    /**
     * Executes the global middlewares matching the path, in order
     * Stops as soon as one of them sends the response (F7)
     * @returns {Promise<boolean>} - True when a middleware sent the response (routing must be skipped)
     */
    async executeMiddlewares(req: Request, res: Response, pathname: string): Promise<boolean> {
        const matchingMiddlewares = this.middlewares.filter(mw =>
            this.matchMiddlewarePath(mw.path, pathname)
        );

        for (const mw of matchingMiddlewares) {
            if (this.isResponseSent(res)) return true;
            const outcome = await this.runStep(mw.middleware, req, res);
            if (outcome === 'sent') return true;
        }

        return this.isResponseSent(res);
    }

    /**
     * Executes route handlers (class middlewares, route middlewares, then the controller method), in order
     * Stops as soon as one of them sends the response: a middleware that answered keeps the route from running (F1)
     */
    private async executeHandlers(handlers: RouteHandler[], req: Request, res: Response): Promise<void> {
        for (const handler of handlers) {
            if (this.isResponseSent(res)) return;
            const outcome = await this.runStep(handler, req, res);
            if (outcome === 'sent') return;
        }
    }

    /**
     * Client address of a request (`trust proxy`, `client ip header`)
     * Warns once per process when a request carries the proxy header while no proxy is trusted: behind a proxy, every
     * client would then share the proxy's address (one rate limit for all).
     * @private
     */
    private resolveIp(req: Request): string {
        const header: string = this.getSetting('client ip header') || 'x-forwarded-for';
        if (this.getSetting('trust proxy') === false && req.headers[header] !== undefined && !LyraServer.warnedUntrustedProxyHeader) {
            LyraServer.warnedUntrustedProxyHeader = true;
            const name = header === 'x-forwarded-for' ? 'X-Forwarded-For' : header;
            loggerSingleton.warn(
                `A request carries ${name} but "trust proxy" is off: client IPs are the socket's (behind a proxy, every client ` +
                `shares the proxy's address and rate limit). Behind a proxy, set app.setSetting("trust proxy", 1) (one hop) ` +
                `or the proxies' addresses; otherwise ignore this warning.`
            );
        }
        return resolveClientIp(req, this.trustProxy, header);
    }

    // Main request handler
    async handleRequest(req: Request, res: Response, next?: NextFunction): Promise<void> {
        try {
            // Capture original URL before any modifications
            if (!req.originalUrl) {
                req.originalUrl = req.url;
            }

            // Store server reference for internal error forwarding
            req._server = this;

            // Use WHATWG URL API instead of deprecated url.parse()
            // Use a dummy base URL since req.url is relative
            const parsedUrl = new URL(req.url || '/', 'http://localhost');
            const pathname = parsedUrl.pathname;

            // Convert URLSearchParams to plain object
            const query: ParsedQuery = {};
            parsedUrl.searchParams.forEach((value, key) => {
                query[key] = value;
            });

            // Enhance request and response early
            req = this.createRequest(req, {}, query);
            res = this.createResponse(res, req);

            // Parse cookies
            req.cookies = this.parseCookies(req);

            // Client address, from the socket or the trusted proxies' header (trust proxy)
            req.ip = this.resolveIp(req);

            // parse multipart data


            // The route's upload options, for multipartMiddleware (it runs before routing, after authentication)
            (req as any)._lyraRoute = this.matchRoute(req.method as HttpMethod, pathname);

            // Execute middlewares early (including logger) so they run for all requests including 404s
            // OPTIONS requests are handled by optionsHandler middleware
            // A global middleware that answered (e.g. a CORS preflight, a maintenance page) ends the request
            if (await this.executeMiddlewares(req, res, pathname)) {
                return;
            }

            // Match route early to get parser type
            const route = this.matchRoute(req.method as HttpMethod, pathname);

            if (!route) {
                // Avoid infinite loop - don't try to handle error if already on an error route
                if (pathname.includes('/error/')) {
                    res.statusCode = 404;
                    res.end('Not Found');
                    return;
                }
                // Instead of redirecting, internally forward to the error handler
                // This preserves the original URL for logging
                const errorPath = `${this.basePath}/error/404`;
                const errorRoute = this.matchRoute('GET' as HttpMethod, errorPath);

                if (errorRoute) {
                    // Update request with error route params but keep original URL
                    req.params = errorRoute.params;
                    res.statusCode = 404;

                    // Execute error route handlers
                    await this.executeHandlers(errorRoute.handlers, req, res);
                    return;
                }

                // Fallback if no error route exists
                res.statusCode = 404;
                res.end('Not Found');
                return;
            }

            // Update request with route params
            req.params = route.params;

            // Parse body for POST/PUT/PATCH, and DELETE when it has one (F10); multipart bodies are already read by
            // multipartMiddleware
            req.body = {};
            const isMultipart = String(req.headers['content-type'] || '').includes('multipart/form-data');
            const hasBody = Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'] !== undefined;
            if (!isMultipart && (['POST', 'PUT', 'PATCH'].includes(req.method) || (req.method === 'DELETE' && hasBody))) {
                req.body = await this.parseBody(req, route.parserType);
            }

            // Execute route handlers (middlewares already executed above)
            await this.executeHandlers(route.handlers, req, res);

        } catch (error: any) {
            errorHandler(error, req, res, next);
        }
    }

    // Start the server
    /**
     * Start HTTP server on specified port
     * @param {number|string} port - Port number to listen on
     * @param {(() => void) | ListenOptions} [callbackOrOptions] - Callback when the server starts, or options:
     *   callback, gracefulShutdown (true or { timeout, signals }: app.close() on SIGTERM / SIGINT, then exit)
     * @returns {Promise<http.Server>} - HTTP server instance
     * @example
     * await app.listen(port, { gracefulShutdown: true, callback: () => console.log("ready") })
     */
    async listen(port: number|string, callbackOrOptions?: (() => void) | ListenOptions): Promise<http.Server> {
        const options: ListenOptions = typeof callbackOrOptions === 'function' ? { callback: callbackOrOptions } : (callbackOrOptions ?? {});
        const callback = options.callback;
        // Step 1: Auto-register services and repositories
        // (built-ins included: autoRegister registers them before injecting, F19)
        if (!this.servicesRegistered) {
            await this.autoRegister();
        }

        // Step 2: Load controllers (AFTER services are registered)
        if (!this.controllersLoaded) {
            await this.loadControllersAsync();
            this.controllersLoaded = true;
        }
        this.warnTrailingSlashCollisions();

        // Step 3: Discover and start scheduler jobs (if enabled)
        if (this.schedulerEnabled && this.scheduler) {
            await this.scheduler.discoverJobs('src/jobs');
            await this.scheduler.start();
        }

        // Step 4: Initialize cache manager (if enabled) - silently, status will be shown after server starts
        let redisStatus: {success: boolean, error?: string} | null = null;
        if (CacheAccessor.isEnabled()) {
            redisStatus = await cacheAccessor.initialize();
        }

        // Step 5: Start the HTTP server
        const server = http.createServer((req, res) => {
            this.handleRequest(req as Request, res as Response);
        });
        this.httpServer = server;
        // Open connections (keep-alive, slow downloads, upgraded WebSockets): app.close() destroys what is left
        server.on('connection', (socket) => {
            this.connections.add(socket);
            socket.once('close', () => this.connections.delete(socket));
        });
        if (options.gracefulShutdown) this.installSignalHandlers(options.gracefulShutdown);

        return new Promise((resolve) => {
            server.listen(port, () => {
                if (callback) callback();

                // Display Redis status AFTER server startup message
                if (redisStatus) {
                    if (redisStatus.success) {
                        LyraConsole.success("Redis connected successfully");
                    } else if (redisStatus.error) {
                        LyraConsole.error(redisStatus.error);
                    }
                }

                resolve(server);
            });
        });
    }
}

/** Options of app.listen() */
export interface ListenOptions {
    /** Called when the server listens */
    callback?: () => void;
    /**
     * app.close() on SIGTERM / SIGINT (container restarts, Ctrl+C), then the process exits. true: defaults
     * (timeout 10 s, SIGTERM and SIGINT)
     */
    gracefulShutdown?: boolean | { timeout?: number; signals?: NodeJS.Signals[] };
}

/** Splits app.get / post... arguments: an options object (upload, parserType) and the handlers */
function splitRouteArgs(args: (RouteHandler | AppRouteOptions)[]): { routeHandlers: RouteHandler[]; options: AppRouteOptions } {
    const options: AppRouteOptions = {};
    const routeHandlers: RouteHandler[] = [];
    for (const arg of args) {
        if (typeof arg === 'function') routeHandlers.push(arg as RouteHandler);
        else if (arg && typeof arg === 'object') Object.assign(options, arg);
    }
    return { routeHandlers, options };
}

let shutdownDone: Promise<void> | null = null;

/**
 * Closes what the core opened (the database pool, the cache's Redis connection), so a script exits by itself
 * Idempotent. For an app, app.close() also stops the server and the scheduler.
 * @example
 * await doTheWork()
 * await shutdown()
 */
export function shutdown(): Promise<void> {
    shutdownDone ??= (async () => {
        await cacheAccessor.disconnect().catch(() => {});
        await db.end().catch(() => {});
    })();
    return shutdownDone;
}

export function createServer(): LyraServer {
    return new LyraServer();
}