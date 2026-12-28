import { ForbiddenException, UnauthorizedException } from "../../errors/index.js";
import { AccessControl } from "../../security/index.js";
import { tokenOf } from "../../middlewares/http/httpRequestMiddleware.js";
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
export const accessMiddleware = async (req, _res, next) => {
    var _a;
    try {
        const rule = AccessControl.getAccessRule(req.url || "/");
        if (!rule)
            return next();
        if (req.user === undefined) {
            // Nothing authenticated before (no httpRequestMiddleware): the same path, checks and 503 included
            const authentication = await AccessControl.authenticateToken(tokenOf(req), req);
            req.user = (_a = authentication === null || authentication === void 0 ? void 0 : authentication.user) !== null && _a !== void 0 ? _a : null;
            if (authentication)
                req.auth = { claims: authentication.claims };
        }
        const user = req.user;
        if (!user)
            throw new UnauthorizedException("Authentication required");
        const roles = Array.isArray(rule.roles) ? rule.roles : [rule.roles];
        if (!roles.some((role) => AccessControl.hasRole(user, role))) {
            throw new ForbiddenException("Access denied");
        }
        return next();
    }
    catch (error) {
        return next(error);
    }
};
//# sourceMappingURL=accessMiddleware.js.map