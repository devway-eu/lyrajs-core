import * as dotenv from "dotenv"

import { LyraConsole } from "@/core/console/LyraConsole"
import { createDatabasePool } from "@/core/orm/connectionOptions"
import { MigrationGenerator } from "@/core/orm/migration"

dotenv.config()

/**
 * GenerateMigrationCommand class
 * Generates TypeScript migration files based on entity definitions
 * Compares entity schema with current database and creates incremental migrations
 */
export class GenerateMigrationCommand {
  /**
   * Executes the generate migration command
   * Creates incremental TypeScript migrations by comparing entities with database
   * @returns {Promise<void>}
   */
  async execute() {
    const connection = createDatabasePool({
      host: process.env.DB_HOST,
      port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 3306,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME
    })

    try {
      const generator = new MigrationGenerator(connection)
      await generator.generate()

      LyraConsole.success("Migration generation completed")
    } catch (error: any) {
      LyraConsole.error(`Migration generation failed: ${error.message}`)
      throw error
    } finally {
      await connection.end()
    }
  }
}
