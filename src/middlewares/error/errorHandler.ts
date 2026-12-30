import { NextFunction, Request, Response } from "@/core/server"

import { Config } from "@/core/config"
import { logger } from "@/core/logger"
import { HttpException } from "@/core/errors"
import { ErrorResponse, HttpExceptionType } from "@/core/types/Errors"

/**
 * Checks if the application is running in production mode
 * @returns {boolean} - True if api_env is 'prod' or 'production'
 * @private
 */
const isProduction = (): boolean => {
  const apiEnv = new Config().getParam("api_env")
  return apiEnv === "prod" || apiEnv === "production"
}

/**
 * Gets the appropriate error message for the client
 * Hides internal server error details in production
 * @param {HttpException} error - The error object
 * @returns {string} - Sanitized error message
 * @private
 */
const getErrorMessage = (error: HttpException): string => {
  if (isProduction() && error.status === 500) {
    return "Internal Server Error"
  }
  return error.message || "An error occurred"
}

/**
 * Logs an error answer to the console and the log file (same rule for both)
 * - 4xx (expected refusals: 401, 403, 404, 429...): one warning line, no stack
 * - 5xx: error line with User-Agent and IP, then the stack (outside production)
 * @param {HttpException} error - The error object
 * @param {number} status - The status the request is answered with
 * @param {Request} req - Request object
 * @private
 */
const logError = (error: HttpException, status: number, req: Request): void => {
  const timestamp = new Date().toISOString()
  const method = req.method
  const path = req.originalUrl || req.url || "unknown"
  const message = error?.message || String(error)
  const line = `[${timestamp}] ${method} ${path} - ${status} - ${message}`

  if (status < 500) {
    logger.warn(line)
    return
  }

  const userAgent = req.headers["user-agent"] || "unknown"
  const ip = req.ip || req.socket?.remoteAddress || "unknown"
  logger.error(`${line} | User-Agent: ${userAgent} | IP: ${ip}`)

  if (!isProduction() && error?.stack) {
    logger.error(`Stack: ${error.stack}`)
  }
}

/**
 * Global error handler middleware
 * Catches all errors thrown in the application and redirects to ErrorController routes or formats them as JSON responses
 * Logs errors with request context and handles production/development differences
 * @param {HttpExceptionType} error - The error object (HttpException or generic error)
 * @param {Request} req - Express request object
 * @param {Response} res - Express response object
 * @param {NextFunction} _next - Express next function (unused)
 * @example
 * import { errorHandler } from '@lyra-js/core'
 * app.use(errorHandler) // Must be last middleware
 */
export const errorHandler = async (error: HttpExceptionType, req: Request, res: Response, _next?: NextFunction): Promise<void> => {
  const httpError = error as HttpException
  const status = httpError.status || 500

  logError(httpError, status, req)

  // Don't send response if headers were already sent
  if (res.headersSent) {
    return
  }

  // Try to internally forward to ErrorController route if it exists
  // Avoid infinite loop - don't forward if already on an error route
  const isErrorRoute = req.url?.startsWith('/error/') || req.url?.includes('/error/')

  if (!isErrorRoute && (req as any)._server) {
    // Get base path from config (e.g., '/api')
    let basePath = ''
    try {
      basePath = new Config().get("router.base_path") || ''
    } catch (error) {
      basePath = ''
    }

    const errorRoutes: { [key: number]: string } = {
      400: `${basePath}/error/400`,
      401: `${basePath}/error/401`,
      403: `${basePath}/error/403`,
      404: `${basePath}/error/404`,
      409: `${basePath}/error/409`,
      422: `${basePath}/error/422`,
      500: `${basePath}/error/500`
    }

    const errorPath = errorRoutes[status]

    if (errorPath) {
      // Internally forward to error route (preserves original URL for logging)
      const server = (req as any)._server;
      const errorRoute = server.matchRoute('GET', errorPath);

      if (errorRoute) {
        req.params = errorRoute.params;
        // The route can answer with the thrown message (and status): without it, it could only show a fixed text
        req.error = httpError;
        res.statusCode = status;

        // Execute error route handlers
        try {
          await server.executeHandlers(errorRoute.handlers, req, res);
          return;
        } catch (handlerError: any) {
          // If error handler itself fails, fall through to JSON response
          logger.error(`Error handler failed: ${handlerError?.message || String(handlerError)}`);
        }
      }
    }
  }

  // Fallback to JSON response if no error route exists or redirect is not available
  const errorResponse: ErrorResponse = {
    status,
    message: getErrorMessage(httpError),
    path: req.url || "unknown",
    timestamp: new Date().toISOString()
  }

  const requestId = req.headers["x-request-id"] as string
  if (requestId) {
    errorResponse.requestId = requestId
  }

  const retryAfter = (httpError as { retryAfter?: unknown }).retryAfter
  if (typeof retryAfter === "number" && Number.isFinite(retryAfter)) {
    errorResponse.retryAfter = retryAfter
  }

  res.status(status).json(errorResponse)
}
