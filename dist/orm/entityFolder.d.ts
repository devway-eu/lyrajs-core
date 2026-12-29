/** One module of an entity folder, or why it couldn't be imported */
export type EntityFolderModule = {
    file: string;
    module?: Record<string, unknown>;
    error?: unknown;
};
/**
 * Imports every module of an entity folder (.ts / .js, not .d.ts, not editor backups `~`), in name order
 * Shared by Maestro's schema builder and the JSON column registry. Imported through file URLs, as Node resolves the
 * app's own imports, so each entity module is evaluated once in a process.
 * @param folder - Absolute folder path
 * @returns The imported modules (an empty list when the folder doesn't exist)
 */
export declare function importEntityFolder(folder: string): Promise<EntityFolderModule[]>;
