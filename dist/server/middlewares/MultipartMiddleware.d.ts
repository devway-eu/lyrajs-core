/**
 * Multipart middleware (global, after authentication): streams the request through Busboy, with the limits checked
 * while reading (413, reading stopped). Limits come from the settings ("upload max size", "upload max file size",
 * "upload max files") and the route's upload option, which may be a function of the request (e.g. the user's plan).
 * Files are kept in memory (files[].data) or, with storage "disk", written to temporary files (files[].path) removed
 * when the response finishes or the request fails / is aborted. Sets req.multipartData = { fields, files }.
 */
export declare const multipartMiddleware: (req: any, res: any, next: (error?: unknown) => void) => Promise<void>;
