import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { ForbiddenException, NotFoundException } from "../errors/index.js";
/** Content types by extension (static files, sendFile) */
export const MIME_TYPES = {
    ".html": "text/html",
    ".css": "text/css",
    ".js": "application/javascript",
    ".json": "application/json",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".webp": "image/webp",
    ".avif": "image/avif",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".eot": "application/vnd.ms-fontobject",
    ".otf": "font/otf",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".pdf": "application/pdf",
    ".txt": "text/plain",
    ".csv": "text/csv",
    ".md": "text/markdown",
    ".xml": "application/xml",
    ".zip": "application/zip",
    ".epub": "application/epub+zip",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
};
/** Content-Disposition with an ASCII fallback and the UTF-8 name (RFC 6266 / 5987) */
export function contentDisposition(filename, inline = false) {
    const fallback = filename.replace(/[^\x20-\x7e]/g, "?").replace(/["\\]/g, "_");
    const encoded = encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    return `${inline ? "inline" : "attachment"}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
const cacheControl = (options) => {
    if (options.cacheControl !== undefined) {
        if (typeof options.cacheControl !== "string" || options.cacheControl.trim() === "") {
            throw new Error(`cacheControl must be a non-empty string (got ${JSON.stringify(options.cacheControl)})`);
        }
        return options.cacheControl;
    }
    const scope = options.public ? "public" : "private";
    return options.maxAge !== undefined ? `${scope}, max-age=${Math.max(0, Math.floor(options.maxAge))}` : `${scope}, no-cache`;
};
const setCommonHeaders = (res, options, defaultType) => {
    var _a;
    res.setHeader("Content-Type", (_a = options.contentType) !== null && _a !== void 0 ? _a : defaultType);
    res.setHeader("Cache-Control", cacheControl(options));
    if (options.filename)
        res.setHeader("Content-Disposition", contentDisposition(options.filename, options.inline));
};
/**
 * Pipes a readable into the response and resolves when it finished. A stream error before anything was sent rejects
 * (the error handler answers); after the headers were sent, the connection is destroyed, so the client never takes
 * a truncated body as complete.
 */
async function pipeInto(res, readable) {
    ;
    res._responseSent = true;
    try {
        await pipeline(readable, res);
    }
    catch (error) {
        if (res.headersSent) {
            res.destroy(error);
            return;
        }
        ;
        res._responseSent = false;
        throw error;
    }
}
/**
 * res.stream(readable, options): sends a stream, resolves when the response finished
 */
export async function streamResponse(res, readable, options = {}) {
    if (!res.headersSent) {
        setCommonHeaders(res, options, "application/octet-stream");
        if (options.contentLength !== undefined)
            res.setHeader("Content-Length", String(options.contentLength));
    }
    await pipeInto(res, readable);
}
/** A single byte range of a file, null when absent / several ranges / not bytes, "invalid" when unsatisfiable */
function parseRange(header, size) {
    if (!header)
        return null;
    const match = header.match(/^bytes=(\d*)-(\d*)$/);
    if (!match)
        return null; // several ranges, other units: the whole file
    const [, from, to] = match;
    if (from === "" && to === "")
        return null;
    let start;
    let end;
    if (from === "") {
        const suffix = Number(to);
        if (suffix === 0)
            return "invalid";
        start = Math.max(0, size - suffix);
        end = size - 1;
    }
    else {
        start = Number(from);
        end = to === "" ? size - 1 : Math.min(Number(to), size - 1);
    }
    if (start >= size || start > end)
        return "invalid";
    return { start, end };
}
/**
 * res.sendFile(path, options): sends a file (Content-Type from the extension, Content-Length, Last-Modified,
 * Accept-Ranges, private caching by default), with a single byte range (206 / 416, If-Range) and If-Modified-Since
 * (304). Resolves when the response finished.
 * @throws {ForbiddenException} - A path outside `root`
 * @throws {NotFoundException} - No such file
 */
export async function sendFile(req, res, filePath, options = {}) {
    var _a;
    let fullPath;
    if (options.root !== undefined) {
        const root = path.resolve(options.root);
        fullPath = path.resolve(root, filePath);
        if (fullPath !== root && !fullPath.startsWith(root + path.sep))
            throw new ForbiddenException("Path outside the allowed folder");
    }
    else {
        fullPath = path.resolve(filePath);
    }
    let stats;
    try {
        stats = await fs.promises.stat(fullPath);
    }
    catch (_b) {
        throw new NotFoundException("File");
    }
    if (!stats.isFile())
        throw new NotFoundException("File");
    const size = stats.size;
    const lastModified = new Date(Math.floor(stats.mtimeMs / 1000) * 1000).toUTCString();
    const type = (_a = MIME_TYPES[path.extname(fullPath).toLowerCase()]) !== null && _a !== void 0 ? _a : "application/octet-stream";
    setCommonHeaders(res, options, type);
    res.setHeader("Last-Modified", lastModified);
    res.setHeader("Accept-Ranges", "bytes");
    // If-Modified-Since: not modified since → 304, no body
    const ifModifiedSince = req.headers["if-modified-since"];
    if (typeof ifModifiedSince === "string" && (req.method === "GET" || req.method === "HEAD")) {
        const since = Date.parse(ifModifiedSince);
        if (!Number.isNaN(since) && Math.floor(stats.mtimeMs / 1000) * 1000 <= since) {
            res.statusCode = 304;
            res.removeHeader("Content-Type");
            res.end();
            return;
        }
    }
    // A range, only while the file is the version the client has (If-Range): never mix two versions
    let range = parseRange(typeof req.headers.range === "string" ? req.headers.range : undefined, size);
    const ifRange = req.headers["if-range"];
    if (range && typeof ifRange === "string" && Date.parse(ifRange) !== Date.parse(lastModified))
        range = null;
    if (range === "invalid") {
        res.statusCode = 416;
        res.setHeader("Content-Range", `bytes */${size}`);
        res.removeHeader("Content-Type");
        res.end();
        return;
    }
    if (range) {
        res.statusCode = 206;
        res.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
        res.setHeader("Content-Length", String(range.end - range.start + 1));
    }
    else {
        res.setHeader("Content-Length", String(size));
    }
    if (req.method === "HEAD") {
        res.end();
        return;
    }
    const readable = range ? fs.createReadStream(fullPath, { start: range.start, end: range.end }) : fs.createReadStream(fullPath);
    await pipeInto(res, readable);
}
//# sourceMappingURL=fileResponse.js.map