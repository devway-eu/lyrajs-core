import { NextFunction, Request, Response } from "../../server/index.js";
/**
 * Route middleware: the signed-in user must have one of the roles, directly or through security.yaml role_hierarchy
 * @param {...string} roles - Accepted roles (any of them)
 * @returns A middleware throwing UnauthorizedException (401) without a user, ForbiddenException (403) without a role
 * @throws {Error} - When called without a role
 * @example
 * @Get({ path: "/reports", middlewares: [requireRole("ROLE_ADMIN")] })
 * @Delete({ path: "/:post", middlewares: [requireRole("ROLE_MODERATOR", "ROLE_ADMIN")] })
 */
export declare const requireRole: (...roles: string[]) => (req: Request, _res: Response, next: NextFunction) => void;
