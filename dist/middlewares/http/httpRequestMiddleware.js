import { AccessControl } from "../../security/index.js";
/**
 * The token of a request: cookie `Token` first, then `Authorization: Bearer`
 */
export const tokenOf = (req) => {
    var _a;
    const cookie = (_a = req.cookies) === null || _a === void 0 ? void 0 : _a.Token;
    if (cookie)
        return cookie;
    const authHeader = req.headers.authorization;
    return authHeader && authHeader.startsWith("Bearer ") ? authHeader.substring(7) : undefined;
};
/**
 * Authentication middleware (global)
 * Sets `req.user` (or null) and `req.auth = { claims }` from the request's token, through
 * AccessControl.authenticateToken: the token verified, its user loaded, the app's checks applied
 * (app.useAuthChecks). A refused token counts as signed out; when a check (or the user lookup) fails, the request is
 * answered 503 (ServiceUnavailableException), so clients keep their session and retry.
 * @param {Request} req - Request object
 * @param {Response} _res - Response object
 * @param {NextFunction} next - Next function
 */
export const httpRequestMiddleware = async (req, _res, next) => {
    req.user = null;
    req.auth = undefined;
    const token = tokenOf(req);
    if (!token)
        return next();
    try {
        const authentication = await AccessControl.authenticateToken(token, req);
        if (authentication) {
            req.user = authentication.user;
            req.auth = { claims: authentication.claims };
        }
        next();
    }
    catch (error) {
        next(error); // ServiceUnavailableException (503)
    }
};
//# sourceMappingURL=httpRequestMiddleware.js.map