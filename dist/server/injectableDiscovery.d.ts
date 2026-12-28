import "reflect-metadata";
import { DIContainer } from "./DIContainer.js";
/**
 * Service and repository discovery, shared by the app (LyraServer.autoRegister) and Maestro (fixtures:load), so a
 * service that works in the app works in fixtures: the same rule, the same built-ins, the same import warnings.
 */
/** "legacy" (default in 2.6): every exported class; "strict" (default in 3.0): explicit classes only */
export type DiDiscovery = "legacy" | "strict";
export declare const DI_DISCOVERY_MODES: readonly DiDiscovery[];
/** A class discovered only because its file exports it (legacy mode) */
export interface ImplicitInjectable {
    ClassType: Function;
    file: string;
    type: "service" | "repository";
}
export interface DiscoverOptions {
    mode: DiDiscovery;
    /** Called for each class registered only because its file exports it (legacy mode) */
    onImplicit?: (implicit: ImplicitInjectable) => void;
}
/**
 * The "di discovery" rule from config/parameters.yaml (di_discovery), or undefined when not set
 * @throws {Error} - An invalid value
 */
export declare function diDiscoveryFromConfig(): DiDiscovery | undefined;
/** A class (not a plain or arrow function) */
export declare function isClass(value: unknown): value is new (...args: any[]) => any;
/** Files with these extensions, recursively */
export declare function getAllFiles(dirPath: string, extensions: string[]): string[];
/**
 * Registers the services (or repositories) of a folder. Explicit: a class named after its file, extending Service /
 * Repository, or marked @Injectable() / typed. Other exported classes: registered in legacy mode (onImplicit called),
 * skipped in strict mode. A file that fails to import is logged with its name.
 */
export declare function discoverInjectables(container: DIContainer, dirPath: string, expectedType: "service" | "repository", options: DiscoverOptions): Promise<void>;
/**
 * The built-ins every service, repository, controller and fixture gets (F19). A name already registered (the app's
 * own logger...) is kept.
 */
export declare function registerBuiltIns(container: DIContainer): void;
