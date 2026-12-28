import jwt from "jsonwebtoken";
import { SecurityConfig } from "../config/index.js";
import { ServiceUnavailableException, UnauthorizedException } from "../errors/index.js";
import { getUserRepository } from "../loader/index.js";
import { logger } from "../logger/index.js";
/**
 * AccessControl class
 * Handles authentication, authorization, and JWT token management
 * Provides role-based access control (RBAC) with role hierarchy support
 * Manages JWT token generation, validation, and refresh
 */
export class AccessControl {
    /**
     * Sets the checks applied whenever a token authenticates (called by app.useAuthChecks)
     * @param {AuthChecks} checks - isUserActive / isSessionActive
     */
    static setAuthChecks(checks = {}) {
        AccessControl.authChecks = { ...checks };
        AccessControl.authOutage = false;
    }
    /**
     * Authenticates an access token: verified, its user loaded, the auth checks applied
     * The same path as requests, for code outside one (WebSocket handshakes, jobs).
     * @param {string} token - Access token (JWT)
     * @param {unknown} [req] - Request, passed to the checks
     * @returns {Promise<Authentication | null>} - The user and claims, or null (invalid / expired token, no such user,
     *   refused by a check)
     * @throws {ServiceUnavailableException} - When the user can't be loaded or a check throws (try again later)
     * @example
     * const auth = await AccessControl.authenticateToken(token)
     * if (!auth) return socket.disconnect()
     */
    static async authenticateToken(token, req) {
        return AccessControl.authenticate(token, "access", req);
    }
    /**
     * Authenticates a refresh token (verified with secret_key_refresh), with the same checks (context.kind "refresh")
     * @see authenticateToken
     */
    static async authenticateRefreshToken(token, req) {
        return AccessControl.authenticate(token, "refresh", req);
    }
    static async authenticate(token, kind, req) {
        if (!token || typeof token !== "string")
            return null;
        let claims;
        try {
            const jwtConfig = new SecurityConfig().getConfig().jwt;
            const secret = kind === "refresh" ? jwtConfig.secret_key_refresh : jwtConfig.secret_key;
            const decoded = jwt.verify(token, secret, { algorithms: [jwtConfig.algorithm] });
            if (!decoded || typeof decoded !== "object")
                return null;
            claims = decoded;
        }
        catch (_a) {
            return null; // invalid, expired, or signed with another secret
        }
        if (claims.id === undefined || claims.id === null)
            return null;
        const context = { kind, req };
        try {
            const UserRepositoryClass = await getUserRepository();
            if (!UserRepositoryClass)
                return null;
            const user = await new UserRepositoryClass().find(claims.id);
            if (!user)
                return null;
            const { isUserActive, isSessionActive } = AccessControl.authChecks;
            if (isUserActive && !(await isUserActive(user, context)))
                return null;
            if (isSessionActive && !(await isSessionActive(claims, user, context)))
                return null;
            AccessControl.authOutage = false;
            return { user, claims };
        }
        catch (error) {
            // Fail closed, but not as "signed out": a 401 would make clients drop their session during an outage
            if (!AccessControl.authOutage) {
                AccessControl.authOutage = true;
                const message = error instanceof Error ? error.message : String(error);
                logger.error(`Authentication check failed (${message}): requests with a token are answered 503 until it works again`);
            }
            throw new ServiceUnavailableException("Authentication is temporarily unavailable", error instanceof Error ? error : undefined);
        }
    }
    /**
     * Builds a role hierarchy map with inherited roles
     * Recursively resolves role inheritance from security configuration
     * @returns {Record<string, Set<string>>} - Map of roles to their inherited roles
     * @example
     * const roleMap = AccessControl.getRoleMap()
     * // { ROLE_ADMIN: Set(['ROLE_USER', 'ROLE_GUEST']), ... }
     */
    static getRoleMap() {
        const hierarchy = new SecurityConfig().getConfig().role_hierarchy;
        const resolved = {};
        const resolve = (role) => {
            if (resolved[role])
                return resolved[role];
            const children = Array.isArray(hierarchy[role]) ? hierarchy[role] : [hierarchy[role]];
            const result = new Set(children);
            for (const child of children) {
                if (hierarchy[child]) {
                    for (const r of resolve(child))
                        result.add(r);
                }
            }
            resolved[role] = result;
            return result;
        };
        for (const role of Object.keys(hierarchy))
            resolve(role);
        return resolved;
    }
    /**
     * Normalizes a request path for access rules: no query string or fragment, no trailing slash ("/" stays "/")
     * @param {string} routePath - Request URL or path
     * @returns {string} - Normalized pathname
     * @private
     */
    static normalizePath(routePath) {
        let pathname = (routePath || "/").split(/[?#]/)[0] || "/";
        if (!pathname.startsWith("/"))
            pathname = `/${pathname}`;
        while (pathname.length > 1 && pathname.endsWith("/"))
            pathname = pathname.slice(0, -1);
        return pathname;
    }
    /**
     * Finds the access_control rule (security.yaml) that applies to a request path
     * A rule covers its own path and every path below it at a segment boundary: "/api/admin" covers "/api/admin"
     * and "/api/admin/users", not "/api/administrator" nor "/api". When several rules match, the longest path wins
     * (whatever their order in the file). The query string and trailing slashes are ignored.
     * @param {string} routePath - Request pathname (or URL)
     * @returns {ProtectedRouteType | null} - The rule that applies, or null when the path is not protected
     * @example
     * const rule = AccessControl.getAccessRule('/api/admin/users') // { path: '/api/admin', roles: ['ROLE_ADMIN'] }
     */
    static getAccessRule(routePath) {
        const securityConfig = new SecurityConfig().getConfig();
        const rules = Array.isArray(securityConfig === null || securityConfig === void 0 ? void 0 : securityConfig.access_control) ? securityConfig.access_control : [];
        const pathname = AccessControl.normalizePath(routePath);
        let best = null;
        let bestLength = -1;
        for (const rule of rules) {
            if (!rule || typeof rule.path !== "string")
                continue;
            const rulePath = AccessControl.normalizePath(rule.path);
            const matches = rulePath === "/" || pathname === rulePath || pathname.startsWith(`${rulePath}/`);
            if (matches && rulePath.length > bestLength) {
                best = rule;
                bestLength = rulePath.length;
            }
        }
        return best;
    }
    /**
     * Checks if a route is protected by access control (an access_control rule covers it, see getAccessRule)
     * @param {string} routePath - Route path to check
     * @returns {boolean} - True if an access_control rule applies to the path
     * @example
     * const isProtected = AccessControl.isRouteProtected('/api/admin/users')
     */
    static isRouteProtected(routePath) {
        return AccessControl.getAccessRule(routePath) !== null;
    }
    /**
     * Checks if user can access a specific route based on roles
     * Considers both direct role and inherited roles from hierarchy
     * @param {typeof User} user - User object with role property
     * @param {ProtectedRouteType} route - Protected route with allowed roles
     * @returns {Promise<boolean>} - True if user has permission
     * @throws {UnauthorizedException} - If user or route not provided
     * @example
     * const canAccess = await AccessControl.canAccessRoute(user, route)
     */
    static async canAccessRoute(user, route) {
        if (!user || !user.role || !route)
            throw new UnauthorizedException("No user or route provided");
        const roleMap = AccessControl.getRoleMap();
        const userRoles = new Set([user.role]);
        const inheritedRoles = roleMap[user.role];
        if (inheritedRoles) {
            for (const r of inheritedRoles)
                userRoles.add(r);
        }
        const allowedRoles = route.roles;
        return allowedRoles.some((role) => userRoles.has(role));
    }
    /**
     * Decodes a JWT token without verification
     * @param {string} token - JWT token to decode
     * @returns {Promise<jwt.JwtPayload>} - Decoded token payload
     * @example
     * const payload = await AccessControl.decodeToken(token)
     */
    static async decodeToken(token) {
        return jwt.decode(token);
    }
    /**
     * Validates a JWT access token
     * Verifies signature and expiration using configured secret and algorithm
     * @param {string} token - JWT token to validate
     * @returns {jwt.JwtPayload} - Verified token payload
     * @throws {Error} - If token invalid or expired
     * @example
     * const payload = AccessControl.isTokenValid(token)
     */
    static isTokenValid(token) {
        const securityConfig = new SecurityConfig().getConfig();
        return jwt.verify(token, securityConfig.jwt.secret_key, { algorithms: [securityConfig.jwt.algorithm] });
    }
    /**
     * Validates a JWT refresh token
     * Verifies signature and expiration using configured refresh secret
     * @param {string} refreshToken - JWT refresh token to validate
     * @throws {Error} - If refresh token invalid or expired
     * @example
     * AccessControl.checkRefreshTokenValid(refreshToken)
     */
    static checkRefreshTokenValid(refreshToken) {
        const securityConfig = new SecurityConfig().getConfig();
        jwt.verify(refreshToken, securityConfig.jwt.secret_key_refresh, { algorithms: [securityConfig.jwt.algorithm] });
    }
    /**
     * Generates a new JWT access token for a user
     * Includes user ID in payload with configured expiration
     * @param {typeof User} user - User object to generate token for
     * @returns {Promise<string>} - Signed JWT access token
     * @example
     * const token = await AccessControl.getNewToken(user)
     * const withSession = await AccessControl.getNewToken(user, { sessionId: session.identifier })
     */
    static async getNewToken(user, extraClaims = {}) {
        const securityConfig = new SecurityConfig().getConfig();
        // The app's claims (e.g. sessionId, read back by isSessionActive); id is always the user's
        return jwt.sign({ ...extraClaims, id: user.id }, securityConfig.jwt.secret_key, {
            expiresIn: securityConfig.jwt.token_expiration,
            algorithm: securityConfig.jwt.algorithm
        });
    }
    /**
     * Generates a new JWT refresh token for a user
     * Includes user ID in payload with longer expiration than access token
     * @param {typeof User} user - User object to generate refresh token for
     * @returns {Promise<string>} - Signed JWT refresh token
     * @example
     * const refreshToken = await AccessControl.getNewRefreshToken(user)
     */
    static async getNewRefreshToken(user, extraClaims = {}) {
        const securityConfig = new SecurityConfig().getConfig();
        return jwt.sign({ ...extraClaims, id: user.id }, securityConfig.jwt.secret_key_refresh, {
            expiresIn: securityConfig.jwt.refresh_token_expiration,
            algorithm: securityConfig.jwt.algorithm
        });
    }
    /**
     * Checks if user has a role higher than the specified role in hierarchy
     * Returns false if user has the exact role (not higher)
     * @param {typeof User} user - User object with role property
     * @param {string} role - Role to compare against
     * @returns {boolean} - True if user's role is higher in hierarchy
     * @example
     * const isHigher = AccessControl.hasRoleHigherThan(user, 'ROLE_USER')
     */
    static hasRoleHigherThan(user, role) {
        if (!user || !user.role)
            return false;
        const roleMap = AccessControl.getRoleMap();
        const userInheritedRoles = roleMap[user.role];
        if (user.role === role)
            return false;
        return userInheritedRoles ? userInheritedRoles.has(role) : false;
    }
    /**
     * Checks if user has a role, directly or inherited through security.yaml role_hierarchy
     * @param {typeof User} user - User object with role property
     * @param {string} role - Role to check (e.g. 'ROLE_ADMIN')
     * @returns {boolean} - True if the user's role is that role or inherits it
     * @example
     * // with role_hierarchy: { ROLE_SUPER_ADMIN: ROLE_ADMIN, ROLE_ADMIN: ROLE_USER }
     * AccessControl.hasRole({ role: 'ROLE_SUPER_ADMIN' }, 'ROLE_ADMIN') // true
     * AccessControl.hasRole({ role: 'ROLE_USER' }, 'ROLE_ADMIN') // false
     */
    static hasRole(user, role) {
        if (!user || !user.role)
            return false;
        if (user.role === role)
            return true;
        const inheritedRoles = AccessControl.getRoleMap()[user.role];
        return inheritedRoles ? inheritedRoles.has(role) : false;
    }
    /**
     * Checks if user owns a specific resource
     * Compares user ID with resource owner ID
     * @param {typeof User} user - User object with id property
     * @param {number | string} resourceOwnerId - ID of the resource owner
     * @returns {boolean} - True if user owns the resource
     * @example
     * const isOwner = AccessControl.isOwner(user, post.authorId)
     */
    static isOwner(user, resourceOwnerId) {
        if (!user || !user.id || !resourceOwnerId)
            return false;
        return String(user.id) === String(resourceOwnerId);
    }
}
AccessControl.authChecks = {};
/** The "authentication check failed" error is logged once per outage */
AccessControl.authOutage = false;
//# sourceMappingURL=AccessControl.js.map