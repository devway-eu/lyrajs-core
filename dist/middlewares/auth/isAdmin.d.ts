/**
 * Admin authorization middleware
 * Verifies that the authenticated user has ROLE_ADMIN, directly or through security.yaml role_hierarchy
 * (e.g. ROLE_SUPER_ADMIN: ROLE_ADMIN)
 * Throws UnauthorizedException (401) if not authenticated, ForbiddenException (403) if not admin
 * Same as requireRole("ROLE_ADMIN")
 * @throws {UnauthorizedException} - When no user is authenticated
 * @throws {ForbiddenException} - When the user doesn't have ROLE_ADMIN
 * @example
 * import { isAdmin } from '@lyra-js/core'
 * app.delete('/users/:id', isAdmin, (req, res) => {
 *   // Only admins can access this
 * })
 */
export declare const isAdmin: (req: import("../../index.js").Request, _res: import("../../index.js").Response, next: import("../../index.js").NextFunction) => void;
