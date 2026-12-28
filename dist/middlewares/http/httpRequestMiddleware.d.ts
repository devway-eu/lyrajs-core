import { NextFunction, Request, Response } from "../../server/index.js";
/**
 * The token of a request: cookie `Token` first, then `Authorization: Bearer`
 */
export declare const tokenOf: (req: Request) => string | undefined;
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
export declare const httpRequestMiddleware: (req: Request, _res: Response, next: NextFunction) => Promise<void>;
