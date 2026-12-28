import { NextFunction, Request, Response } from "@/core/server"

import { ForbiddenException, UnauthorizedException } from "@/core/errors"
import { User } from "@/core/loader"
import { AccessControl } from "@/core/security"

/**
 * Route middleware: the signed-in user must have one of the roles, directly or through security.yaml role_hierarchy
 * @param {...string} roles - Accepted roles (any of them)
 * @returns A middleware throwing UnauthorizedException (401) without a user, ForbiddenException (403) without a role
 * @throws {Error} - When called without a role
 * @example
 * @Get({ path: "/reports", middlewares: [requireRole("ROLE_ADMIN")] })
 * @Delete({ path: "/:post", middlewares: [requireRole("ROLE_MODERATOR", "ROLE_ADMIN")] })
 */
export const requireRole = (...roles: string[]) => {
  if (roles.length === 0) throw new Error("requireRole() needs at least one role")

  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) throw new UnauthorizedException()
    if (!roles.some((role) => AccessControl.hasRole(req.user as typeof User, role))) {
      throw new ForbiddenException("Access denied")
    }
    next()
  }
}
