import * as fs from "fs";
import { Readable } from "stream";
import { Service } from "../server/Service.js";
export interface UploadedFileInfo {
    filename: string;
    originalName: string;
    path: string;
    size: number;
    mimetype: string;
    extension: string;
}
export interface UploadOptions {
    maxFileSize?: number;
    allowedMimeTypes?: string[];
    allowedExtensions?: string[];
    preserveOriginalName?: boolean;
}
/** What stat() answers */
export interface FileStat {
    size: number;
    modifiedAt: Date;
    isDirectory: boolean;
    isFile: boolean;
}
/**
 * A file name safe to write on any system: the base name only (no folders, POSIX or Windows), no control characters
 * or < > : " / \ | ? *, no trailing dots or spaces, reserved Windows names (CON, NUL, COM1...) prefixed with "_"
 * @param {string} name - Name as received (e.g. a client's upload name)
 * @returns {string} - Safe name ("file" when nothing usable is left)
 */
export declare function safeFileName(name: string): string;
/**
 * FileManager
 * Uploads and general file operations inside a root folder (default: uploads/ in the project); scope(dir) answers a
 * manager bound to another root. Every path is relative to the root and checked: traversal in any form (../, ..\,
 * drive letters, UNC, absolute paths), NUL characters and symbolic links pointing outside the root are refused
 * (ForbiddenException). The root itself may be a link (e.g. to another disk).
 */
export declare class FileManager extends Service {
    private defaultMaxFileSize;
    private readonly rootDir;
    /**
     * @param {string} [root] - Root folder (default: uploads/ in the working directory)
     */
    constructor(root?: string);
    /**
     * A FileManager bound to another root folder (created when needed)
     * @param {string} root - Root folder (absolute, or relative to the working directory)
     * @example
     * const invoices = this.fileManager.scope("storage/invoices")
     * await invoices.write(`${number}.pdf`, pdf)
     */
    scope(root: string): FileManager;
    private getRoot;
    private getUploadDir;
    /**
     * The absolute path of a path relative to the root, refused when it leaves the root (lexically)
     * @throws {ForbiddenException}
     */
    private resolveLexical;
    /**
     * The absolute path of a path relative to the root, also refused when a symbolic link on its way leads outside
     * the root (the nearest existing folder's real path is checked)
     * @throws {ForbiddenException}
     */
    resolve(relativePath: string): Promise<string>;
    /** Tells whether a file or folder exists */
    exists(relativePath: string): Promise<boolean>;
    /** Size, modification date, kind */
    stat(relativePath: string): Promise<FileStat>;
    /** Size in bytes */
    size(relativePath: string): Promise<number>;
    /** Names in a folder */
    list(relativeDir?: string): Promise<string[]>;
    /** The whole file */
    read(relativePath: string): Promise<Buffer>;
    /** A read stream */
    readStream(relativePath: string): Promise<fs.ReadStream>;
    /** Writes a file (its folders created) */
    write(relativePath: string, data: string | Buffer | Uint8Array | Readable): Promise<void>;
    /** A write stream (its folders created) */
    writeStream(relativePath: string): Promise<fs.WriteStream>;
    /** Creates a folder (and its parents) */
    mkdir(relativeDir: string): Promise<void>;
    /** Removes a file, or a folder with { recursive: true }; a missing path is not an error */
    remove(relativePath: string, options?: {
        recursive?: boolean;
    }): Promise<void>;
    /** Copies a file (the target's folders created) */
    copy(from: string, to: string): Promise<void>;
    /** Moves a file or folder (a rename; copy + delete across disks) */
    move(from: string, to: string): Promise<void>;
    private generateUniqueFilename;
    private validateFile;
    uploadFile(file: any, options?: UploadOptions): Promise<UploadedFileInfo>;
    uploadFiles(files: any[], options?: UploadOptions): Promise<UploadedFileInfo[]>;
    deleteFile(filename: string): Promise<void>;
    /**
     * The absolute path of a file in the root
     * @throws {ForbiddenException} - A path leaving the root (lexically: use resolve() to check links too)
     */
    getFilePath(filename: string): string;
    /**
     * Tells whether a file exists in the root
     * @throws {ForbiddenException} - A path leaving the root
     */
    fileExists(filename: string): boolean;
}
