import { NextFunction, Request, Response } from "../../server/index.js";
/**
 * Access control middleware
 * Enforces the access_control rules of security.yaml: a rule covers its path and every path below it
 * (segment boundary, query string and trailing slash ignored); when several rules match, the longest path wins.
 * The user must have one of the rule's roles, directly or through role_hierarchy.
 * Reuses req.user as set by httpRequestMiddleware (no second token check or user query); authenticates from the
 * token itself only when nothing did before.
 * @param {Request} req - Request object
 * @param {Response} _res - Response object
 * @param {NextFunction} next - Next function
 * @throws {UnauthorizedException} - When the path is protected and no user is authenticated (401)
 * @throws {ForbiddenException} - When the user has none of the rule's roles (403)
 * @example
 * # security.yaml
 * access_control:
 *   - { path: /api/admin, roles: [ROLE_ADMIN] }      # /api/admin, /api/admin/users...
 *   - { path: /api/admin/stats, roles: [ROLE_USER] } # longer path: wins under /api/admin/stats
 */
export declare const accessMiddleware: (req: Request, _res: Response, next: NextFunction) => Promise<void>;
