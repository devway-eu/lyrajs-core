import fs from "fs"
import path from "path"
import { pathToFileURL } from "url"

/** One module of an entity folder, or why it couldn't be imported */
export type EntityFolderModule = { file: string; module?: Record<string, unknown>; error?: unknown }

/**
 * Imports every module of an entity folder (.ts / .js, not .d.ts, not editor backups `~`), in name order
 * Shared by Maestro's schema builder and the JSON column registry. Imported through file URLs, as Node resolves the
 * app's own imports, so each entity module is evaluated once in a process.
 * @param folder - Absolute folder path
 * @returns The imported modules (an empty list when the folder doesn't exist)
 */
export async function importEntityFolder(folder: string): Promise<EntityFolderModule[]> {
  if (!fs.existsSync(folder)) return []
  const files = fs
    .readdirSync(folder)
    .filter((f) => (f.endsWith(".ts") || f.endsWith(".js")) && !f.endsWith(".d.ts") && !f.endsWith("~"))
    .sort()

  const modules: EntityFolderModule[] = []
  for (const file of files) {
    try {
      modules.push({ file, module: await import(pathToFileURL(path.join(folder, file)).href) })
    } catch (error) {
      modules.push({ file, error })
    }
  }
  return modules
}
