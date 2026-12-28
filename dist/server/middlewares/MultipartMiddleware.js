import Busboy from "busboy";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HttpException, PayloadTooLargeException } from "../../errors/index.js";
/** Defaults when neither the settings nor the route say otherwise */
const DEFAULTS = { maxSize: "50mb", maxFileSize: "20mb", maxFiles: 20, maxFields: 1000, maxFieldSize: "1mb" };
/** After a refusal: bytes still read (and discarded) so the client sees the answer, and for how long at most */
const DRAIN_LIMIT = 1024 * 1024;
const DRAIN_TIMEOUT = 5000;
const UNITS = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 };
/** Bytes from a number or "20mb"; null / undefined: no limit (Infinity) */
const toBytes = (value) => {
    var _a;
    if (value === null || value === undefined)
        return Infinity;
    if (typeof value === "number")
        return value;
    const match = value.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*([a-z]*)$/);
    if (!match)
        throw new Error(`Invalid size ${JSON.stringify(value)} (e.g. 20mb)`);
    return Math.floor(parseFloat(match[1]) * ((_a = UNITS[match[2] || "b"]) !== null && _a !== void 0 ? _a : 1));
};
const toCount = (value) => (value === null || value === undefined ? Infinity : value);
/** Settings, then the route's upload option (an object, or a function of the request) */
async function resolveLimits(req) {
    var _a, _b;
    const server = req._server;
    const setting = (key, fallback) => {
        var _a;
        const value = (_a = server === null || server === void 0 ? void 0 : server.getSetting) === null || _a === void 0 ? void 0 : _a.call(server, key);
        return value === undefined ? fallback : value;
    };
    const base = {
        maxSize: setting("upload max size", DEFAULTS.maxSize),
        maxFileSize: setting("upload max file size", DEFAULTS.maxFileSize),
        maxFiles: setting("upload max files", DEFAULTS.maxFiles),
        maxFields: DEFAULTS.maxFields,
        maxFieldSize: DEFAULTS.maxFieldSize,
        storage: "memory"
    };
    const routeOption = (_a = req._lyraRoute) === null || _a === void 0 ? void 0 : _a.upload;
    const own = typeof routeOption === "function" ? (_b = (await routeOption(req))) !== null && _b !== void 0 ? _b : {} : routeOption !== null && routeOption !== void 0 ? routeOption : {};
    const merged = { ...base };
    for (const [key, value] of Object.entries(own)) {
        if (value !== undefined)
            merged[key] = value;
    }
    return {
        maxSize: toBytes(merged.maxSize),
        maxFileSize: toBytes(merged.maxFileSize),
        maxFiles: toCount(merged.maxFiles),
        maxFields: toCount(merged.maxFields),
        maxFieldSize: toBytes(merged.maxFieldSize),
        storage: merged.storage === "disk" ? "disk" : "memory"
    };
}
/**
 * Multipart middleware (global, after authentication): streams the request through Busboy, with the limits checked
 * while reading (413, reading stopped). Limits come from the settings ("upload max size", "upload max file size",
 * "upload max files") and the route's upload option, which may be a function of the request (e.g. the user's plan).
 * Files are kept in memory (files[].data) or, with storage "disk", written to temporary files (files[].path) removed
 * when the response finishes or the request fails / is aborted. Sets req.multipartData = { fields, files }.
 */
export const multipartMiddleware = async (req, res, next) => {
    const contentType = req.headers["content-type"] || "";
    // Initialize multipartData with defaults for non-multipart requests
    if (!contentType.includes("multipart/form-data")) {
        req.multipartData = { fields: {}, files: [] };
        return next();
    }
    let limits;
    try {
        limits = await resolveLimits(req);
    }
    catch (error) {
        return next(error); // e.g. 401 from the route's function: refused before reading
    }
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > limits.maxSize) {
        return next(new PayloadTooLargeException("Upload too large"));
    }
    // Temporary files of this request: removed once the response is done (sent, failed or aborted)
    const temporaryFiles = [];
    const removeTemporaryFiles = () => {
        for (const file of temporaryFiles.splice(0))
            fs.rm(file, { force: true }, () => { });
    };
    res.once("close", removeTemporaryFiles);
    return new Promise((resolve) => {
        const fields = {};
        const files = [];
        const writes = [];
        let failed = false;
        let busboy;
        const fail = (error) => {
            var _a;
            if (failed)
                return;
            failed = true;
            (_a = req.unpipe) === null || _a === void 0 ? void 0 : _a.call(req, busboy);
            removeTemporaryFiles();
            // Stop keeping the data. The rest is read and discarded, so a client still sending sees the answer, up to
            // DRAIN_LIMIT more bytes or DRAIN_TIMEOUT ms: then the connection is closed (a hostile client could send forever)
            let drained = 0;
            req.on("data", (chunk) => {
                drained += chunk.length;
                if (drained > DRAIN_LIMIT)
                    req.destroy();
            });
            setTimeout(() => req.destroy(), DRAIN_TIMEOUT).unref();
            req.resume();
            next(error);
            resolve();
        };
        try {
            busboy = Busboy({
                headers: req.headers,
                limits: {
                    fileSize: Number.isFinite(limits.maxFileSize) ? limits.maxFileSize : undefined,
                    files: Number.isFinite(limits.maxFiles) ? limits.maxFiles : undefined,
                    fields: Number.isFinite(limits.maxFields) ? limits.maxFields : undefined,
                    fieldSize: Number.isFinite(limits.maxFieldSize) ? limits.maxFieldSize : undefined
                }
            });
        }
        catch (error) {
            return fail(new HttpException("Invalid multipart request", 400, error));
        }
        let received = 0;
        req.on("data", (chunk) => {
            received += chunk.length;
            if (received > limits.maxSize)
                fail(new PayloadTooLargeException("Upload too large"));
        });
        busboy.on("file", (fieldname, file, info) => {
            var _a, _b;
            const { filename, mimeType } = info;
            file.on("limit", () => fail(new PayloadTooLargeException(`File too large: ${filename}`)));
            if (limits.storage === "disk") {
                const uploadDir = ((_b = (_a = req._server) === null || _a === void 0 ? void 0 : _a.getSetting) === null || _b === void 0 ? void 0 : _b.call(_a, "upload dir")) || os.tmpdir();
                const filePath = path.join(uploadDir, `lyra-upload-${randomUUID()}`);
                temporaryFiles.push(filePath);
                const entry = { fieldname, name: filename, path: filePath, mimetype: mimeType, size: 0 };
                files.push(entry);
                const out = fs.createWriteStream(filePath);
                file.on("data", (chunk) => (entry.size += chunk.length));
                writes.push(new Promise((done, reject) => {
                    out.on("finish", () => done());
                    out.on("error", reject);
                    file.pipe(out);
                }));
            }
            else {
                const chunks = [];
                file.on("data", (chunk) => chunks.push(chunk));
                file.on("end", () => {
                    const data = Buffer.concat(chunks);
                    files.push({ fieldname, name: filename, data, mimetype: mimeType, size: data.length });
                });
            }
        });
        busboy.on("field", (fieldname, value, info) => {
            if (info === null || info === void 0 ? void 0 : info.valueTruncated)
                return fail(new PayloadTooLargeException(`Field too large: ${fieldname}`));
            fields[fieldname] = value;
        });
        busboy.on("filesLimit", () => fail(new PayloadTooLargeException("Too many files")));
        busboy.on("fieldsLimit", () => fail(new PayloadTooLargeException("Too many fields")));
        busboy.on("error", (error) => fail(new HttpException("Invalid multipart request", 400, error)));
        busboy.on("finish", () => {
            if (failed)
                return;
            Promise.all(writes).then(() => {
                if (failed)
                    return;
                req.multipartData = { fields, files };
                next();
                resolve();
            }, (error) => fail(error));
        });
        req.on("aborted", () => {
            failed = true;
            removeTemporaryFiles();
            resolve();
        });
        req.pipe(busboy);
    });
};
//# sourceMappingURL=MultipartMiddleware.js.map