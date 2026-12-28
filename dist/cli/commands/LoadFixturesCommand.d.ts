import "reflect-metadata";
/**
 * LoadFixturesCommand class
 * Loads fixture data into the database
 * Empties all tables before loading fixtures to ensure clean state
 */
export declare class LoadFixturesCommand {
    /**
     * Executes the load fixtures command: run(), then closes the database pool and Redis and exits (0, or 1 with the
     * error printed)
     * @returns {Promise<void>}
     */
    execute(): Promise<void>;
    /**
     * Empties the entity tables, then loads the fixtures in dependency order, with the app's services, repositories
     * and built-ins injected (the app's "di discovery" rule: config/parameters.yaml di_discovery, default "legacy")
     * @returns {Promise<void>}
     * @throws {Error} - A failing truncate or fixture, a dependency cycle or a missing dependency
     */
    run(): Promise<void>;
    /**
     * Empties all entity tables. FOREIGN_KEY_CHECKS is a session variable: it and the truncates run on one connection
     * (on the pool they could land on different ones), and it is switched back on whatever happens
     * @returns {Promise<void>}
     */
    private emptyDatabase;
    /**
     * The entity classes of src/entity (each file exports a class named after it)
     * @returns {Promise<Function[]>}
     */
    private getEntityClasses;
    /**
     * Retrieves all fixture instances from the fixtures folder
     * @returns {Promise<any[]>} - Array of fixture instances
     */
    private getFixtures;
    /**
     * The app's container: services and repositories discovered with the app's rule, the built-ins (logger, mailer,
     * fileManager, multipartParser), and bcrypt / jsonwebtoken when installed
     * @returns {Promise<DIContainer>}
     */
    private initializeDIContainer;
    /**
     * Automatically registers common third-party libraries if they're installed
     * @param {DIContainer} diContainer - DI container instance
     * @returns {Promise<void>}
     */
    private registerThirdPartyLibraries;
    /**
     * Orders fixtures based on their dependencies property
     * Uses topological sort to ensure dependencies are loaded first
     * @param {any[]} fixtures - Array of fixture instances
     * @returns {any[]} - Ordered array of fixture instances
     */
    private orderFixturesByDependencies;
}
