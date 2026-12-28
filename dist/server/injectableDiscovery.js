import "reflect-metadata";
import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";
import { Config } from "../config/index.js";
import { logger } from "../logger/index.js";
import { mailer } from "../mailer/index.js";
import { Repository as RepositoryBase } from "../orm/Repository.js";
import { FileManager } from "../services/FileManager.js";
import { MultipartParser } from "./MultipartParser.js";
import { Service } from "./Service.js";
export const DI_DISCOVERY_MODES = ["legacy", "strict"];
/**
 * The "di discovery" rule from config/parameters.yaml (di_discovery), or undefined when not set
 * @throws {Error} - An invalid value
 */
export function diDiscoveryFromConfig() {
    let value;
    try {
        value = new Config().get("parameters.di_discovery");
    }
    catch (_a) {
        return undefined; // no config folder / parameters.yaml
    }
    if (value === undefined || value === null || value === "")
        return undefined;
    if (!DI_DISCOVERY_MODES.includes(value)) {
        throw new Error(`Invalid di_discovery ${JSON.stringify(value)} in config/parameters.yaml: "legacy" (default in 2.6) or "strict"`);
    }
    return value;
}
/** A class (not a plain or arrow function) */
export function isClass(value) {
    return typeof value === "function" && /^class[\s{]/.test(Function.prototype.toString.call(value));
}
/** Files with these extensions, recursively */
export function getAllFiles(dirPath, extensions) {
    const files = [];
    if (!fs.existsSync(dirPath))
        return files;
    for (const item of fs.readdirSync(dirPath)) {
        const fullPath = path.join(dirPath, item);
        const stat = fs.statSync(fullPath);
        if (stat.isDirectory())
            files.push(...getAllFiles(fullPath, extensions));
        else if (stat.isFile() && extensions.some((ext) => item.endsWith(ext)))
            files.push(fullPath);
    }
    return files;
}
/**
 * Registers the services (or repositories) of a folder. Explicit: a class named after its file, extending Service /
 * Repository, or marked @Injectable() / typed. Other exported classes: registered in legacy mode (onImplicit called),
 * skipped in strict mode. A file that fails to import is logged with its name.
 */
export async function discoverInjectables(container, dirPath, expectedType, options) {
    var _a;
    const absolutePath = path.resolve(process.cwd(), dirPath);
    const BaseClass = expectedType === "service" ? Service : RepositoryBase;
    for (const file of getAllFiles(absolutePath, [".ts", ".js"])) {
        const relativeFile = path.relative(process.cwd(), file).replace(/\\/g, "/");
        let module;
        try {
            module = await import(pathToFileURL(file).href);
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            logger.warn(`DI: could not load ${relativeFile} (${message}): its classes are not registered`);
            continue;
        }
        const fileBase = path.basename(file).replace(/\.(ts|js)$/, "");
        for (const key of Object.keys(module)) {
            const exportedItem = module[key];
            // Classes only: an exported function would be called with `new` (run, or throw on an arrow function and lose
            // the file's other exports)
            if (!isClass(exportedItem))
                continue;
            const injectableType = Reflect.getMetadata("injectableType", exportedItem);
            if (injectableType && injectableType !== expectedType)
                continue;
            const explicit = exportedItem.name === fileBase ||
                container.extendsClass(exportedItem, BaseClass) ||
                Reflect.getMetadata("injectable", exportedItem) === true ||
                injectableType === expectedType;
            if (!explicit) {
                if (options.mode === "strict")
                    continue;
                (_a = options.onImplicit) === null || _a === void 0 ? void 0 : _a.call(options, { ClassType: exportedItem, file: relativeFile, type: expectedType });
            }
            try {
                container.register(exportedItem, expectedType);
            }
            catch (error) {
                const message = error instanceof Error ? error.message || error.name : String(error);
                logger.warn(`DI: could not create ${exportedItem.name} (${relativeFile}: ${message}): not registered`);
            }
        }
    }
}
/**
 * The built-ins every service, repository, controller and fixture gets (F19). A name already registered (the app's
 * own logger...) is kept.
 */
export function registerBuiltIns(container) {
    const builtIns = [
        ["logger", () => logger],
        ["mailer", () => mailer],
        ["multipartParser", () => new MultipartParser()],
        ["fileManager", () => new FileManager()]
    ];
    for (const [name, create] of builtIns) {
        if (!container.has(name))
            container.registerInstance(name, create(), "service");
    }
}
//# sourceMappingURL=injectableDiscovery.js.map