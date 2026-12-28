import jwt from "jsonwebtoken";
import { User } from "../loader/index.js";
import { ProtectedRouteType } from "../types/index.js";
/** Which token is being checked, and the request when there is one */
export type AuthContext = {
    kind: "access" | "refresh";
    req?: unknown;
};
/**
 * Checks applied whenever a token authenticates (requests, authenticateToken, authenticateRefreshToken), sync or
 * async. false: the token is refused (signed out). A check that throws (e.g. its database is down): the request is
 * answered 503, so clients keep their session and retry.
 */
export type AuthChecks = {
    /** false when the account can't sign in any more (deleted, banned...: the app decides) */
    isUserActive?: (user: any, context: AuthContext) => boolean | Promise<boolean>;
    /** false when the token's session has ended (signed out, revoked...), e.g. from a sessionId claim */
    isSessionActive?: (claims: jwt.JwtPayload, user: any, context: AuthContext) => boolean | Promise<boolean>;
};
/** An authenticated token */
export type Authentication = {
    user: any;
    claims: jwt.JwtPayload;
};
/**
 * AccessControl class
 * Handles authentication, authorization, and JWT token management
 * Provides role-based access control (RBAC) with role hierarchy support
 * Manages JWT token generation, validation, and refresh
 */
export declare class AccessControl {
    private static authChecks;
    /** The "authentication check failed" error is logged once per outage */
    private static authOutage;
    /**
     * Sets the checks applied whenever a token authenticates (called by app.useAuthChecks)
     * @param {AuthChecks} checks - isUserActive / isSessionActive
     */
    static setAuthChecks(checks?: AuthChecks): void;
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
    static authenticateToken(token: string | null | undefined, req?: unknown): Promise<Authentication | null>;
    /**
     * Authenticates a refresh token (verified with secret_key_refresh), with the same checks (context.kind "refresh")
     * @see authenticateToken
     */
    static authenticateRefreshToken(token: string | null | undefined, req?: unknown): Promise<Authentication | null>;
    private static authenticate;
    /**
     * Builds a role hierarchy map with inherited roles
     * Recursively resolves role inheritance from security configuration
     * @returns {Record<string, Set<string>>} - Map of roles to their inherited roles
     * @example
     * const roleMap = AccessControl.getRoleMap()
     * // { ROLE_ADMIN: Set(['ROLE_USER', 'ROLE_GUEST']), ... }
     */
    static getRoleMap(): Record<string, Set<string>>;
    /**
     * Normalizes a request path for access rules: no query string or fragment, no trailing slash ("/" stays "/")
     * @param {string} routePath - Request URL or path
     * @returns {string} - Normalized pathname
     * @private
     */
    private static normalizePath;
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
    static getAccessRule(routePath: string): ProtectedRouteType | null;
    /**
     * Checks if a route is protected by access control (an access_control rule covers it, see getAccessRule)
     * @param {string} routePath - Route path to check
     * @returns {boolean} - True if an access_control rule applies to the path
     * @example
     * const isProtected = AccessControl.isRouteProtected('/api/admin/users')
     */
    static isRouteProtected(routePath: string): boolean;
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
    static canAccessRoute(user: typeof User, route: ProtectedRouteType): Promise<boolean>;
    /**
     * Decodes a JWT token without verification
     * @param {string} token - JWT token to decode
     * @returns {Promise<jwt.JwtPayload>} - Decoded token payload
     * @example
     * const payload = await AccessControl.decodeToken(token)
     */
    static decodeToken(token: string): Promise<jwt.JwtPayload>;
    /**
     * Validates a JWT access token
     * Verifies signature and expiration using configured secret and algorithm
     * @param {string} token - JWT token to validate
     * @returns {jwt.JwtPayload} - Verified token payload
     * @throws {Error} - If token invalid or expired
     * @example
     * const payload = AccessControl.isTokenValid(token)
     */
    static isTokenValid(token: string): jwt.JwtPayload;
    /**
     * Validates a JWT refresh token
     * Verifies signature and expiration using configured refresh secret
     * @param {string} refreshToken - JWT refresh token to validate
     * @throws {Error} - If refresh token invalid or expired
     * @example
     * AccessControl.checkRefreshTokenValid(refreshToken)
     */
    static checkRefreshTokenValid(refreshToken: string): void;
    /**
     * Generates a new JWT access token for a user
     * Includes user ID in payload with configured expiration
     * @param {typeof User} user - User object to generate token for
     * @returns {Promise<string>} - Signed JWT access token
     * @example
     * const token = await AccessControl.getNewToken(user)
     * const withSession = await AccessControl.getNewToken(user, { sessionId: session.identifier })
     */
    static getNewToken(user: typeof User, extraClaims?: Record<string, unknown>): Promise<string>;
    /**
     * Generates a new JWT refresh token for a user
     * Includes user ID in payload with longer expiration than access token
     * @param {typeof User} user - User object to generate refresh token for
     * @returns {Promise<string>} - Signed JWT refresh token
     * @example
     * const refreshToken = await AccessControl.getNewRefreshToken(user)
     */
    static getNewRefreshToken(user: typeof User, extraClaims?: Record<string, unknown>): Promise<string>;
    /**
     * Checks if user has a role higher than the specified role in hierarchy
     * Returns false if user has the exact role (not higher)
     * @param {typeof User} user - User object with role property
     * @param {string} role - Role to compare against
     * @returns {boolean} - True if user's role is higher in hierarchy
     * @example
     * const isHigher = AccessControl.hasRoleHigherThan(user, 'ROLE_USER')
     */
    static hasRoleHigherThan(user: typeof User, role: string): boolean;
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
    static hasRole(user: typeof User, role: string): boolean;
    /**
     * Checks if user owns a specific resource
     * Compares user ID with resource owner ID
     * @param {typeof User} user - User object with id property
     * @param {number | string} resourceOwnerId - ID of the resource owner
     * @returns {boolean} - True if user owns the resource
     * @example
     * const isOwner = AccessControl.isOwner(user, post.authorId)
     */
    static isOwner(user: typeof User, resourceOwnerId: number | string): boolean;
}
