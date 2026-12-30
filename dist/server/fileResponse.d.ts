import { Readable } from "node:stream";
import { Request, Response } from "./serverTypes.js";
/** Content types by extension (static files, sendFile) */
export declare const MIME_TYPES: Record<string, string>;
/** Options shared by res.stream() and res.sendFile() */
export interface FileResponseOptions {
    /** Content-Type (default: from the file's extension for sendFile, application/octet-stream for stream) */
    contentType?: string;
    /** File name for Content-Disposition (non-ASCII names encoded, RFC 6266) */
    filename?: string;
    /** Content-Disposition inline (shown in the browser) instead of attachment (downloaded) */
    inline?: boolean;
    /**
     * Seconds a cache may keep the answer. Default Cache-Control: "private, no-cache" (every use revalidated, never
     * stored by a shared cache: a CDN could otherwise serve one user's file to another)
     */
    maxAge?: number;
    /** Allow shared caches (CDNs) to store it: only for files that are the same for everyone */
    public?: boolean;
    /**
     * The whole Cache-Control header, e.g. "private, no-store" for a user's private file (no copy kept by the browser,
     * e.g. on a shared computer). When given, maxAge and public don't change the header.
     */
    cacheControl?: string;
}
export interface StreamOptions extends FileResponseOptions {
    /** Content-Length, when known */
    contentLength?: number;
}
export interface SendFileOptions extends FileResponseOptions {
    /** Directory the path is resolved in; a path leading outside it is refused (403) */
    root?: string;
}
/** Content-Disposition with an ASCII fallback and the UTF-8 name (RFC 6266 / 5987) */
export declare function contentDisposition(filename: string, inline?: boolean): string;
/**
 * res.stream(readable, options): sends a stream, resolves when the response finished
 */
export declare function streamResponse(res: Response, readable: Readable, options?: StreamOptions): Promise<void>;
/**
 * res.sendFile(path, options): sends a file (Content-Type from the extension, Content-Length, Last-Modified,
 * Accept-Ranges, private caching by default), with a single byte range (206 / 416, If-Range) and If-Modified-Since
 * (304). Resolves when the response finished.
 * @throws {ForbiddenException} - A path outside `root`
 * @throws {NotFoundException} - No such file
 */
export declare function sendFile(req: Request, res: Response, filePath: string, options?: SendFileOptions): Promise<void>;
