import "reflect-metadata";
import fs from "fs";
import * as process from "node:process";
import path from "path";
import { pathToFileURL } from "url";
import { LyraConsole } from "../../console/LyraConsole.js";
import { logger } from "../../logger/index.js";
import { db } from "../../orm/Database.js";
import { DIContainer } from "../../server/DIContainer.js";
import { diDiscoveryFromConfig, discoverInjectables, registerBuiltIns } from "../../server/injectableDiscovery.js";
import { shutdown } from "../../server/LyraServer.js";
/**
 * LoadFixturesCommand class
 * Loads fixture data into the database
 * Empties all tables before loading fixtures to ensure clean state
 */
export class LoadFixturesCommand {
    /**
     * Executes the load fixtures command: run(), then closes the database pool and Redis and exits (0, or 1 with the
     * error printed)
     * @returns {Promise<void>}
     */
    async execute() {
        var _a;
        let code = 0;
        try {
            await this.run();
            LyraConsole.success("Fixtures loaded");
        }
        catch (error) {
            code = 1;
            LyraConsole.error(error instanceof Error ? ((_a = error.stack) !== null && _a !== void 0 ? _a : error.message) : String(error));
        }
        await shutdown();
        process.exit(code);
    }
    /**
     * Empties the entity tables, then loads the fixtures in dependency order, with the app's services, repositories
     * and built-ins injected (the app's "di discovery" rule: config/parameters.yaml di_discovery, default "legacy")
     * @returns {Promise<void>}
     * @throws {Error} - A failing truncate or fixture, a dependency cycle or a missing dependency
     */
    async run() {
        await this.emptyDatabase();
        const diContainer = await this.initializeDIContainer();
        const fixtures = await this.getFixtures();
        for (const fixture of fixtures)
            diContainer.injectIntoController(fixture);
        for (const fixture of this.orderFixturesByDependencies(fixtures)) {
            if (typeof fixture.load === "function") {
                LyraConsole.info(`Loading fixture: ${fixture.constructor.name}`);
                await fixture.load();
            }
            else {
                LyraConsole.error(`Fixture ${fixture.constructor.name} does not have a load method`);
            }
        }
    }
    /**
     * Empties all entity tables. FOREIGN_KEY_CHECKS is a session variable: it and the truncates run on one connection
     * (on the pool they could land on different ones), and it is switched back on whatever happens
     * @returns {Promise<void>}
     */
    async emptyDatabase() {
        const entities = await this.getEntityClasses();
        const connection = await db.getConnection();
        try {
            await connection.query("SET FOREIGN_KEY_CHECKS = 0");
            try {
                for (const EntityClass of entities.reverse()) {
                    const table = Reflect.getMetadata("entity:table", EntityClass) || EntityClass.name.toLowerCase();
                    await connection.query("TRUNCATE TABLE `" + table + "`");
                }
            }
            finally {
                await connection.query("SET FOREIGN_KEY_CHECKS = 1");
            }
        }
        finally {
            connection.release();
        }
    }
    /**
     * The entity classes of src/entity (each file exports a class named after it)
     * @returns {Promise<Function[]>}
     */
    async getEntityClasses() {
        const entities = [];
        const entityFolder = path.join(process.cwd(), "src", "entity");
        if (!fs.existsSync(entityFolder))
            return entities;
        const files = fs.readdirSync(entityFolder).filter((f) => /\.(ts|js)$/.test(f) && !f.endsWith(".d.ts"));
        for (const file of files) {
            const entityModule = await import(pathToFileURL(path.join(entityFolder, file)).href);
            const className = file.replace(/\.(ts|js)$/, "");
            const EntityClass = entityModule[className];
            if (!EntityClass) {
                throw new Error(`Class ${className} not exported correctly in ${file}`);
            }
            entities.push(EntityClass);
        }
        return entities;
    }
    /**
     * Retrieves all fixture instances from the fixtures folder
     * @returns {Promise<any[]>} - Array of fixture instances
     */
    async getFixtures() {
        const fixtures = [];
        const fixturesFolder = path.join(process.cwd(), "src", "fixtures");
        if (!fs.existsSync(fixturesFolder)) {
            LyraConsole.error("No fixtures folder found at src/fixtures");
            return fixtures;
        }
        const files = fs.readdirSync(fixturesFolder).filter((f) => /\.(ts|js)$/.test(f) && !f.endsWith(".d.ts"));
        for (const file of files) {
            const fixtureModule = await import(pathToFileURL(path.join(fixturesFolder, file)).href);
            const className = file.replace(/\.(ts|js)$/, "");
            const FixtureClass = fixtureModule[className];
            if (!FixtureClass) {
                throw new Error(`Class ${className} not exported correctly in ${file}`);
            }
            fixtures.push(new FixtureClass());
        }
        return fixtures;
    }
    /**
     * The app's container: services and repositories discovered with the app's rule, the built-ins (logger, mailer,
     * fileManager, multipartParser), and bcrypt / jsonwebtoken when installed
     * @returns {Promise<DIContainer>}
     */
    async initializeDIContainer() {
        var _a;
        const diContainer = new DIContainer();
        await this.registerThirdPartyLibraries(diContainer);
        const mode = (_a = diDiscoveryFromConfig()) !== null && _a !== void 0 ? _a : "legacy";
        const implicit = [];
        const discovery = { mode, onImplicit: (i) => implicit.push(i) };
        await discoverInjectables(diContainer, "src/services", "service", discovery);
        await discoverInjectables(diContainer, "src/repository", "repository", discovery);
        registerBuiltIns(diContainer);
        diContainer.injectAll();
        if (implicit.length > 0) {
            // One line for the whole run (the app warns per class)
            const names = implicit.map((i) => `${i.ClassType.name} (${i.file})`).join(", ");
            logger.warn(`${implicit.length} class${implicit.length > 1 ? "es are" : " is"} injected only because ${implicit.length > 1 ? "their files export them" : "its file exports it"} ` +
                `(deprecated, "di discovery" legacy): ${names}. di_discovery: "strict" in config/parameters.yaml (or ` +
                `app.setSetting("di discovery", "strict")) injects only classes named after their file, extending Service / ` +
                `Repository or marked @Injectable(); 3.0 will make it the default.`);
        }
        return diContainer;
    }
    /**
     * Automatically registers common third-party libraries if they're installed
     * @param {DIContainer} diContainer - DI container instance
     * @returns {Promise<void>}
     */
    async registerThirdPartyLibraries(diContainer) {
        try {
            const bcrypt = await import("bcrypt");
            diContainer.registerInstance("bcrypt", bcrypt.default || bcrypt, "service");
        }
        catch (_a) {
            // bcrypt not installed, skip
        }
        try {
            const jwt = await import("jsonwebtoken");
            diContainer.registerInstance("jwt", jwt.default || jwt, "service");
        }
        catch (_b) {
            // jwt not installed, skip
        }
    }
    /**
     * Orders fixtures based on their dependencies property
     * Uses topological sort to ensure dependencies are loaded first
     * @param {any[]} fixtures - Array of fixture instances
     * @returns {any[]} - Ordered array of fixture instances
     */
    orderFixturesByDependencies(fixtures) {
        const fixtureMap = new Map();
        const dependencyMap = new Map();
        // Build maps
        for (const fixture of fixtures) {
            const name = fixture.constructor.name;
            fixtureMap.set(name, fixture);
            // Convert dependencies to class names
            const deps = fixture.dependencies || [];
            const depNames = deps.map((dep) => {
                if (typeof dep === "string") {
                    return dep;
                }
                else if (typeof dep === "function") {
                    return dep.name;
                }
                else if (dep && dep.constructor) {
                    return dep.constructor.name;
                }
                return String(dep);
            });
            dependencyMap.set(name, depNames);
        }
        const sorted = [];
        const visited = new Set();
        const visiting = new Set();
        const visit = (name) => {
            if (visited.has(name))
                return;
            if (visiting.has(name)) {
                throw new Error(`Circular dependency detected involving fixture: ${name}`);
            }
            visiting.add(name);
            const dependencies = dependencyMap.get(name) || [];
            for (const dep of dependencies) {
                if (!fixtureMap.has(dep)) {
                    throw new Error(`Fixture ${name} depends on ${dep}, but ${dep} was not found`);
                }
                visit(dep);
            }
            visiting.delete(name);
            visited.add(name);
            sorted.push(fixtureMap.get(name));
        };
        for (const name of fixtureMap.keys()) {
            visit(name);
        }
        return sorted;
    }
}
//# sourceMappingURL=LoadFixturesCommand.js.map