import { HTTP_STATUS } from "../errors/HttpStatus.js";
/**
 * HttpException class
 * Base exception class for HTTP-related errors
 * Extends native Error with HTTP status code and optional error details
 */
export class HttpException extends Error {
    /**
     * Creates a new HttpException
     * @param {string} message - Error message
     * @param {HttpStatus} status - HTTP status code
     * @param {Error} errors - Optional nested error for additional context
     * @example
     * throw new HttpException('Custom error', HTTP_STATUS.BAD_REQUEST)
     */
    constructor(message, status, errors) {
        super(message);
        this.status = status;
        this.message = message;
        this.errors = errors;
    }
}
/**
 * ValidationException class
 * Thrown when request validation fails (400 Bad Request)
 */
export class ValidationException extends HttpException {
    /**
     * Creates a new ValidationException
     * @param {string} message - Validation error message (default: 'Validation Error')
     * @param {Error} errors - Optional nested error with validation details
     * @example
     * throw new ValidationException('Email format is invalid')
     */
    constructor(message = "Validation Error", errors) {
        super(message, HTTP_STATUS.BAD_REQUEST, errors);
    }
}
/**
 * UnauthorizedException class
 * Thrown when authentication is required but not provided (401 Unauthorized)
 */
export class UnauthorizedException extends HttpException {
    /**
     * Creates a new UnauthorizedException
     * @param {string} message - Authorization error message (default: 'Unauthorized')
     * @param {Error} errors - Optional nested error
     * @example
     * throw new UnauthorizedException('Missing authentication token')
     */
    constructor(message = "Unauthorized", errors) {
        super(message, HTTP_STATUS.UNAUTHORIZED, errors);
    }
}
/**
 * ForbiddenException class
 * Thrown when authenticated user lacks permissions (403 Forbidden)
 */
export class ForbiddenException extends HttpException {
    /**
     * Creates a new ForbiddenException
     * @param {string} message - Forbidden error message (default: 'Forbidden')
     * @param {Error} errors - Optional nested error
     * @example
     * throw new ForbiddenException('Insufficient permissions to access this resource')
     */
    constructor(message = "Forbidden", errors) {
        super(message, HTTP_STATUS.FORBIDDEN, errors);
    }
}
/**
 * NotFoundException class
 * Thrown when a requested resource cannot be found (404 Not Found)
 */
export class NotFoundException extends HttpException {
    /**
     * Creates a new NotFoundException
     * @param {string} resource - Optional resource name to include in error message
     * @example
     * throw new NotFoundException('User')
     * throw new NotFoundException() // Generic "Resource not found"
     */
    constructor(resource) {
        super(resource ? `${resource} not found` : `Resource not found`, HTTP_STATUS.NOT_FOUND);
    }
}
/**
 * MethodNotAllowedException class
 * Thrown when HTTP method is not supported for the endpoint (405 Method Not Allowed)
 */
export class MethodNotAllowedException extends HttpException {
    /**
     * Creates a new MethodNotAllowedException
     * @param {string} message - Error message (default: 'Method Not Allowed')
     * @param {Error} errors - Optional nested error
     * @example
     * throw new MethodNotAllowedException('POST method not allowed on this endpoint')
     */
    constructor(message = "Method Not Allowed", errors) {
        super(message, HTTP_STATUS.METHOD_NOT_ALLOWED, errors);
    }
}
/**
 * InternalServerErrorException class
 * Thrown when an unexpected server error occurs (500 Internal Server Error)
 */
export class InternalServerErrorException extends HttpException {
    /**
     * Creates a new InternalServerErrorException
     * @param {string} message - Error message (default: 'Internal Server Error')
     * @param {Error} errors - Optional nested error with details
     * @example
     * throw new InternalServerErrorException('Database connection failed')
     */
    constructor(message = "Internal Server Error", errors) {
        super(message, HTTP_STATUS.INTERNAL_SERVER_ERROR, errors);
    }
}
/**
 * TooManyRequestsException class
 * Thrown when a rate limit is exceeded (429 Too Many Requests)
 * `retryAfter` (seconds) is added to the error handler's JSON answer
 */
export class TooManyRequestsException extends HttpException {
    /**
     * Creates a new TooManyRequestsException
     * @param {string} message - Error message (default: 'Too Many Requests')
     * @param {number} retryAfter - Optional number of seconds to wait before retrying
     * @param {Error} errors - Optional nested error
     * @example
     * throw new TooManyRequestsException('Too many attempts, please try again later', 60)
     */
    constructor(message = "Too Many Requests", retryAfter, errors) {
        super(message, HTTP_STATUS.TOO_MANY_REQUESTS, errors);
        this.retryAfter = retryAfter;
    }
}
/**
 * ConflictException class
 * Thrown when a request conflicts with the current state, e.g. a duplicate of a unique row (409 Conflict)
 */
export class ConflictException extends HttpException {
    /**
     * Creates a new ConflictException
     * @param {string} message - Error message (default: 'Conflict')
     * @param {Error} errors - Optional nested error (e.g. the driver's duplicate-key error)
     * @example
     * if (isUniqueViolation(error, "idx_follow_follower_followed")) throw new ConflictException("Already following")
     */
    constructor(message = "Conflict", errors) {
        super(message, HTTP_STATUS.CONFLICT, errors);
    }
}
/**
 * ServiceUnavailableException class
 * Thrown when a dependency the request needs is down (503 Service Unavailable): clients keep their state and retry
 */
export class ServiceUnavailableException extends HttpException {
    /**
     * Creates a new ServiceUnavailableException
     * @param {string} message - Error message (default: 'Service Unavailable')
     * @param {Error} errors - Optional nested error (the dependency's)
     * @example
     * throw new ServiceUnavailableException("Authentication is temporarily unavailable")
     */
    constructor(message = "Service Unavailable", errors) {
        super(message, HTTP_STATUS.SERVICE_UNAVAILABLE, errors);
    }
}
/**
 * PayloadTooLargeException class
 * Thrown when a request body is over the size limit (413 Payload Too Large)
 */
export class PayloadTooLargeException extends HttpException {
    /**
     * @param {string} message - Error message (default: 'Payload Too Large')
     * @param {Error} errors - Optional nested error
     */
    constructor(message = "Payload Too Large", errors) {
        super(message, HTTP_STATUS.PAYLOAD_TOO_LARGE, errors);
    }
}
//# sourceMappingURL=HttpExceptions.js.map