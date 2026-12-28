import crypto from "crypto";
import * as fs from "fs";
import { createWriteStream } from "fs";
import * as path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { ForbiddenException } from "../errors/index.js";
import { Service } from "../server/Service.js";
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
/**
 * A file name safe to write on any system: the base name only (no folders, POSIX or Windows), no control characters
 * or < > : " / \ | ? *, no trailing dots or spaces, reserved Windows names (CON, NUL, COM1...) prefixed with "_"
 * @param {string} name - Name as received (e.g. a client's upload name)
 * @returns {string} - Safe name ("file" when nothing usable is left)
 */
export function safeFileName(name) {
    var _a;
    let base = (_a = String(name !== null && name !== void 0 ? name : "").replace(/\\/g, "/").split("/").pop()) !== null && _a !== void 0 ? _a : "";
    base = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_").replace(/[. ]+$/g, "").trim();
    if (base === "" || base === "." || base === "..")
        return "file";
    if (WINDOWS_RESERVED.test(base))
        base = `_${base}`;
    return base.length > 200 ? base.slice(0, 200) : base;
}
/**
 * FileManager
 * Uploads and general file operations inside a root folder (default: uploads/ in the project); scope(dir) answers a
 * manager bound to another root. Every path is relative to the root and checked: traversal in any form (../, ..\,
 * drive letters, UNC, absolute paths), NUL characters and symbolic links pointing outside the root are refused
 * (ForbiddenException). The root itself may be a link (e.g. to another disk).
 */
export class FileManager extends Service {
    /**
     * @param {string} [root] - Root folder (default: uploads/ in the working directory)
     */
    constructor(root) {
        super();
        this.defaultMaxFileSize = 10 * 1024 * 1024; // 10MB
        this.rootDir = root ? path.resolve(root) : null;
    }
    /**
     * A FileManager bound to another root folder (created when needed)
     * @param {string} root - Root folder (absolute, or relative to the working directory)
     * @example
     * const invoices = this.fileManager.scope("storage/invoices")
     * await invoices.write(`${number}.pdf`, pdf)
     */
    scope(root) {
        return new FileManager(root);
    }
    getRoot() {
        var _a;
        const root = (_a = this.rootDir) !== null && _a !== void 0 ? _a : path.join(process.cwd(), "uploads");
        if (!fs.existsSync(root))
            fs.mkdirSync(root, { recursive: true });
        return root;
    }
    getUploadDir() {
        return this.getRoot();
    }
    /**
     * The absolute path of a path relative to the root, refused when it leaves the root (lexically)
     * @throws {ForbiddenException}
     */
    resolveLexical(relativePath) {
        if (typeof relativePath !== "string" || relativePath.includes("\u0000")) {
            throw new ForbiddenException("Invalid path");
        }
        // Backslashes are separators everywhere: "..\\..\\x" is a traversal on POSIX too
        const normalized = relativePath.replace(/\\/g, "/");
        if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
            throw new ForbiddenException("Path outside the allowed folder"); // absolute, drive letter, UNC (//server)
        }
        const root = this.getRoot();
        const full = path.resolve(root, normalized);
        if (full !== root && !full.startsWith(root + path.sep))
            throw new ForbiddenException("Path outside the allowed folder");
        return full;
    }
    /**
     * The absolute path of a path relative to the root, also refused when a symbolic link on its way leads outside
     * the root (the nearest existing folder's real path is checked)
     * @throws {ForbiddenException}
     */
    async resolve(relativePath) {
        const full = this.resolveLexical(relativePath);
        const realRoot = await fs.promises.realpath(this.getRoot());
        let existing = full;
        while (!fs.existsSync(existing)) {
            const parent = path.dirname(existing);
            if (parent === existing)
                break;
            existing = parent;
        }
        const real = await fs.promises.realpath(existing);
        if (real !== realRoot && !real.startsWith(realRoot + path.sep))
            throw new ForbiddenException("Path outside the allowed folder");
        return full;
    }
    /** Tells whether a file or folder exists */
    async exists(relativePath) {
        const full = await this.resolve(relativePath);
        return fs.existsSync(full);
    }
    /** Size, modification date, kind */
    async stat(relativePath) {
        const stats = await fs.promises.stat(await this.resolve(relativePath));
        return { size: stats.size, modifiedAt: stats.mtime, isDirectory: stats.isDirectory(), isFile: stats.isFile() };
    }
    /** Size in bytes */
    async size(relativePath) {
        return (await this.stat(relativePath)).size;
    }
    /** Names in a folder */
    async list(relativeDir = ".") {
        return fs.promises.readdir(await this.resolve(relativeDir));
    }
    /** The whole file */
    async read(relativePath) {
        return fs.promises.readFile(await this.resolve(relativePath));
    }
    /** A read stream */
    async readStream(relativePath) {
        return fs.createReadStream(await this.resolve(relativePath));
    }
    /** Writes a file (its folders created) */
    async write(relativePath, data) {
        const full = await this.resolve(relativePath);
        await fs.promises.mkdir(path.dirname(full), { recursive: true });
        // Folders created: checked again, a link may have been on the way
        await this.resolve(relativePath);
        if (data instanceof Readable)
            await pipeline(data, createWriteStream(full));
        else
            await fs.promises.writeFile(full, data);
    }
    /** A write stream (its folders created) */
    async writeStream(relativePath) {
        const full = await this.resolve(relativePath);
        await fs.promises.mkdir(path.dirname(full), { recursive: true });
        await this.resolve(relativePath);
        return createWriteStream(full);
    }
    /** Creates a folder (and its parents) */
    async mkdir(relativeDir) {
        await fs.promises.mkdir(await this.resolve(relativeDir), { recursive: true });
    }
    /** Removes a file, or a folder with { recursive: true }; a missing path is not an error */
    async remove(relativePath, options = {}) {
        const full = await this.resolve(relativePath);
        if (full === this.getRoot())
            throw new ForbiddenException("The root folder itself can't be removed");
        await fs.promises.rm(full, { recursive: !!options.recursive, force: true });
    }
    /** Copies a file (the target's folders created) */
    async copy(from, to) {
        const source = await this.resolve(from);
        const target = await this.resolve(to);
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        await fs.promises.copyFile(source, target);
    }
    /** Moves a file or folder (a rename; copy + delete across disks) */
    async move(from, to) {
        const source = await this.resolve(from);
        const target = await this.resolve(to);
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        await moveFile(source, target);
    }
    generateUniqueFilename(originalName, preserveOriginal = false) {
        const ext = path.extname(safeFileName(originalName));
        if (preserveOriginal) {
            // The client's name, reduced to a safe base name: never a path
            return safeFileName(originalName);
        }
        const timestamp = Date.now();
        const randomString = crypto.randomBytes(8).toString("hex");
        return `${crypto.createHash("md5").update(`${timestamp}_${randomString}`).digest("hex")}${ext}`;
    }
    validateFile(file, options = {}) {
        const maxSize = options.maxFileSize || this.defaultMaxFileSize;
        // Check file size
        if (file.size > maxSize) {
            return {
                valid: false,
                error: `File size exceeds maximum allowed size of ${maxSize / 1024 / 1024}MB`
            };
        }
        // Check mime type
        if (options.allowedMimeTypes && options.allowedMimeTypes.length > 0) {
            if (!options.allowedMimeTypes.includes(file.mimetype)) {
                return {
                    valid: false,
                    error: `File type ${file.mimetype} is not allowed`
                };
            }
        }
        // Check extension
        if (options.allowedExtensions && options.allowedExtensions.length > 0) {
            const ext = path.extname(file.name).toLowerCase().substring(1);
            if (!options.allowedExtensions.includes(ext)) {
                return {
                    valid: false,
                    error: `File extension .${ext} is not allowed`
                };
            }
        }
        return { valid: true };
    }
    async uploadFile(file, options = {}) {
        // Validate file
        const validation = this.validateFile(file, options);
        if (!validation.valid) {
            throw new Error(validation.error);
        }
        const filename = this.generateUniqueFilename(file.name || file.originalname, options.preserveOriginalName);
        const filePath = await this.resolve(filename);
        // Handle different file upload middleware formats
        if (file.mv) {
            // express-fileupload
            await file.mv(filePath);
        }
        else if (file.data) {
            // Buffer-based upload
            await fs.promises.writeFile(filePath, file.data);
        }
        else if (file.path) {
            // A temporary file (disk storage of multipartMiddleware, Multer...): moved, not copied
            await moveFile(file.path, filePath);
        }
        else if (file.stream) {
            // Stream-based upload
            const writeStream = createWriteStream(filePath);
            await pipeline(file.stream, writeStream);
        }
        else {
            throw new Error("Unsupported file upload format");
        }
        const stats = await fs.promises.stat(filePath);
        return {
            filename,
            originalName: file.name || file.originalname,
            path: filePath,
            size: stats.size,
            mimetype: file.mimetype || file.type,
            extension: path.extname(filename).substring(1)
        };
    }
    async uploadFiles(files, options = {}) {
        const uploadPromises = files.map((file) => this.uploadFile(file, options));
        return Promise.all(uploadPromises);
    }
    async deleteFile(filename) {
        const filePath = await this.resolve(filename);
        if (!fs.existsSync(filePath)) {
            throw new Error("File not found");
        }
        await fs.promises.unlink(filePath);
    }
    /**
     * The absolute path of a file in the root
     * @throws {ForbiddenException} - A path leaving the root (lexically: use resolve() to check links too)
     */
    getFilePath(filename) {
        return this.resolveLexical(filename);
    }
    /**
     * Tells whether a file exists in the root
     * @throws {ForbiddenException} - A path leaving the root
     */
    fileExists(filename) {
        return fs.existsSync(this.resolveLexical(filename));
    }
}
/** Rename, or copy + delete when the target is on another disk */
async function moveFile(source, target) {
    try {
        await fs.promises.rename(source, target);
    }
    catch (error) {
        if ((error === null || error === void 0 ? void 0 : error.code) !== "EXDEV")
            throw error;
        await fs.promises.cp(source, target, { recursive: true });
        await fs.promises.rm(source, { recursive: true, force: true });
    }
}
//# sourceMappingURL=FileManager.js.map